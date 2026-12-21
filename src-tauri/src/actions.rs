use crate::session::{Id, Result, Sessions};
use russh_sftp::{
    client::SftpSession,
    protocol::{FileAttributes, OpenFlags},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::{timeout, Duration},
};
#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct Info {
    pub dir: bool,
    pub size: u64,
    pub mode: Option<u32>,
    uid: Option<u32>,
    gid: Option<u32>,
    mtime: Option<u32>,
    hash: Option<String>,
}
pub fn valid(path: &str) -> bool {
    crate::plan::valid_remote(path)
        && !path.ends_with('/')
        && !path.contains("//")
        && !path.contains('\\')
        && path.len() <= 4096
        && !path.chars().any(char::is_control)
}
pub async fn parent(cli: &SftpSession, path: &str) -> Result {
    if !valid(path) {
        return Err("path".into());
    }
    let dir = path.rsplit_once('/').ok_or("path")?.0;
    if !dir.is_empty() && cli.canonicalize(dir.to_owned()).await.map_err(|_| "path")? != dir {
        return Err("special".into());
    }
    Ok(())
}
pub async fn info(cli: &SftpSession, path: &str) -> Result<Info> {
    parent(cli, path).await?;
    let meta = cli
        .symlink_metadata(path.to_owned())
        .await
        .map_err(|_| "missing")?;
    if !(meta.is_regular() || meta.is_dir()) {
        return Err("special".into());
    }
    let hash = if meta.is_regular()
        && meta.len() <= 1024 * 1024
        && meta.permissions.is_some_and(|m| m & 0o444 != 0)
    {
        match cli.open(path.to_owned()).await {
            Ok(file) => {
                let mut buf = Vec::new();
                file.take(1024 * 1024 + 1)
                    .read_to_end(&mut buf)
                    .await
                    .map_err(|_| "changed")?;
                Some(format!("{:x}", Sha256::digest(&buf)))
            }
            Err(_) => None,
        }
    } else {
        None
    };
    Ok(Info {
        dir: meta.is_dir(),
        size: meta.len(),
        mode: meta.permissions.map(|m| m & 0o7777),
        uid: meta.uid,
        gid: meta.gid,
        mtime: meta.mtime,
        hash,
    })
}
pub async fn available(cli: &SftpSession, path: &str) -> Result {
    parent(cli, path).await?;
    if cli.symlink_metadata(path.to_owned()).await.is_ok() {
        return Err("exists".into());
    }
    Ok(())
}
pub async fn create(cli: &SftpSession, path: &str) -> Result<russh_sftp::client::fs::File> {
    let mut attrs = FileAttributes::empty();
    attrs.permissions = Some(0o600);
    cli.open_with_flags_and_attributes(
        path.to_owned(),
        OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::EXCLUDE,
        attrs,
    )
    .await
    .map_err(|_| "write".to_owned())
}
pub async fn publish(cli: &SftpSession, dest: &str, bytes: &[u8]) -> Result {
    available(cli, dest).await?;
    let tmp = format!("{}.tideterm-{}.part", dest, uuid::Uuid::new_v4());
    let mut writer = create(cli, &tmp).await?;
    let outcome = async {
        writer.write_all(bytes).await.map_err(|_| "write")?;
        writer.shutdown().await.map_err(|_| "write")?;
        let meta = cli
            .symlink_metadata(tmp.clone())
            .await
            .map_err(|_| "changed")?;
        if !meta.is_regular() || meta.len() != bytes.len() as u64 {
            return Err("changed".into());
        }
        available(cli, dest).await?;
        cli.rename(tmp.clone(), dest.to_owned())
            .await
            .map_err(|_| "rename".to_owned())
    }
    .await;
    if outcome.is_err() {
        let _ = cli.remove_file(tmp).await;
    }
    outcome
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    kind: String,
    path: String,
    target: Option<String>,
    mode: Option<u32>,
    expected: Option<Info>,
}
async fn perform(cli: &SftpSession, req: Request) -> Result<Option<Info>> {
    let path = req.path;
    let action = req.kind.as_str();
    if action == "mkdir" || action == "touch" {
        available(cli, &path).await?;
        if action == "mkdir" {
            cli.create_dir(path).await.map_err(|_| "write")?
        } else {
            create(cli, &path)
                .await?
                .shutdown()
                .await
                .map_err(|_| "write")?
        }
        return Ok(None);
    }
    let current = info(cli, &path).await?;
    if action == "inspect" {
        return Ok(Some(current));
    }
    if Some(&current) != req.expected.as_ref() {
        return Err("changed".into());
    }
    match action {
        "delete" => {
            if current.dir {
                if cli
                    .read_dir(path.clone())
                    .await
                    .map_err(|_| "read")?
                    .any(|e| !matches!(e.file_name().as_str(), "." | ".."))
                {
                    return Err("notEmpty".into());
                }
                cli.remove_dir(path).await.map_err(|_| "write")?;
            } else {
                cli.remove_file(path).await.map_err(|_| "write")?
            }
        }
        "mode" => {
            let mode = req.mode.filter(|m| *m <= 0o777).ok_or("invalid")?;
            if current.mode.is_none_or(|v| v > 0o777) {
                return Err("special".into());
            }
            let mut attrs = FileAttributes::empty();
            attrs.permissions = Some(mode);
            cli.set_metadata(path.clone(), attrs)
                .await
                .map_err(|_| "write")?;
            if info(cli, &path).await?.mode != Some(mode) {
                return Err("verify".into());
            }
        }
        "rename" | "move" | "copy" | "gzip" | "gunzip" => {
            let target = req.target.ok_or("path")?;
            available(cli, &target).await?;
            if matches!(action, "copy" | "gzip" | "gunzip") {
                if current.dir || current.size > 32 * 1024 * 1024 {
                    return Err("limit".into());
                }
                let mut bytes = Vec::new();
                cli.open(path.clone())
                    .await
                    .map_err(|_| "read")?
                    .take(current.size + 1)
                    .read_to_end(&mut bytes)
                    .await
                    .map_err(|_| "read")?;
                if bytes.len() as u64 != current.size || info(cli, &path).await? != current {
                    return Err("changed".into());
                }
                if action != "copy" {
                    let expand = action == "gunzip";
                    bytes = tokio::task::spawn_blocking(move || gzip(bytes, expand))
                        .await
                        .map_err(|_| "gzip")??;
                }
                publish(cli, &target, &bytes).await?;
            } else {
                if target.starts_with(&format!("{path}/")) {
                    return Err("path".into());
                }
                cli.rename(path, target).await.map_err(|_| "rename")?;
            }
        }
        _ => return Err("invalid".into()),
    }
    Ok(None)
}
#[tauri::command]
pub async fn file_action(
    s: State<'_, Sessions>,
    db: State<'_, crate::storage::Storage>,
    id: Id,
    request: Request,
) -> Result<Option<Info>> {
    let files = s.files(&id)?;
    if request.kind != "inspect" {
        files.allow_write()?;
        crate::audit::record(
            &db,
            crate::audit::Event::FileChange,
            files.profile.get().map(|p| p.id.as_str()),
        )
        .await;
    }
    tokio::select! {
    _=files.stop.cancelled()=>Err("closed".into()),
    res=timeout(Duration::from_secs(90),async{
    let cli=files.connect().await?;
    let r=perform(&cli,request).await;
    let _=cli.close().await;
    r
    })=>res.map_err(|_|"timeout")?,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TreeModeRequest {
    path: String,
    expected: Info,
    directory_mode: u32,
    file_mode: Option<u32>,
    child_directories: bool,
}

#[derive(Serialize)]
pub struct TreeModeReview {
    token: String,
    files: usize,
    directories: usize,
    skipped: usize,
}

#[derive(PartialEq, Serialize)]
pub(crate) struct ModeSnapshot {
    permissions: Option<u32>,
    size: Option<u64>,
    uid: Option<u32>,
    gid: Option<u32>,
    mtime: Option<u32>,
}

impl From<&FileAttributes> for ModeSnapshot {
    fn from(meta: &FileAttributes) -> Self {
        Self {
            permissions: meta.permissions,
            size: meta.size,
            uid: meta.uid,
            gid: meta.gid,
            mtime: meta.mtime,
        }
    }
}

struct ModeItem {
    path: String,
    before: ModeSnapshot,
    mode: u32,
}

// Walk only actual directories. Keep a deterministic preflight of every entry,
// including skipped links, and visit children before changing directory modes.
async fn mode_plan(
    cli: &SftpSession,
    request: &TreeModeRequest,
) -> Result<(TreeModeReview, Vec<ModeItem>)> {
    if !request.expected.dir
        || request.expected.mode.is_none_or(|m| m > 0o777)
        || request.directory_mode > 0o777
        || request.file_mode.is_some_and(|m| m > 0o777)
        || !(request.child_directories || request.file_mode.is_some())
    {
        return Err("invalid".into());
    }
    if info(cli, &request.path).await? != request.expected {
        return Err("changed".into());
    }
    let mut pending = vec![(request.path.clone(), 0usize)];
    let mut seen = std::collections::HashSet::new();
    let mut items = Vec::new();
    let mut review = TreeModeReview {
        token: String::new(),
        files: 0,
        directories: 0,
        skipped: 0,
    };
    let mut digest = Sha256::new();
    digest.update(
        serde_json::to_vec(&(
            request.directory_mode,
            request.file_mode,
            request.child_directories,
        ))
        .map_err(|_| "invalid")?,
    );
    while let Some((path, depth)) = pending.pop() {
        if depth > 32 || seen.len() >= 10_000 {
            return Err("modeTreeLimit".into());
        }
        if !seen.insert(path.clone()) {
            return Err("changed".into());
        }
        parent(cli, &path).await?;
        let meta = cli
            .symlink_metadata(path.clone())
            .await
            .map_err(|_| "changed")?;
        let before = ModeSnapshot::from(&meta);
        digest.update(serde_json::to_vec(&(&path, &before)).map_err(|_| "invalid")?);
        let directory = meta.is_dir();
        let mode = if directory && (depth == 0 || request.child_directories) {
            Some(request.directory_mode)
        } else if meta.is_regular() {
            request.file_mode
        } else {
            None
        };
        if !(directory || meta.is_regular()) || meta.permissions.is_none_or(|m| m & 0o7000 != 0) {
            review.skipped += 1;
        } else if let Some(mode) = mode {
            if directory {
                review.directories += 1;
            } else {
                review.files += 1;
            }
            items.push(ModeItem {
                path: path.clone(),
                before,
                mode,
            });
        }
        if directory {
            let mut children = Vec::new();
            // A canonical path check prevents traversal through directory links.
            if cli
                .canonicalize(path.clone())
                .await
                .map_err(|_| "changed")?
                != path
            {
                return Err("changed".into());
            }
            for entry in cli.read_dir(path.clone()).await.map_err(|_| "read")? {
                let name = entry.file_name();
                if matches!(name.as_str(), "." | "..") {
                    continue;
                }
                let child = format!("{path}/{name}");
                if !valid(&child) || name.contains('/') {
                    return Err("path".into());
                }
                if seen.len() + pending.len() + children.len() >= 10_000 {
                    return Err("modeTreeLimit".into());
                }
                children.push(child);
            }
            children.sort_unstable();
            pending.extend(children.into_iter().rev().map(|child| (child, depth + 1)));
        }
    }
    if review.directories == 0 {
        return Err("changed".into());
    }
    items.reverse();
    review.token = format!("{:x}", digest.finalize());
    Ok((review, items))
}

#[derive(Default, Serialize)]
pub struct TreeModeResult {
    changed: usize,
    unchanged: usize,
    failed: usize,
    skipped: usize,
    failures: Vec<String>,
}

async fn change_mode(cli: &SftpSession, item: &ModeItem) -> Result<bool> {
    parent(cli, &item.path).await?;
    let meta = cli
        .symlink_metadata(item.path.clone())
        .await
        .map_err(|_| "changed")?;
    if ModeSnapshot::from(&meta) != item.before {
        return Err("changed".into());
    }
    if meta.permissions.map(|m| m & 0o7777) == Some(item.mode) {
        return Ok(false);
    }
    let mut attrs = FileAttributes::empty();
    attrs.permissions = Some(item.mode);
    cli.set_metadata(item.path.clone(), attrs)
        .await
        .map_err(|_| "write")?;
    let updated = cli
        .symlink_metadata(item.path.clone())
        .await
        .map_err(|_| "verify")?;
    if updated.permissions.map(|m| m & 0o7777) != Some(item.mode)
        || updated.is_dir() != meta.is_dir()
        || updated.is_regular() != meta.is_regular()
        || updated.uid != meta.uid
        || updated.gid != meta.gid
    {
        return Err("verify".into());
    }
    Ok(true)
}

#[tauri::command]
pub async fn directory_mode_preview(
    s: State<'_, Sessions>,
    id: Id,
    request: TreeModeRequest,
) -> Result<TreeModeReview> {
    let files = s.files(&id)?;
    files.allow_write()?;
    tokio::select! {
        _=files.stop.cancelled()=>Err("closed".into()),
        result=timeout(Duration::from_secs(90),async {
            let cli=files.connect().await?;
            let result=mode_plan(&cli,&request).await.map(|(review,_)|review);
            let _=cli.close().await;
            result
        })=>result.map_err(|_|"timeout")?,
    }
}

#[tauri::command]
pub async fn directory_mode_apply(
    s: State<'_, Sessions>,
    db: State<'_, crate::storage::Storage>,
    id: Id,
    request: TreeModeRequest,
    token: String,
) -> Result<TreeModeResult> {
    let files = s.files(&id)?;
    files.allow_write()?;
    crate::audit::record(
        &db,
        crate::audit::Event::FileChange,
        files.profile.get().map(|p| p.id.as_str()),
    )
    .await;
    tokio::select! {
        _=files.stop.cancelled()=>Err("closed".into()),
        result=timeout(Duration::from_secs(180),async {
            let cli=files.connect().await?;
            let result=async {
                let (review,items)=mode_plan(&cli,&request).await?;
                if review.token != token { return Err("changed".into()); }
                let mut outcome=TreeModeResult { skipped: review.skipped, ..Default::default() };
                for item in items {
                    match change_mode(&cli,&item).await {
                        Ok(true)=>outcome.changed += 1,
                        Ok(false)=>outcome.unchanged += 1,
                        Err(_)=>{
                            outcome.failed += 1;
                            if outcome.failures.len() < 8 { outcome.failures.push(item.path); }
                        }
                    }
                }
                Ok(outcome)
            }.await;
            let _=cli.close().await;
            result
        })=>result.map_err(|_|"timeout")?,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn t102_path_guards() {
        for p in [
            "/", "/a/..", "/a/../b", "/a//b", "/b\nc", "relative", "//other",
        ] {
            assert!(!valid(p))
        }
        assert!(valid("/目录/文本 'a'"));
    }
}
fn gzip(data: Vec<u8>, expand: bool) -> Result<Vec<u8>> {
    use std::io::Read;
    let mut stream: Box<dyn Read> = if expand {
        Box::new(flate2::read::MultiGzDecoder::new(data.as_slice()))
    } else {
        Box::new(flate2::read::GzEncoder::new(
            data.as_slice(),
            flate2::Compression::fast(),
        ))
    };
    let mut out = Vec::new();
    let max = 32 * 1024 * 1024;
    stream
        .by_ref()
        .take(max + 1)
        .read_to_end(&mut out)
        .map_err(|_| "gzip")?;
    if out.len() as u64 > max {
        return Err("limit".into());
    }
    Ok(out)
}
#[test]
fn t103_gzip() {
    let bytes = vec![42; 8192];
    assert_eq!(
        gzip(gzip(bytes.clone(), false).unwrap(), true).unwrap(),
        bytes
    );
    assert!(gzip(vec![42; 5], true).is_err());
    assert!(gzip(gzip(vec![0; 33 * 1024 * 1024], false).unwrap(), true).is_err());
}
