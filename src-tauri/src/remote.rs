use crate::{
    session::{Id, Result, Sessions},
    text_encoding::{self, Encoding},
};
use russh_sftp::{
    client::SftpSession,
    protocol::{FileAttributes, OpenFlags},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::State;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};
pub(crate) const LIMIT: usize = 1024 * 1024;
pub(crate) const EXTERNAL_LIMIT: usize = 8 * LIMIT;
#[derive(Serialize)]
pub struct Document {
    pub(crate) text: String,
    pub(crate) stamp: String,
    pub(crate) encoding: Encoding,
    #[serde(rename = "historySaved", skip_serializing_if = "Option::is_none")]
    pub(crate) history_saved: Option<bool>,
}

pub(crate) async fn read(
    cli: &SftpSession,
    path: &str,
    limit: usize,
) -> Result<(Document, FileAttributes)> {
    let meta = cli.symlink_metadata(path).await.map_err(|_| "read")?;
    if !meta.is_regular() || meta.permissions.unwrap_or(0) & 0o7000 != 0 {
        return Err("special".into());
    }
    if meta.len() > limit as u64 {
        return Err("large".into());
    }
    let file = cli.open(path).await.map_err(|_| "read")?;
    let mut bytes = Vec::new();
    file.take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| "read")?;
    if bytes.len() > limit {
        return Err("large".into());
    }
    let (text, encoding) = text_encoding::decode(&bytes)?;
    let stamp = format!(
        "{:x}:{:?}:{:?}:{:?}:{:?}{}",
        Sha256::digest(&bytes),
        meta.mtime,
        meta.uid,
        meta.gid,
        meta.permissions,
        encoding.tag()
    );
    Ok((
        Document {
            text,
            stamp,
            encoding,
            history_saved: None,
        },
        meta,
    ))
}

pub(crate) async fn permissions(
    cli: &SftpSession,
    tmp: &str,
    meta: &FileAttributes,
    mut actual: FileAttributes,
) -> Result {
    if actual.uid != meta.uid || actual.gid != meta.gid {
        let (Some(uid), Some(gid)) = (meta.uid, meta.gid) else {
            return Err("owner".into());
        };
        let mut ownership = FileAttributes::empty();
        ownership.uid = Some(uid);
        ownership.gid = Some(gid);
        // A privileged login can preserve even files belonging to a service
        // account. Only change the temporary file, then verify both IDs.
        cli.set_metadata(tmp.to_owned(), ownership)
            .await
            .map_err(|_| "owner")?;
        actual = cli
            .symlink_metadata(tmp.to_owned())
            .await
            .map_err(|_| "owner")?;
        if actual.uid != meta.uid || actual.gid != meta.gid {
            return Err("owner".into());
        }
    }
    let wanted = meta.permissions.ok_or("special")? & 0o777;
    if actual.permissions.map(|p| p & 0o777) != Some(wanted) {
        let mut mode = FileAttributes::empty();
        mode.permissions = Some(wanted);
        cli.set_metadata(tmp.to_owned(), mode)
            .await
            .map_err(|_| "mode")?;
        actual = cli
            .symlink_metadata(tmp.to_owned())
            .await
            .map_err(|_| "mode")?;
        if actual.permissions.map(|p| p & 0o777) != Some(wanted) {
            return Err("mode".into());
        }
    }

    Ok(())
}
pub(crate) async fn replace(
    cli: &SftpSession,
    path: &str,
    text: String,
    expected: String,
    encoding: Encoding,
    meta: FileAttributes,
    limit: usize,
    before_commit: impl FnOnce() -> Result,
) -> Result<Document> {
    let encoded = encoding.encode(&text, true, limit)?;
    let dir = path.rsplit_once('/').ok_or("path")?.0;
    let tmp = format!("{dir}/.tideterm-{}.part", uuid::Uuid::new_v4());
    let mut attrs = FileAttributes::empty();
    attrs.permissions = Some(0o600);
    let mut file = cli
        .open_with_flags_and_attributes(
            tmp.clone(),
            OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::EXCLUDE,
            attrs,
        )
        .await
        .map_err(|_| "write")?;
    let outcome = async {
        file.write_all(&encoded).await.map_err(|_| "write")?;
        file.shutdown().await.map_err(|_| "write")?;
        let (copy, actual) = read(cli, &tmp, limit).await?;
        if copy.text != text || copy.encoding != encoding {
            return Err("write".into());
        }
        permissions(cli, &tmp, &meta, actual).await?;
        // Re-read as late as possible. SFTP v3 has no compare-and-swap rename.
        if read(cli, path, limit).await?.0.stamp != expected {
            return Err("changed".into());
        }
        before_commit()?;
        if !cli
            .posix_rename(tmp.clone(), path)
            .await
            .map_err(|_| "rename")?
        {
            return Err("unsupported".into());
        }
        Ok::<_, String>(())
    }
    .await;
    if let Err(reason) = outcome {
        if cli.remove_file(tmp.clone()).await.is_err() {
            return Err(format!("{reason}|{tmp}"));
        }
        return Err(reason);
    }
    let checked = read(cli, path, limit).await.map_err(|_| "verify")?.0;
    if checked.text != text || checked.encoding != encoding {
        return Err("verify".into());
    }
    Ok(checked)
}

