use crate::{
    browse::{Entry, Listing},
    resume::{seek, Checkpoint, Stamp},
    session::{Id, Result, Sessions},
    ssh::Client,
};
use russh::client::Handle;
use russh_sftp::{
    client::{error::Error as SftpError, RawSftpSession, SftpSession},
    protocol::{OpenFlags, StatusCode},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, State};
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub struct Files {
    read_only: bool,
    pub hints: crate::completion::Gate,
    pub scroll: tokio::sync::Mutex<Option<String>>,
    pub probe: tokio::sync::Notify,
    pub editor: tokio::sync::Mutex<Option<crate::remote::LocalCopy>>,
    pub profile: std::sync::OnceLock<crate::storage::Profile>,
    pub scan: crate::jobs::Running,
    pub job: crate::jobs::Running,
    pub forward: tokio::sync::Mutex<Option<crate::tunnel::Forward>>,
    handle: Mutex<Weak<Handle<Client>>>,
    active: Mutex<Option<(String, CancellationToken)>>,
    idle: tokio::sync::Notify,
    pub stop: CancellationToken,
}
impl Files {
    pub fn new(read_only: bool) -> Self {
        Self {
            read_only,
            ..Default::default()
        }
    }
    pub fn allow_write(&self) -> Result {
        if self.read_only {
            Err("readOnly".into())
        } else {
            Ok(())
        }
    }
    pub async fn stop_forward(&self) {
        let mut slot = self.forward.lock().await;
        if let Some(forward) = slot.take() {
            forward.close().await
        }
    }
    pub fn attach(&self, handle: &Arc<Handle<Client>>) {
        if let Ok(mut h) = self.handle.lock() {
            *h = Arc::downgrade(handle)
        }
    }
    pub(crate) fn transport(&self) -> Result<Arc<Handle<Client>>> {
        self.handle
            .lock()
            .map_err(|_| "busy")?
            .upgrade()
            .ok_or_else(|| "closed".into())
    }
    pub(crate) async fn connect(&self) -> Result<SftpSession> {
        self.connect_config(russh_sftp::client::Config::default())
            .await
    }
    async fn connect_config(&self, config: russh_sftp::client::Config) -> Result<SftpSession> {
        let h = self.transport()?;
        let channel = h.channel_open_session().await.map_err(|_| "sftp")?;
        channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|_| "sftp")?;
        SftpSession::new_with_config(channel.into_stream(), config)
            .await
            .map_err(|_| "sftp".into())
    }
    fn reserve(&self, attempt: String) -> Result<CancellationToken> {
        let mut slot = self.active.lock().map_err(|_| "busy")?;
        if self.stop.is_cancelled() {
            return Err("closed".into());
        }
        if slot.is_some() {
            return Err("busy".into());
        }
        let token = self.stop.child_token();
        *slot = Some((attempt, token.clone()));
        Ok(token)
    }
    pub async fn wait_idle(&self) {
        loop {
            let changed = self.idle.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if self.active.lock().map_or(true, |slot| slot.is_none()) {
                return;
            }
            changed.await;
        }
    }
}
fn display_owners(longname: &str) -> (Option<String>, Option<String>) {
    let mut fields = longname.split_whitespace();
    let Some(mode) = fields.next() else {
        return (None, None);
    };
    // SFTP v3 longname is server-defined; recognise the conventional POSIX form.
    if mode.len() < 10
        || mode.len() > 11
        || !mode.as_bytes()[..10]
            .iter()
            .all(|b| b"-dlcbpsrwxstST".contains(b))
        || fields.next().and_then(|v| v.parse::<u64>().ok()).is_none()
    {
        return (None, None);
    }
    let name = |value: Option<&str>| {
        value
            .filter(|v| !v.is_empty() && v.len() <= 128 && !v.chars().any(char::is_control))
            .map(str::to_owned)
    };
    (name(fields.next()), name(fields.next()))
}

#[cfg(test)]
#[test]
fn listing_only_uses_names_from_recognized_server_longnames() {
    assert_eq!(
        display_owners("-rw-r--r-- 1 root app 250 Dec  4 21:00 config.yaml"),
        (Some("root".into()), Some("app".into()))
    );
    assert_eq!(
        display_owners("lrwxrwxrwx 1 1000 1001 20 Dec  4 21:00 link -> file"),
        (Some("1000".into()), Some("1001".into()))
    );
    assert_eq!(display_owners("server-specific description"), (None, None));
}

