use crate::session::Result;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    HttpConnect,
    Socks5,
}
impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Self::HttpConnect => "HTTP CONNECT",
            Self::Socks5 => "SOCKS5",
        }
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub kind: Kind,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub remember: bool,
    // Separate from the legacy Profile.blocked flag used by older clients.
    #[serde(default)]
    pub blocked: bool,
}

impl Config {
    pub fn valid(&self) -> bool {
        address(&self.host).is_ok()
            && self.port > 0
            && self.user.len() <= 255
            && !self.user.chars().any(char::is_control)
            && !(self.kind == Kind::HttpConnect && self.user.contains(':'))
            && (!self.remember || !self.user.is_empty())
    }
    pub fn same_endpoint(&self, other: &Self) -> bool {
        self.kind == other.kind
            && self.host.eq_ignore_ascii_case(&other.host)
            && self.port == other.port
            && self.user == other.user
    }
    pub fn identity(&self) -> serde_json::Value {
        serde_json::json!([self.kind, self.host.to_lowercase(), self.port, self.user])
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Address {
    Ip(IpAddr),
    Name(String),
}
pub fn address(host: &str) -> Result<Address> {
    let unbracketed = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(ip) = unbracketed.parse::<IpAddr>() {
        return Ok(Address::Ip(ip));
    }
    if host.is_empty()
        || host.len() > 255
        || !host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
    {
        return Err("proxyProtocol".into());
    }
    Ok(Address::Name(host.into()))
}

impl Address {
    pub fn host(&self) -> String {
        match self {
            Self::Ip(ip) => ip.to_string(),
            Self::Name(s) => s.clone(),
        }
    }
    fn authority(&self, port: u16) -> String {
        match self {
            Self::Ip(IpAddr::V6(ip)) => format!("[{ip}]:{port}"),
            _ => format!("{}:{port}", self.host()),
        }
    }
    fn socks(&self, header: &mut Vec<u8>) {
        match self {
            Self::Ip(IpAddr::V4(ip)) => {
                header.push(1);
                header.extend_from_slice(&ip.octets());
            }
            Self::Ip(IpAddr::V6(ip)) => {
                header.push(4);
                header.extend_from_slice(&ip.octets());
            }
            Self::Name(host) => {
                header.push(3);
                header.push(host.len() as u8);
                header.extend_from_slice(host.as_bytes());
            }
        }
    }
}

async fn read(stream: &mut (impl AsyncRead + Unpin + ?Sized), buf: &mut [u8]) -> Result {
    stream
        .read_exact(buf)
        .await
        .map(|_| ())
        .map_err(|_| "proxyNetwork".into())
}
async fn write(stream: &mut (impl AsyncWrite + Unpin + ?Sized), buf: &[u8]) -> Result {
    stream
        .write_all(buf)
        .await
        .map_err(|_| "proxyNetwork".into())
}

// Consume exactly the address and port, leaving subsequent SSH bytes in the stream.
pub async fn socks_address(
    stream: &mut (impl AsyncRead + Unpin + ?Sized),
    atyp: u8,
) -> Result<(Address, u16)> {
    let host = match atyp {
        1 => {
            let mut bytes = [0; 4];
            read(stream, &mut bytes).await?;
            Address::Ip(IpAddr::from(bytes))
        }
        4 => {
            let mut bytes = [0; 16];
            read(stream, &mut bytes).await?;
            Address::Ip(IpAddr::from(bytes))
        }
        3 => {
            let mut len = [0];
            read(stream, &mut len).await?;
            let mut bytes = vec![0; len[0] as usize];
            read(stream, &mut bytes).await?;
            address(std::str::from_utf8(&bytes).map_err(|_| "proxyProtocol")?)?
        }
        _ => return Err("proxyProtocol".into()),
    };
    let mut port = [0; 2];
    read(stream, &mut port).await?;
    Ok((host, u16::from_be_bytes(port)))
}

async fn http(
    stream: &mut (impl AsyncRead + AsyncWrite + Unpin + ?Sized),
    config: &Config,
    target: Address,
    port: u16,
    secret: &str,
) -> Result {
    let authority = target.authority(port);
    let mut request = Zeroizing::new(format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n"
    ));
    if !config.user.is_empty() {
        let login = Zeroizing::new(format!("{}:{}", config.user, secret));
        let encoded =
            Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(login.as_bytes()));
        request.push_str("Proxy-Authorization: Basic ");
        request.push_str(&encoded);
        request.push_str("\r\n");
    }
    request.push_str("\r\n");
    write(stream, request.as_bytes()).await?;
    // CONNECT headers are small and bounded. Do not consume tunneled data.
    let mut header = Vec::new();
    loop {
        let mut byte = [0];
        read(stream, &mut byte).await?;
        header.push(byte[0]);
        if header.ends_with(b"\r\n\r\n") {
            break;
        }
        if header.len() >= 16 * 1024 {
            return Err("proxyProtocol".into());
        }
    }
    let first = header.split(|&b| b == b'\r').next().unwrap_or_default();
    let line = std::str::from_utf8(first).map_err(|_| "proxyProtocol")?;
    let mut parts = line.split_ascii_whitespace();
    if !matches!(parts.next(), Some("HTTP/1.0" | "HTTP/1.1")) {
        return Err("proxyProtocol".into());
    }
    match parts.next().and_then(|v| v.parse::<u16>().ok()) {
        Some(200..=299) => Ok(()),
        Some(407) => Err("proxyAuth".into()),
        Some(300..=599) => Err("proxyDenied".into()),
        _ => Err("proxyProtocol".into()),
    }
}