#[tauri::command]
pub async fn remote_text(
    s: State<'_, Sessions>,
    db: State<'_, crate::storage::Storage>,
    id: Id,
    path: String,
    stamp: Option<String>,
    text: Option<String>,
    backup: Option<bool>,
) -> Result<Document> {
    if !path.starts_with('/') || path.ends_with('/') || path.contains('\0') {
        return Err("path".into());
    }
    let files = s.files(&id)?;
    if text.is_some() {
        files.allow_write()?;
        crate::audit::record(
            &db,
            crate::audit::Event::FileChange,
            files.profile.get().map(|p| p.id.as_str()),
        )
        .await;
    }
    let operation = async {
        let cli = files.connect().await?;
        crate::actions::parent(&cli, &path).await?;
        let (doc, meta) = read(&cli, &path, LIMIT).await?;
        let result = match (text, stamp) {
            (None, None) => Ok(doc),
            (Some(new), Some(old)) if old == doc.stamp => {
                if backup == Some(true) {
                    crate::actions::publish(
                        &cli,
                        &format!("{path}.bak"),
                        &doc.encoding.encode(&doc.text, true, LIMIT)?,
                    )
                    .await?;
                }
                let history = crate::editor_versions::record(
                    &db,
                    &files,
                    &path,
                    None,
                    &doc.stamp,
                    &doc.text,
                    doc.encoding,
                )
                .await
                .is_ok();
                let mut saved =
                    replace(&cli, &path, new, old, doc.encoding, meta, LIMIT, || Ok(())).await?;
                saved.history_saved = Some(history);
                Ok(saved)
            }
            _ => Err("changed".into()),
        };
        let _ = timeout(Duration::from_secs(2), cli.close()).await;
        result
    };
    tokio::select! {
       _=files.stop.cancelled()=>Err("closed".into()),
       res=timeout(Duration::from_secs(60),operation)=>res.map_err(|_|"timeout")?,
    }
}
pub struct LocalCopy {
    _lock: std::fs::File,
    key: String,
    dir: tempfile::TempDir,
    name: String,
    remote: String,
    stamp: String,
}
impl LocalCopy {
    async fn cleanup(self, db: &crate::storage::Storage) -> Result<()> {
        let Self {
            _lock, key, dir, ..
        } = self;
        drop(_lock);
        dir.close().map_err(|_| "local")?;
        crate::drafts::remove(db, &key).await
    }
}
#[derive(Serialize)]
pub struct External {
    path: String,
    text: Option<String>,
}
#[tauri::command]
pub async fn external_text(
    db: State<'_, crate::storage::Storage>,
    s: State<'_, Sessions>,
    id: Id,
    path: String,
    stamp: String,
    action: String,
    editor: Option<crate::local_editor::Choice>,
) -> Result<External> {
    let files = s.files(&id)?;
    if action == "discard" {
        let mut edit = files.editor.lock().await;
        if edit
            .as_ref()
            .is_some_and(|v| v.remote == path && v.stamp == stamp)
        {
            if let Some(copy) = edit.take() {
                copy.cleanup(&db).await?
            }
        }
        return Ok(External {
            path: String::new(),
            text: None,
        });
    }
    let work = async {
        let cli = files.connect().await?;
        crate::actions::parent(&cli, &path).await?;
        let (doc, _) = read(&cli, &path, LIMIT).await?;
        let _ = cli.close().await;
        if doc.stamp != stamp {
            return Err("changed".into());
        }
        let mut edit = files.editor.lock().await;
        match action.as_str() {
            "open" => {
                if edit.is_some() {
                    return Err("busy".into());
                }
                let choice = editor.unwrap_or_default();
                let program = choice.resolve()?;
                let scope = crate::file_state::scope(&files, &db).await?;
                let name = crate::local_editor::copy_name(&path);
                let (lock, dir, key) =
                    crate::drafts::register(&db, &scope, &path, &stamp, &name).await?;
                let file = dir.path().join(&name);
                let copy = LocalCopy {
                    _lock: lock,
                    key,
                    dir,
                    name,
                    remote: path,
                    stamp,
                };
                let opened = async {
                    tokio::fs::write(&file, doc.encoding.encode(&doc.text, true, LIMIT)?)
                        .await
                        .map_err(|_| "local")?;
                    if !(cfg!(debug_assertions) && std::env::var_os("TIDETERM_TEST_DIR").is_some())
                    {
                        choice.launch(&program, &file)?;
                    }
                    Ok::<_, String>(())
                }
                .await;
                if let Err(reason) = opened {
                    let _ = copy.cleanup(&db).await;
                    return Err(reason);
                }
                *edit = Some(copy);
                Ok(External {
                    path: file.to_string_lossy().into_owned(),
                    text: None,
                })
            }
            "pull" => {
                let copy = edit
                    .as_ref()
                    .filter(|d| d.remote == path && d.stamp == stamp)
                    .ok_or("changed")?;
                let file = copy.dir.path().join(&copy.name);
                let meta = tokio::fs::symlink_metadata(&file)
                    .await
                    .map_err(|_| "local")?;
                if !meta.is_file() || crate::browse::linked(&meta) || meta.len() > LIMIT as u64 {
                    return Err("local".into());
                }
                let mut bytes = Vec::new();
                tokio::fs::File::open(&file)
                    .await
                    .map_err(|_| "local")?
                    .take((LIMIT + 1) as u64)
                    .read_to_end(&mut bytes)
                    .await
                    .map_err(|_| "binary")?;
                if bytes.len() > LIMIT {
                    return Err("large".into());
                }
                let (text, _) = text_encoding::decode(&bytes)?;
                Ok(External {
                    path: file.to_string_lossy().into_owned(),
                    text: Some(text),
                })
            }
            _ => Err("invalid".into()),
        }
    };
    tokio::select! {_=files.stop.cancelled()=>Err("closed".into()),r=timeout(Duration::from_secs(30),work)=>r.map_err(|_|"timeout")?}
}
#[derive(Serialize)]
pub struct Page {
    offset: u64,
    next: u64,
    total: u64,
    text: String,
    stamp: String,
    encoding: Encoding,
    #[serde(rename = "historySaved", skip_serializing_if = "Option::is_none")]
    history_saved: Option<bool>,
}
const PAGE: u64 = 65536;
const EDIT_MAX: usize = 16 * LIMIT;
async fn file_encoding(cli: &SftpSession, path: &str) -> Result<Encoding> {
    let mut bytes = Vec::new();
    cli.open(path.to_owned())
        .await
        .map_err(|_| "read")?
        .take(3)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| "read")?;
    Ok(Encoding::detect(&bytes))
}
async fn block(cli: &SftpSession, path: &str, offset: u64) -> Result<Page> {
    let meta = cli
        .symlink_metadata(path.to_owned())
        .await
        .map_err(|_| "read")?;
    if !meta.is_regular() || meta.permissions.is_none_or(|p| p & 0o7000 != 0) || offset > meta.len()
    {
        return Err("special".into());
    }
    let mut file = cli.open(path.to_owned()).await.map_err(|_| "read")?;
    crate::resume::seek(&mut file, offset).await?;
    let mut buf = Vec::new();
    let count = (meta.len() - offset).min(PAGE);
    file.take(count)
        .read_to_end(&mut buf)
        .await
        .map_err(|_| "read")?;
    if buf.len() as u64 != count {
        return Err("changed".into());
    }
    let encoding = if offset == 0 {
        Encoding::detect(&buf)
    } else {
        file_encoding(cli, path).await?
    };
    if encoding.utf16() && offset % 2 != 0 {
        return Err("range".into());
    }
    if offset + count < meta.len() {
        encoding.truncate_partial(&mut buf, offset == 0)?;
    }
    let text = encoding.decode(&buf, offset == 0)?;
    let stamp = format!(
        "{:x}:{}:{}:{:?}:{:?}:{:?}:{:?}",
        Sha256::digest(&buf),
        meta.len(),
        offset,
        meta.mtime,
        meta.uid,
        meta.gid,
        meta.permissions
    );
    Ok(Page {
        offset,
        next: offset + buf.len() as u64,
        total: meta.len(),
        text,
        stamp,
        encoding,
        history_saved: None,
    })
}
const RANGE_MAX: u64 = 128 * 1024 * 1024;
#[derive(serde::Deserialize, Default)]
pub struct Options {
    offset: u64,
    enable: bool,
    find: Option<String>,
    stamp: Option<String>,
    text: Option<String>,
    backup: bool,
}
async fn locate(cli: &SftpSession, path: &str, offset: u64, needle: &str) -> Result<u64> {
    if needle.is_empty() || needle.len() > 512 || needle.chars().any(char::is_control) {
        return Err("invalid".into());
    }
    let meta = cli.symlink_metadata(path).await.map_err(|_| "read")?;
    if !meta.is_regular() {
        return Err("special".into());
    }
    let encoding = file_encoding(cli, path).await?;
    let needle = encoding.encode(needle, false, 1024)?;
    let mut file = cli.open(path).await.map_err(|_| "read")?;
    let offset = if encoding.utf16() {
        offset & !1
    } else {
        offset
    };
    crate::resume::seek(&mut file, offset).await?;
    let mut window = vec![0u8; PAGE as usize + 1024];
    let mut keep = 0;
    let mut at = offset;
    while at - offset < RANGE_MAX {
        let n = file
            .read(&mut window[keep..keep + PAGE as usize])
            .await
            .map_err(|_| "read")?;
        if n == 0 {
            return Err("absent".into());
        }
        let slice = &window[..keep + n];
        if let Some(i) = slice.windows(needle.len()).enumerate().find_map(|(i, v)| {
            (v == needle.as_slice()
                && (!encoding.utf16() || (at - keep as u64 + i as u64) % 2 == 0))
                .then_some(i)
        }) {
            return Ok(at - keep as u64 + i as u64);
        }
        at += n as u64;
        let end = n + keep;
        keep = (needle.len() - 1).min(end);
        window.copy_within(end - keep..end, 0);
    }
    Err(if at >= meta.len() {
        "absent"
    } else {
        "findLimit"
    }
    .into())
}