#[tauri::command]
pub async fn ls_remote(s: State<'_, Sessions>, id: Id, path: String) -> Result<Listing> {
    let files = s.files(&id)?;
    tokio::select! {
        _=files.stop.cancelled()=>Err("closed".into()),
        result=timeout(Duration::from_secs(25),async {
            // The high-level directory iterator drops the server's owner/group names.
            let handle = files.transport()?;
            let channel = handle.channel_open_session().await.map_err(|_|"sftp")?;
            channel.request_subsystem(true,"sftp").await.map_err(|_|"sftp")?;
            let cli = RawSftpSession::new(channel.into_stream());
            cli.init().await.map_err(|_|"sftp")?;
            let path = cli.realpath(path).await.map_err(|_|"path")?.files.into_iter().next().ok_or("path")?.filename;
            let dir = cli.opendir(path.clone()).await.map_err(|_|"path")?.handle;
            let mut items = Vec::new();
            loop {
                let entries = match cli.readdir(dir.clone()).await {
                    Ok(entries) => entries,
                    Err(SftpError::Status(status)) if status.status_code == StatusCode::Eof => break,
                    Err(_) => { let _ = cli.close(dir).await; return Err("path".into()); }
                };
                for entry in entries.files {
                    let name = entry.filename;
                    if name == "." || name == ".." || name.contains('/') { continue; }
                    let meta = entry.attrs;
                    let symlink = meta.is_symlink();
                    let (owner, group) = display_owners(&entry.longname);
                    items.push(Entry { name, dir: meta.is_dir(), size: meta.len(), special: !(meta.is_dir() || meta.is_regular()),
                        size_known: meta.size.is_some(), modified: meta.mtime.map(u64::from), permissions: meta.permissions,
                        uid: meta.uid, gid: meta.gid, owner: meta.user.or(owner), group: meta.group.or(group), symlink, readonly: None });
                }
            }
            cli.close(dir).await.map_err(|_|"path")?;
            items.sort_by(|a,b|b.dir.cmp(&a.dir).then(a.name.cmp(&b.name)));
            let _=cli.close_session();
            let parent=(path!="/").then(||format!("{}/..",path.trim_end_matches('/')));
            Ok(Listing{path,parent,items})
        })=>result.map_err(|_|"timeout")?,
    }
}
#[tauri::command]
pub async fn choose_file(download: Option<String>) -> Option<String> {
    let pick = rfd::AsyncFileDialog::new();
    match download {
        Some(name) => {
            pick.set_file_name(name.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_"))
                .save_file()
                .await
        }
        None => pick.pick_file().await,
    }
    .map(|v| v.path().to_string_lossy().into_owned())
}
#[derive(Clone, Deserialize, Serialize)]
pub struct Job {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch: Option<crate::recovery::Batch>,
    pub local: PathBuf,
    pub remote: String,
    pub upload: bool,
    pub overwrite: bool,
    pub size: Option<u64>,
    #[serde(default)]
    pub dir: bool,
    pub depth: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume: Option<Checkpoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guard: Option<crate::sync::Guard>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay: Option<Relay>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Relay {
    pub to: Id,
    #[serde(default)]
    pub from_scope: String,
    #[serde(default)]
    pub to_scope: String,
    pub dest: String,
    label: String,
    expected: crate::actions::Info,
}
#[derive(Clone, Serialize)]
pub struct Progress {
    done: u64,
    total: u64,
}
#[derive(Default, Serialize)]
pub struct Issue {
    code: String,
    part: Option<String>,
    resume: Option<Box<Checkpoint>>,
}
impl From<String> for Issue {
    fn from(code: String) -> Self {
        Self {
            code,
            ..Default::default()
        }
    }
}
struct Flow {
    rate: u32,
    ticket: Option<crate::recovery::Ticket>,
}
#[derive(Deserialize, Default)]
pub struct Options {
    #[serde(default)]
    rate: u32,
    #[serde(default)]
    key: String,
    recovery: Option<String>,
    peers: Option<Vec<Id>>,
}
static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
struct Reservation<'a>(&'a Files);
impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0.active.lock() {
            slot.take();
        }
        self.0.idle.notify_waiters();
    }
}
fn io_timeout() -> Duration {
    if cfg!(debug_assertions)
        && std::env::var_os("TIDETERM_TEST_DIR").is_some()
        && std::env::var_os("TIDE_TEST_STALL").is_some()
    {
        Duration::from_millis(850)
    } else {
        Duration::from_secs(60)
    }
}
async fn pump(
    mut src: impl AsyncRead + Unpin,
    mut dst: impl AsyncWrite + Unpin,
    point: &mut Checkpoint,
    mut digest: Sha256,
    notify: &Channel<Progress>,
    cancel: &CancellationToken,
    flow: &Flow,
) -> Result {
    let rate = u64::from(flow.rate) * 1024;
    let mut buf = vec![
        0;
        if rate == 0 {
            65536
        } else {
            (rate / 8).clamp(128, 65536) as usize
        }
    ];
    let start = Instant::now();
    let offset = point.bytes;
    let deadline = io_timeout();
    let mut last_saved = Instant::now();
    let mut first = true;
    let mut done = point.bytes;
    let total = point.source.size;
    let _ = notify.send(Progress { done, total });
    let mut last = Instant::now();
    let io = async {
        loop {
            let n = timeout(deadline, src.read(&mut buf))
                .await
                .map_err(|_| std::io::ErrorKind::TimedOut)??;
            if n == 0 {
                break;
            }
            if rate > 0 {
                let due = Duration::from_secs_f64((done - offset + n as u64) as f64 / rate as f64);
                tokio::time::sleep(due.saturating_sub(start.elapsed())).await;
            }
            timeout(deadline, dst.write_all(&buf[..n]))
                .await
                .map_err(|_| std::io::ErrorKind::TimedOut)??;
            digest.update(&buf[..n]);
            done += n as u64;
            if let Some(ticket) = &flow.ticket {
                if done < total
                    && ((first && done >= 128 * 1024)
                        || last_saved.elapsed() >= Duration::from_secs(2))
                {
                    let mut current = point.clone();
                    current.record(done, digest.clone());
                    let _ = ticket.save(&current).await;
                    first = false;
                    last_saved = Instant::now();
                }
            }
            if last.elapsed() >= Duration::from_millis(80) {
                let _ = notify.send(Progress { done, total });
                last = Instant::now();
            }
        }
        timeout(deadline, dst.flush())
            .await
            .map_err(|_| std::io::ErrorKind::TimedOut)??;
        timeout(deadline, dst.shutdown())
            .await
            .map_err(|_| std::io::ErrorKind::TimedOut)?
    };
    let result: Result = tokio::select! {
        biased;
        _=cancel.cancelled()=>Err("cancel".into()),
        v=io=>v.map_err(|e|if e.kind()==std::io::ErrorKind::TimedOut{"stalled".into()}else{"transfer".into()}),
    };
    // Finish any write already in flight before a new connection checks the prefix.
    if result.is_err() {
        let _ = timeout(Duration::from_secs(10), dst.shutdown()).await;
    }
    point.record(done, digest);
    result?;
    if done != total {
        return Err("length".into());
    }
    let _ = notify.send(Progress { done, total });
    Ok(())
}
pub mod relay;
async fn copy(
    cli: &SftpSession,
    job: Job,
    progress: Channel<Progress>,
    stop: CancellationToken,
    issue: &mut Issue,
    flow: &Flow,
) -> Result {
    if !job.local.is_absolute()
        || !crate::plan::valid_remote(&job.remote)
        || job.remote.ends_with('/')
    {
        return Err("path".into());
    }
    crate::plan::check_parents(cli, &job).await?;
    if stop.is_cancelled() {
        return Err("cancel".into());
    }
    if job.dir {
        return crate::plan::directory(cli, &job).await;
    }
    let local = job.local;
    let remote = job.remote;
    if job.upload {
        let meta = fs::symlink_metadata(&local).await.map_err(|_| "local")?;
        if crate::browse::linked(&meta) || !meta.is_file() {
            return Err("special".into());
        }
        let mut src = fs::File::open(&local).await.map_err(|_| "local")?;
        let info = src.metadata().await.map_err(|_| "local")?;
        let mut point = Checkpoint::start(Stamp::local(&info)?, job.size, job.resume)?;
        if job
            .batch
            .as_ref()
            .and_then(|v| v.stamp.as_ref())
            .is_some_and(|m| *m != point.source)
        {
            return Err("changed".into());
        }
        let exists = cli.try_exists(remote.clone()).await.map_err(|_| "sftp")?;
        if exists
            && !cli
                .symlink_metadata(remote.clone())
                .await
                .map_err(|_| "remote")?
                .is_regular()
        {
            return Err("special".into());
        }
        if job
            .guard
            .as_ref()
            .is_some_and(|g| g.target.is_some() != exists)
        {
            return Err("syncChanged".into());
        }
        if exists && !job.overwrite {
            return Err("exists".into());
        }
        let temp = format!("{remote}{}", point.suffix());
        let status = async {
            let (dst, digest) = if point.bytes > 0 {
                let digest = tokio::select! {
                    _=stop.cancelled()=>return Err("cancel".into()),
                    d=point.upload(cli,&temp,&mut src)=>d?,
                };
                let mut dst = cli
                    .open_with_flags(temp.clone(), OpenFlags::WRITE)
                    .await
                    .map_err(|_| "remote")?;
                seek(&mut dst, point.bytes).await?;
                (dst, digest)
            } else {
                let dst = cli
                    .open_with_flags(
                        temp.clone(),
                        OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::EXCLUDE,
                    )
                    .await
                    .map_err(|_| "remote")?;
                issue.part = Some(temp.clone());
                (dst, Sha256::new())
            };
            pump(src, dst, &mut point, digest, &progress, &stop, flow).await?;
            let current = fs::symlink_metadata(&local).await.map_err(|_| "local")?;
            if Stamp::local(&current)? != point.source {
                return Err("changed".into());
            }
            let uploaded = cli
                .symlink_metadata(temp.clone())
                .await
                .map_err(|_| "remote")?;
            if !uploaded.is_regular() || uploaded.len() != point.source.size {
                return Err("length".into());
            }
            if stop.is_cancelled() {
                return Err("cancel".into());
            }
            crate::sync::verify(cli, &local, &remote, true, &job.guard, exists, &point.hash)
                .await?;
            if stop.is_cancelled() {
                return Err("cancel".into());
            }
            if exists {
                if cli
                    .posix_rename(temp.clone(), remote.clone())
                    .await
                    .map_err(|_| "rename")?
                {
                    return Ok(());
                }
                // SFTP v3 servers without atomic replace keep both the old file and temporary upload.
                return Err("noReplace".into());
            }
            cli.rename(temp.clone(), remote)
                .await
                .map_err(|_| "rename".to_string())
        }
        .await;
        if point.bytes > 0 {
            issue.part = Some(temp);
            issue.resume = Some(Box::new(point));
        }
        status
    } else {
        if let Ok(info) = fs::symlink_metadata(&local).await {
            if crate::browse::linked(&info) || !info.is_file() {
                return Err("special".into());
            }
        }
        let exists = fs::try_exists(&local).await.map_err(|_| "local")?;
        if job
            .guard
            .as_ref()
            .is_some_and(|g| g.target.is_some() != exists)
        {
            return Err("syncChanged".into());
        }
        if !job.overwrite && exists {
            return Err("exists".into());
        }
        let source = cli
            .symlink_metadata(remote.clone())
            .await
            .map_err(|_| "remote")?;
        let mut point = Checkpoint::start(Stamp::remote(&source)?, job.size, job.resume)?;
        if job
            .batch
            .as_ref()
            .and_then(|v| v.stamp.as_ref())
            .is_some_and(|m| *m != point.source)
        {
            return Err("changed".into());
        }
        let mut src = cli.open(remote.clone()).await.map_err(|_| "remote")?;
        let temp = local.with_file_name(format!(
            "{}{}",
            local.file_name().ok_or("path")?.to_string_lossy(),
            point.suffix()
        ));
        let status = async {
            let (dst, digest) = if point.bytes > 0 {
                let digest = tokio::select! {
                    _=stop.cancelled()=>return Err("cancel".into()),
                    d=point.download(&temp,&mut src)=>d?,
                };
                let mut dst = fs::OpenOptions::new()
                    .write(true)
                    .open(&temp)
                    .await
                    .map_err(|_| "local")?;
                seek(&mut dst, point.bytes).await?;
                (dst, digest)
            } else {
                let dst = fs::File::create_new(&temp).await.map_err(|_| "local")?;
                issue.part = Some(temp.to_string_lossy().into_owned());
                (dst, Sha256::new())
            };
            pump(src, dst, &mut point, digest, &progress, &stop, flow).await?;
            let current = cli
                .symlink_metadata(remote.clone())
                .await
                .map_err(|_| "remote")?;
            if Stamp::remote(&current)? != point.source {
                return Err("changed".into());
            }
            let written = fs::symlink_metadata(&temp).await.map_err(|_| "local")?;
            if Stamp::local(&written)?.size != point.source.size {
                return Err("length".into());
            }
            if stop.is_cancelled() {
                return Err("cancel".into());
            }
            crate::sync::verify(cli, &local, &remote, false, &job.guard, exists, &point.hash)
                .await?;
            if stop.is_cancelled() {
                return Err("cancel".into());
            }
            if job.overwrite {
                fs::rename(&temp, &local).await.map_err(|_| "rename")?
            } else {
                fs::hard_link(&temp, &local).await.map_err(|_| "rename")?;
                fs::remove_file(&temp).await.map_err(|_| "rename")?;
            }
            Ok::<_, String>(())
        }
        .await;
        if point.bytes > 0 {
            issue.part = Some(temp.to_string_lossy().into_owned());
            issue.resume = Some(Box::new(point));
        }
        status
    }
}
#[tauri::command]
pub async fn transfer(
    s: State<'_, Sessions>,
    id: Id,
    attempt: String,
    db: State<'_, crate::storage::Storage>,
    options: Option<Options>,
    mut job: Job,
    progress: Channel<Progress>,
) -> std::result::Result<(), Issue> {
    let options = options.unwrap_or_default();
    let mut issue = Issue::default();
    let files = s.files(&id)?;
    if job.upload {
        files.allow_write()?;
    }
    if let Some(route) = job.relay.as_mut() {
        if s.files(&route.to).is_err() {
            for candidate in options.peers.unwrap_or_default() {
                if candidate.tab_id == id.tab_id {
                    continue;
                }
                if let Ok(peer) = s.files(&candidate) {
                    if crate::recovery::saved_scope(&peer, &db)
                        .await
                        .is_ok_and(|scope| scope == route.to_scope)
                    {
                        route.to = candidate;
                        break;
                    }
                }
            }
            s.files(&route.to).map_err(|_| "peerClosed".to_owned())?;
        }
        s.files(&route.to)?.allow_write()?;
    }
    let saved_peer = crate::recovery::check_peer(&s, &db, &job).await.is_ok();
    let ticket = if !saved_peer && options.recovery.is_none() {
        None
    } else {
        crate::recovery::Ticket::begin(&files, &db, &mut job, options.key, options.recovery).await?
    };
    if ticket.is_some() {
        crate::recovery::check_peer(&s, &db, &job).await?
    }
    if job.upload {
        files.allow_write()?;
    }
    if let Some(route) = &job.relay {
        s.files(&route.to)?.allow_write()?;
    }
    let flow = Flow {
        rate: options.rate.min(1048576),
        ticket,
    };
    let cancel = files.reserve(attempt)?;
    let _reservation = Reservation(&files);
    if job.upload || job.relay.is_some() {
        crate::audit::record(
            &db,
            crate::audit::Event::TransferWrite,
            files.profile.get().map(|p| p.id.as_str()),
        )
        .await;
    }
    let result = async {
        let _permit = tokio::select! {
            _=cancel.cancelled()=>return Err("cancel".into()),
            slot=SLOTS.acquire()=>slot.map_err(|_|"closed")?,
        };
        let cli = tokio::select! {
            _=cancel.cancelled()=>return Err("cancel".into()),
            c=timeout(Duration::from_secs(20),files.connect())=>c.map_err(|_|"timeout")??,
        };
        let result = if job.relay.is_some() {
            let route = job.relay.as_ref().ok_or("stale")?;
            let peer = s.files(&route.to)?;
            if crate::file_state::scope(&files, &db).await? != route.from_scope
                || crate::file_state::scope(&peer, &db).await? != route.to_scope
            {
                return Err("stale".into());
            }
            relay::send(&s, &id, &cli, &job, &progress, (&cancel, &flow), &mut issue).await
        } else {
            copy(&cli, job, progress, cancel, &mut issue, &flow).await
        };
        let _ = timeout(Duration::from_secs(2), cli.close()).await;
        result
    }
    .await;
    if let Some(ticket) = &flow.ticket {
        if result.is_ok()
            || matches!(
                result.as_ref().err().map(String::as_str),
                Some("partial" | "changed" | "unsafe" | "special" | "length" | "syncChanged")
            )
        {
            ticket.forget().await;
        } else if let Some(point) = &issue.resume {
            let _ = ticket.save(point).await;
        }
    }
    use crate::diagnostics::{record, Record};
    record(if result.is_ok() {
        Record::TransferComplete
    } else {
        Record::TransferStopped
    });

    result.map_err(|code| {
        issue.code = code;
        issue
    })
}
#[tauri::command]
pub fn cancel_transfer(s: State<'_, Sessions>, id: Id, attempt: String) -> Result {
    if let Some((key, token)) = s.files(&id)?.active.lock().map_err(|_| "busy")?.as_ref() {
        if key == &attempt {
            token.cancel()
        }
    }
    Ok(())
}
