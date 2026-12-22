//! Portable subset of OpenSSH configuration. Executable directives are never
//! interpreted. Unrepresentable routing directives require manual review.
use crate::{
    migration,
    session::Result,
    storage::Profile,
    tunnel::{Mode, Spec},
    tunnel_catalog::Template,
};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

fn id(seed: &str, label: &str) -> String {
    let digest = Sha256::digest(format!("{seed}\0{label}").as_bytes());
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 15) | 0x50;
    bytes[8] = (bytes[8] & 63) | 0x80;
    Uuid::from_bytes(bytes).to_string()
}
fn tokens(line: &str) -> Result<Vec<String>> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut iterator = line.chars().peekable();
    while let Some(c) = iterator.next() {
        if c == '\\' {
            if iterator
                .peek()
                .is_some_and(|n| matches!(n, '\\' | '"' | '\'' | ' ' | '\t' | '#'))
            {
                word.push(iterator.next().unwrap());
            } else {
                word.push(c);
            }
        } else if let Some(end) = quote {
            if c == end {
                quote = None
            } else {
                word.push(c);
            }
        } else if matches!(c, '"' | '\'') {
            quote = Some(c)
        } else if c == '#' {
            break;
        } else if c.is_whitespace() {
            if !word.is_empty() {
                words.push(std::mem::take(&mut word));
            }
        } else if c == '=' && words.is_empty() {
            if !word.is_empty() {
                words.push(std::mem::take(&mut word));
            }
        } else {
            word.push(c)
        }
    }
    if quote.is_some() {
        return Err("format".into());
    }
    if !word.is_empty() {
        words.push(word);
    }
    if words.get(1).is_some_and(|v| v == "=") {
        words.remove(1);
    }
    if words.get(1).is_some_and(|v| v.starts_with('=')) {
        words[1].remove(0);
    }
    Ok(words)
}
fn literal(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && !s
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "*?!%$\u{60}#/\\".contains(c))
}
fn safe_host(s: &str) -> bool {
    literal(s) && crate::proxy::address(s).is_ok()
}
fn safe_user(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 255
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.' | b'@'))
}
fn safe_key(s: &str) -> bool {
    s.len() <= 4096
        && !s
            .chars()
            .any(|c| c.is_control() || matches!(c, '%' | '$' | '\u{60}'))
}
fn warn(warnings: &mut Vec<String>, line: usize, directive: &str) {
    if warnings.len() < 128 {
        warnings.push(format!("Line {line}: {directive} was skipped"))
    }
}
#[derive(Clone, Default)]
struct Block {
    host: String,
    user: String,
    port: Option<u16>,
    identity: String,
    jump: String,
    forwards: Vec<Spec>,
    requires_review: bool,
}
fn parse_port(s: &str) -> Option<u16> {
    s.parse::<u16>().ok().filter(|v| *v > 0)
}
fn host_port(s: &str) -> Option<(&str, u16)> {
    let (host, port) = s.rsplit_once(':')?;
    let port = parse_port(port)?;
    let host = host
        .strip_prefix('[')
        .and_then(|v| v.strip_suffix(']'))
        .unwrap_or(host);
    safe_host(host).then_some((host, port))
}
fn listen(s: &str) -> Option<u16> {
    if let Some(port) = parse_port(s) {
        return Some(port);
    }
    let (host, port) = host_port(s)?;
    matches!(host, "127.0.0.1" | "localhost" | "::1").then_some(port)
}
fn forward(mode: Mode, args: &[String]) -> Option<Spec> {
    if mode == Mode::Dynamic {
        if args.len() != 1 {
            return None;
        }
        return Some(Spec {
            mode,
            listen_port: listen(&args[0])?,
            target_host: String::new(),
            target_port: 0,
        });
    }
    if args.len() != 2 {
        return None;
    }
    let (host, port) = host_port(&args[1])?;
    Some(Spec {
        mode,
        listen_port: listen(&args[0])?,
        target_host: host.into(),
        target_port: port,
    })
}
fn profile(seed: &str, alias: &str, b: &Block) -> Result<Profile> {
    let host = if b.host.is_empty() { alias } else { &b.host };
    if !safe_host(host) {
        return Err("format".into());
    }
    let auth = if b.identity.is_empty() {
        "password"
    } else {
        "key"
    };
    serde_json::from_value(serde_json::json!({"id":id(seed,alias),"name":alias,"host":host,"port":b.port.unwrap_or(22),"user":b.user,"auth":auth,"group":"OpenSSH","blocked":b.requires_review})).map_err(|_|"format".into())
}
fn hop(
    seed: &str,
    part: &str,
    previous: &str,
    blocks: &HashMap<String, Block>,
    profiles: &mut Vec<Profile>,
    files: &mut HashMap<String, String>,
) -> Result<String> {
    if let Some(block) = blocks.get(part) {
        if previous.is_empty() {
            return Ok(id(seed, part));
        }
        let mut p = profile(seed, part, block)?;
        p.id = id(seed, &format!("hop:{part}:{previous}"));
        p.jump_id = previous.into();
        p.name = format!("{part} (jump)");
        if !block.identity.is_empty() {
            files.insert(p.id.clone(), block.identity.clone());
        }
        if !profiles.iter().any(|q| q.id == p.id) {
            profiles.push(p.clone());
        }
        return Ok(p.id);
    }
    let (user, host) = part.rsplit_once('@').map_or(("", part), |(u, h)| (u, h));
    if !user.is_empty() && !safe_user(user) {
        return Err("format".into());
    }
    let (name, port) = if let Some((host, port)) = host_port(host) {
        (host, port)
    } else {
        (host, 22)
    };
    if !safe_host(name) {
        return Err("format".into());
    }
    let block = Block {
        host: name.into(),
        port: Some(port),
        user: user.into(),
        ..Default::default()
    };
    let mut p = profile(seed, name, &block)?;
    p.id = id(seed, &format!("hop:{part}:{previous}"));
    p.jump_id = previous.into();
    if !profiles.iter().any(|q| q.id == p.id) {
        profiles.push(p.clone());
    }
    Ok(p.id)
}
pub(crate) fn parse(text: &str) -> Result<migration::Package> {
    if text.is_empty() || text.len() > 2 * 1024 * 1024 {
        return Err("large".into());
    }
    let seed = format!("{:x}", Sha256::digest(text.as_bytes()));
    let mut blocks = HashMap::<String, Block>::new();
    let mut current = Vec::<String>::new();
    let mut warnings = Vec::new();
    let mut global_review = false;
    for (n, line) in text.trim_start_matches('\u{feff}').lines().enumerate() {
        let words = tokens(line)?;
        if words.is_empty() {
            continue;
        }
        let key = words[0].to_ascii_lowercase();
        let args = &words[1..];
        if key == "host" {
            current.clear();
            for alias in args {
                if !literal(alias) || !safe_host(alias) {
                    warn(&mut warnings, n + 1, "Host pattern");
                    continue;
                }
                blocks.entry(alias.clone()).or_default();
                current.push(alias.clone());
            }
            if blocks.len() > 10000 {
                return Err("large".into());
            }
            continue;
        }
        if key == "match" {
            current.clear();
            warn(&mut warnings, n + 1, "Match");
            continue;
        }
        if current.is_empty() {
            if matches!(
                key.as_str(),
                "proxyjump" | "proxycommand" | "hostname" | "include"
            ) {
                global_review = true;
            }
            warn(&mut warnings, n + 1, "global directive");
            continue;
        }
        let one = args.first().filter(|_| args.len() == 1);
        for alias in &current {
            let b = blocks.get_mut(alias).ok_or("format")?;
            match key.as_str() {
                "hostname" if one.is_some_and(|v| safe_host(v)) => {
                    if b.host.is_empty() {
                        b.host = one.unwrap().clone();
                    }
                }
                "user" if one.is_some_and(|v| safe_user(v)) => {
                    if b.user.is_empty() {
                        b.user = one.unwrap().clone();
                    }
                }
                "port" if one.and_then(|s| parse_port(s)).is_some() => {
                    if b.port.is_none() {
                        b.port = one.and_then(|v| parse_port(v));
                    }
                }
                "identityfile" if one.is_some_and(|v| safe_key(v)) => {
                    if b.identity.is_empty() {
                        b.identity = one.unwrap().clone();
                    } else {
                        warn(&mut warnings, n + 1, "additional IdentityFile");
                    }
                }
                "proxyjump" if one.is_some_and(|v| v.len() <= 2048) => {
                    if b.jump.is_empty() {
                        b.jump = one.unwrap().clone();
                    }
                }
                "localforward" | "remoteforward" | "dynamicforward" => {
                    let mode = match key.as_str() {
                        "localforward" => Mode::Local,
                        "remoteforward" => Mode::Remote,
                        _ => Mode::Dynamic,
                    };
                    if let Some(spec) = forward(mode, args).filter(|_| b.forwards.len() < 32) {
                        b.forwards.push(spec)
                    } else {
                        warn(&mut warnings, n + 1, "forward");
                    }
                }
                "proxycommand" | "include" | "hostname" | "proxyjump" => {
                    b.requires_review = true;
                    warn(&mut warnings, n + 1, &key);
                }
                _ => warn(&mut warnings, n + 1, &key),
            }
        }
    }
    let mut profiles = Vec::new();
    let mut files = HashMap::new();
    let mut tunnels = Vec::new();
    let mut aliases: Vec<_> = blocks.keys().cloned().collect();
    aliases.sort();
    for alias in &aliases {
        let block = &blocks[alias];
        let p = profile(&seed, alias, block)?;
        if !block.identity.is_empty() {
            files.insert(p.id.clone(), block.identity.clone());
        }
        for (i, spec) in block.forwards.iter().enumerate() {
            let template = Template {
                id: id(&seed, &format!("forward:{alias}:{i}")),
                rev: 1,
                name: format!("OpenSSH forward {}", i + 1),
                spec: spec.clone(),
                auto_restore: false,
            };
            tunnels.push((p.id.clone(), template));
        }
        profiles.push(p);
    }
    for alias in aliases {
        let b = &blocks[&alias];
        if b.jump.is_empty() || b.jump.eq_ignore_ascii_case("none") {
            continue;
        }
        let chain = b.jump.split(',').collect::<Vec<_>>();
        if chain.len() > crate::ssh_route::MAX_HOPS || chain.iter().any(|s| s.is_empty()) {
            return Err("jumpLimit".into());
        }
        let mut previous = String::new();
        for part in chain {
            previous = hop(
                &seed,
                part.trim(),
                &previous,
                &blocks,
                &mut profiles,
                &mut files,
            )?;
        }
        let target = id(&seed, &alias);
        profiles
            .iter_mut()
            .find(|p| p.id == target)
            .ok_or("format")?
            .jump_id = previous;
    }
    if global_review {
        for p in &mut profiles {
            p.blocked = true;
        }
    }
    if profiles.is_empty() {
        return Err("format".into());
    }
    migration::ssh_package(profiles, files, tunnels, warnings)
}
fn alias(id: &str) -> String {
    format!("tide-{id}")
}
fn atom(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}
fn authority(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{}]:{port}", host.trim_matches(['[', ']']))
    } else {
        format!("{host}:{port}")
    }
}
pub(crate) fn export<'a>(
    profiles: &[Profile],
    actual: &[Profile],
    tunnels: impl Iterator<Item = (&'a String, &'a Template)>,
) -> Result<(String, Vec<String>, usize)> {
    let mut out = String::from("# TideTerm OpenSSH profiles\n");
    let mut warnings = Vec::new();
    let mut allowed: HashSet<String> = profiles
        .iter()
        .filter(|p| {
            p.proxy.is_none()
                && !p.is_blocked()
                && safe_host(&p.host)
                && (p.user.is_empty() || safe_user(&p.user))
        })
        .map(|p| p.id.clone())
        .collect();
    loop {
        let invalid = profiles
            .iter()
            .filter(|p| {
                allowed.contains(&p.id) && !p.jump_id.is_empty() && !allowed.contains(&p.jump_id)
            })
            .map(|p| p.id.clone())
            .collect::<Vec<_>>();
        if invalid.is_empty() {
            break;
        }
        for id in invalid {
            allowed.remove(&id);
        }
    }
    let forwards = tunnels.collect::<Vec<_>>();
    for p in profiles {
        if !allowed.contains(&p.id) {
            if warnings.len() < 128 {
                warnings.push(format!("{}: proxy or unsupported login settings", p.name));
            }
            continue;
        }
        out.push_str(&format!(
            "\nHost {}\n  HostName {}\n  Port {}\n",
            alias(&p.id),
            p.host,
            p.port
        ));
        if !p.user.is_empty() {
            out.push_str(&format!("  User {}\n", p.user));
        }
        if let Some(key) = actual
            .iter()
            .find(|v| v.id == p.id && v.auth == "key" && !v.key_path.is_empty())
            .map(|v| &v.key_path)
        {
            if safe_key(key) {
                out.push_str(&format!("  IdentityFile {}\n", atom(key)));
            }
        }
        if !p.jump_id.is_empty() {
            out.push_str(&format!("  ProxyJump {}\n", alias(&p.jump_id)));
        }
        for (_, t) in forwards.iter().filter(|(id, _)| **id == p.id) {
            let s = &t.spec;
            if s.listen_port == 0 {
                continue;
            }
            match s.mode {
                Mode::Dynamic => {
                    out.push_str(&format!("  DynamicForward 127.0.0.1:{}\n", s.listen_port))
                }
                Mode::Local | Mode::Remote => out.push_str(&format!(
                    "  {} 127.0.0.1:{} {}\n",
                    if s.mode == Mode::Local {
                        "LocalForward"
                    } else {
                        "RemoteForward"
                    },
                    s.listen_port,
                    authority(&s.target_host, s.target_port)
                )),
            }
        }
    }
    Ok((out, warnings, allowed.len()))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn literal_directives_and_forward() {
        let p=parse("Host jump\n HostName jump.invalid\n User fixture\nHost demo\n HostName node.invalid\n User fixture\n Port 2200\n ProxyJump jump\n IdentityFile \"C:/fixture key\"\n LocalForward 12345 127.0.0.1:80\n RemoteForward 12346 127.0.0.1:81\n DynamicForward 1080\n ProxyCommand malicious fixture\nHost *\n User ignored\n").unwrap();
        assert_eq!(p.backup.profiles.len(), 2);
        let demo = p.backup.profiles.iter().find(|v| v.name == "demo").unwrap();
        assert!(demo.blocked);
        assert!(!demo.jump_id.is_empty());
        assert_eq!(p.identity_files[&demo.id], "C:/fixture key");
        assert_eq!(p.extras.tunnels.len(), 3);
        assert!(!p.warnings.is_empty());
        assert!(parse("Host a\n ProxyJump b\nHost b\n ProxyJump a\n").is_err());
    }
}