async fn full_hash(cli: &SftpSession, path: &str, size: u64) -> Result<String> {
    let mut f = cli.open(path).await.map_err(|_| "read")?;
    let value = crate::sync::digest(&mut f, size).await?;
    f.shutdown().await.map_err(|_| "read")?;
    Ok(value)
}

// Only the displayed block can change. Stream the untouched prefix and suffix verbatim.
async fn write_range(
    cli: &SftpSession,
    path: &str,
    page: &Page,
    text: &str,
    backup: bool,
    original: &str,
) -> Result {
    use crate::actions::{available, create};
    if page.total > RANGE_MAX {
        return Err("large".into());
    }
    let bytes = page
        .encoding
        .encode(text, page.offset == 0, PAGE as usize)?;
    let size = page.total - (page.next - page.offset) + bytes.len() as u64;
    if size > RANGE_MAX {
        return Err("large".into());
    }
    let meta = cli.symlink_metadata(path).await.map_err(|_| "read")?;
    let bak = format!("{path}.bak");
    if backup {
        available(cli, &bak).await?
    }
    let tmp = format!("{path}.tideterm-{}.part", uuid::Uuid::new_v4());
    let saved = format!("{tmp}.bak.part");
    let mut file = create(cli, &tmp).await?;
    let mut made_backup = false;
    let op = async {
        let mut old = cli.open(path).await.map_err(|_| "read")?;
        let mut copy = if backup {
            let v = create(cli, &saved).await?;
            made_backup = true;
            Some(v)
        } else {
            None
        };
        let mut buf = vec![0; 65536];
        let mut before = Sha256::new();
        let mut after = Sha256::new();
        let mut at = 0u64;
        for (end, retain) in [(page.offset, true), (page.next, false), (page.total, true)] {
            while at < end {
                let n = (end - at).min(65536) as usize;
                let data = &mut buf[..n];
                old.read_exact(data).await.map_err(|_| "changed")?;
                before.update(&*data);
                if let Some(f) = &mut copy {
                    f.write_all(data).await.map_err(|_| "write")?;
                }
                if retain {
                    file.write_all(data).await.map_err(|_| "write")?;
                    after.update(&*data);
                }
                at += n as u64;
            }
            if !retain {
                file.write_all(&bytes).await.map_err(|_| "write")?;
                after.update(&bytes)
            }
        }
        old.shutdown().await.map_err(|_| "read")?;
        file.shutdown().await.map_err(|_| "write")?;
        if format!("{:x}", before.finalize()) != original {
            return Err("changed".into());
        }
        let wanted = format!("{:x}", after.finalize());
        if full_hash(cli, &tmp, size).await? != wanted {
            return Err("write".into());
        }
        let actual = cli
            .symlink_metadata(tmp.clone())
            .await
            .map_err(|_| "mode")?;
        permissions(cli, &tmp, &meta, actual).await?;
        if let Some(mut f) = copy {
            f.shutdown().await.map_err(|_| "write")?;
            if full_hash(cli, &saved, page.total).await? != original {
                return Err("write".into());
            }
            available(cli, &bak).await?;
            cli.rename(saved.clone(), bak).await.map_err(|_| "rename")?;
            made_backup = false;
        }
        if full_hash(cli, path, page.total).await? != original
            || block(cli, path, page.offset).await?.stamp != page.stamp
        {
            return Err("changed".into());
        }
        if !cli
            .posix_rename(tmp.clone(), path)
            .await
            .map_err(|_| "rename")?
        {
            return Err("unsupported".into());
        }
        if full_hash(cli, path, size).await.map_err(|_| "verify")? != wanted {
            return Err("verify".into());
        }
        Ok(())
    }
    .await;
    if op.is_err() {
        drop(file);
        let _ = cli.remove_file(tmp).await;
        if made_backup {
            let _ = cli.remove_file(saved).await;
        }
    }
    op
}