async fn socks5(
    stream: &mut (impl AsyncRead + AsyncWrite + Unpin + ?Sized),
    config: &Config,
    target: Address,
    port: u16,
    secret: &str,
) -> Result {
    let method = if config.user.is_empty() { 0 } else { 2 };
    write(stream, &[5, 1, method]).await?;
    let mut choice = [0; 2];
    read(stream, &mut choice).await?;
    if choice[0] != 5 {
        return Err("proxyProtocol".into());
    }
    if choice[1] != method {
        return Err("proxyAuth".into());
    }
    if method == 2 {
        if secret.is_empty() || secret.len() > 255 {
            return Err("proxyAuth".into());
        }
        let mut auth = Zeroizing::new(vec![1, config.user.len() as u8]);
        auth.extend_from_slice(config.user.as_bytes());
        auth.push(secret.len() as u8);
        auth.extend_from_slice(secret.as_bytes());
        write(stream, &auth).await?;
        read(stream, &mut choice).await?;
        if choice != [1, 0] {
            return Err("proxyAuth".into());
        }
    }
    let mut request = vec![5, 1, 0];
    target.socks(&mut request);
    request.extend_from_slice(&port.to_be_bytes());
    write(stream, &request).await?;
    let mut response = [0; 4];
    read(stream, &mut response).await?;
    if response[0] != 5 || response[2] != 0 {
        return Err("proxyProtocol".into());
    }
    if response[1] != 0 {
        return Err("proxyDenied".into());
    }
    socks_address(stream, response[3]).await?;
    Ok(())
}

pub async fn negotiate(
    stream: &mut (impl AsyncRead + AsyncWrite + Unpin + ?Sized),
    config: &Config,
    host: &str,
    port: u16,
    secret: &str,
) -> Result {
    if !config.valid() || port == 0 || secret.len() > 4096 {
        return Err("proxyProtocol".into());
    }
    let target = address(host)?;
    match config.kind {
        Kind::HttpConnect => http(stream, config, target, port, secret).await,
        Kind::Socks5 => socks5(stream, config, target, port, secret).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config(kind: Kind, user: &str) -> Config {
        Config {
            kind,
            host: "proxy.invalid".into(),
            port: 8080,
            user: user.into(),
            remember: false,
            blocked: false,
        }
    }

    #[tokio::test]
    async fn http_ipv6_and_banner_boundary() {
        let (mut client, mut server) = tokio::io::duplex(4096);
        let cfg = config(Kind::HttpConnect, "tester");
        let peer = async {
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(server.read_u8().await.unwrap());
            }
            let request = String::from_utf8(request).unwrap();
            assert!(request.starts_with("CONNECT [::1]:22 HTTP/1.1\r\nHost: [::1]:22\r\n"));
            assert!(request.contains("Proxy-Authorization: Basic dGVzdGVyOnNjcmV0"));
            server
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\nSSH-fixture")
                .await
                .unwrap();
        };
        let local = async {
            negotiate(&mut client, &cfg, "::1", 22, "scret")
                .await
                .unwrap();
            let mut banner = [0; 11];
            client.read_exact(&mut banner).await.unwrap();
            assert_eq!(&banner, b"SSH-fixture");
        };
        tokio::join!(peer, local);
    }

    #[tokio::test]
    async fn socks_dns_roundtrip_and_auth_downgrade_refusal() {
        let (mut client, mut server) = tokio::io::duplex(4096);
        let cfg = config(Kind::Socks5, "tester");
        let peer = async {
            let mut greeting = [0; 3];
            server.read_exact(&mut greeting).await.unwrap();
            assert_eq!(greeting, [5, 1, 2]);
            server.write_all(&[5, 0]).await.unwrap();
        };
        let local = async {
            assert_eq!(
                negotiate(&mut client, &cfg, "dest.invalid", 22, "fixture")
                    .await
                    .unwrap_err(),
                "proxyAuth"
            );
        };
        tokio::join!(peer, local);

        let (mut client, mut server) = tokio::io::duplex(4096);
        let cfg = config(Kind::Socks5, "");
        let peer = async {
            let mut greeting = [0; 3];
            server.read_exact(&mut greeting).await.unwrap();
            assert_eq!(greeting, [5, 1, 0]);
            server.write_all(&[5, 0]).await.unwrap();
            let mut header = [0; 4];
            server.read_exact(&mut header).await.unwrap();
            assert_eq!(header, [5, 1, 0, 3]);
            assert_eq!(
                socks_address(&mut server, 3).await.unwrap(),
                (Address::Name("dest.invalid".into()), 2222)
            );
            server
                .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 22])
                .await
                .unwrap();
        };
        let local = async {
            negotiate(&mut client, &cfg, "dest.invalid", 2222, "")
                .await
                .unwrap()
        };
        tokio::join!(peer, local);
    }
}
