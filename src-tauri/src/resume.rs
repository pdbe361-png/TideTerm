use crate::{browse::linked, session::Result};
use russh_sftp::{client::SftpSession, protocol::FileAttributes};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::SeekFrom, path::Path, time::UNIX_EPOCH};
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt, AsyncSeek, AsyncSeekExt},
};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Stamp {
    pub size: u64,
    modified: Option<String>,
}
impl Stamp {
    pub fn local(m: &std::fs::Metadata) -> Result<Self> {
        if !m.is_file() || linked(m) {
            return Err("special".into());
        }
        let modified = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos().to_string());
        Ok(Self {
            size: m.len(),
            modified,
        })
    }
    pub fn remote(m: &FileAttributes) -> Result<Self> {
        if !m.is_regular() {
            return Err("special".into());
        }
        Ok(Self {
            size: m.size.ok_or("length")?,
            modified: m.mtime.map(|t| t.to_string()),
        })
    }
}

// Persisted only in a protected recovery record. Never accept a temporary path from the webview.
#[derive(Clone, Serialize, Deserialize)]
pub struct Checkpoint {
    #[serde(default)]
    pub strict: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    nonce: String,
    pub source: Stamp,
    pub bytes: u64,
    pub(crate) hash: String,
}
impl Checkpoint {
    pub fn start(source: Stamp, planned: Option<u64>, previous: Option<Self>) -> Result<Self> {
        if planned.is_some_and(|n| n != source.size) {
            return Err("changed".into());
        }
        if let Some(old) = previous {
            if source != old.source {
                return Err("changed".into());
            }
            if old.bytes == 0
                || old.bytes > source.size
                || uuid::Uuid::parse_str(&old.nonce).is_err()
            {
                return Err("partial".into());
            }
            return Ok(old);
        }
        Ok(Self {
            strict: false,
            route: None,
            nonce: uuid::Uuid::new_v4().to_string(),
            source,
            bytes: 0,
            hash: String::new(),
        })
    }
    pub fn suffix(&self) -> String {
        format!(".tideterm-{}.part", self.nonce)
    }
    pub fn record(&mut self, done: u64, digest: Sha256) {
        self.bytes = done;
        self.hash = format!("{:x}", digest.finalize());
    }
    pub async fn upload(
        &mut self,
        cli: &SftpSession,
        temp: &str,
        src: &mut (impl AsyncRead + Unpin),
    ) -> Result<Sha256> {
        let part = cli
            .symlink_metadata(temp.to_string())
            .await
            .map_err(|_| "partial")?;
        if !part.is_regular() || part.is_empty() || part.len() > self.source.size {
            return Err("partial".into());
        }
        // Some SFTP writes may still have been in flight at disconnect. Trust
        // only the actual prefix on disk after comparing it with the source.
        let count = self.bytes.min(part.len());
        let mut reader = cli.open(temp.to_string()).await.map_err(|_| "partial")?;
        let remote = prefix(&mut reader, count).await?;
        let digest = prefix(src, count).await?;
        let local = digest.clone().finalize();
        if local != remote.finalize() || (count == self.bytes && format!("{local:x}") != self.hash)
        {
            return Err("partial".into());
        }
        self.record(count, digest.clone());
        Ok(digest)
    }
    pub async fn download(
        &self,
        temp: &Path,
        src: &mut (impl AsyncRead + AsyncSeek + Unpin),
    ) -> Result<Sha256> {
        let part = fs::symlink_metadata(temp).await.map_err(|_| "partial")?;
        if linked(&part)
            || !part.is_file()
            || part.len() < self.bytes
            || part.len() > self.source.size
        {
            return Err("partial".into());
        }
        let mut reader = fs::File::open(temp).await.map_err(|_| "partial")?;
        let digest = prefix(&mut reader, self.bytes).await?;
        if format!("{:x}", digest.clone().finalize()) != self.hash {
            return Err("partial".into());
        }
        // With an SFTP mtime, check the remote join as well as size and mtime.
        // Servers omitting mtime require a full source prefix comparison.
        let start = if !self.strict && self.source.modified.is_some() {
            self.bytes.saturating_sub(32 * 1024)
        } else {
            0
        };
        seek(src, start).await?;
        seek(&mut reader, start).await?;
        let len = self.bytes - start;
        if prefix(src, len).await?.finalize() != prefix(&mut reader, len).await?.finalize() {
            return Err("changed".into());
        }
        Ok(digest)
    }
}
pub async fn seek(file: &mut (impl AsyncSeek + Unpin), offset: u64) -> Result {
    file.seek(SeekFrom::Start(offset))
        .await
        .map_err(|_| "partial")?;
    Ok(())
}
async fn prefix(file: &mut (impl AsyncRead + Unpin), mut len: u64) -> Result<Sha256> {
    let mut digest = Sha256::new();
    let mut buf = vec![0; 64 * 1024];
    while len > 0 {
        let n = len.min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..n])
            .await
            .map_err(|_| "partial")?;
        digest.update(&buf[..n]);
        len -= n as u64;
    }
    Ok(digest)
}