#[tauri::command]
pub async fn remote_block(
    s: State<'_, Sessions>,
    db: State<'_, crate::storage::Storage>,
    id: Id,
    path: String,
    options: Options,
) -> Result<Page> {
    let files = s.files(&id)?;
    if options.text.is_some() {
        files.allow_write()?;
        crate::audit::record(
            &db,
            crate::audit::Event::FileChange,
            files.profile.get().map(|p| p.id.as_str()),
        )
        .await;
    }
    let work = async {
        let cli = files.connect().await?;
        crate::actions::parent(&cli, &path).await?;
        let mut offset = options.offset;
        if let Some(query) = options.find {
            offset = locate(&cli, &path, offset, &query).await?
        } else if offset > 0 && options.text.is_none() {
            let meta = cli
                .symlink_metadata(path.clone())
                .await
                .map_err(|_| "read")?;
            if !meta.is_regular() || offset >= meta.len() {
                return Err("range".into());
            }
            let encoding = file_encoding(&cli, &path).await?;
            let mut f = cli.open(path.clone()).await.map_err(|_| "read")?;
            if encoding.utf16() {
                offset &= !1;
                if offset >= 4 && offset + 1 < meta.len() {
                    crate::resume::seek(&mut f, offset - 2).await?;
                    let mut bytes = [0; 4];
                    f.read_exact(&mut bytes).await.map_err(|_| "read")?;
                    let prev = encoding.unit([bytes[0], bytes[1]]);
                    let next = encoding.unit([bytes[2], bytes[3]]);
                    if ((0xd800..=0xdbff).contains(&prev) && (0xdc00..=0xdfff).contains(&next))
                        || (prev == 13 && next == 10)
                    {
                        offset -= 2;
                    }
                }
            } else {
                let start = offset.saturating_sub(3);
                crate::resume::seek(&mut f, start).await?;
                let mut tmp = [0; 4];
                let mut i = (offset - start) as usize;
                f.read_exact(&mut tmp[..=i]).await.map_err(|_| "read")?;
                while i > 0 && tmp[i] & 0xc0 == 0x80 {
                    i -= 1
                }
                if i > 0 && tmp[i] == b'\n' && tmp[i - 1] == b'\r' {
                    i -= 1
                }
                offset = start + i as u64;
            }
        }
        let mut page = block(&cli, &path, offset).await?;
        let allow = page.total <= EDIT_MAX as u64 || options.enable && page.total <= RANGE_MAX;
        if allow {
            let hash = full_hash(&cli, &path, page.total).await?;
            let stamp = format!("{}:{hash}", page.stamp);
            if let Some(text) = options.text {
                if options.stamp.as_ref() != Some(&stamp) {
                    return Err("changed".into());
                }
                let history = crate::editor_versions::record(
                    &db,
                    &files,
                    &path,
                    Some(page.offset),
                    &stamp,
                    &page.text,
                    page.encoding,
                )
                .await
                .is_ok();
                write_range(&cli, &path, &page, &text, options.backup, &hash).await?;
                page = block(&cli, &path, offset).await?;
                let new_hash = full_hash(&cli, &path, page.total).await?;
                page.stamp = format!("{}:{new_hash}", page.stamp);
                page.history_saved = Some(history);
            } else {
                page.stamp = stamp
            }
        } else if options.text.is_some() {
            return Err("large".into());
        }
        let _ = cli.close().await;
        Ok(page)
    };
    tokio::select! {_=files.stop.cancelled()=>Err("closed".into()),r=timeout(Duration::from_secs(600),work)=>r.map_err(|_|"timeout")?}
}
