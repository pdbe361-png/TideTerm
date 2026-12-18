use crate::{
    browse::linked,
    plan::{check_parents, safe_name, valid_remote},
    session::{Id, Result, Sessions},
    sftp::Job,
};
use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, VecDeque},
    path::{Path, PathBuf},
};
use tauri::{ipc::Channel, State};
const MAX_ENTRIES: usize = 25_000;
const MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const PAGE: usize = 128;

#[derive(Serialize)]
pub struct Page {
    rows: Vec<Difference>,
    total: usize,
    bytes: u64,
}

pub(crate) async fn scan<T>(
    files: &crate::sftp::Files,
    token: String,
    work: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    let stop = files.stop.child_token();
    {
        let mut slot = files.scan.lock().await;
        if slot.is_some() {
            return Err("busy".into());
        }
        *slot = Some((token, stop.clone()));
    }
    let result = tokio::select! {biased;_=stop.cancelled()=>Err("cancel".into()),r=timeout(Duration::from_secs(1800),work)=>r.map_err(|_|"timeout".to_owned()).and_then(|v|v)};
    files.scan.lock().await.take();
    result
}
#[tauri::command]
pub async fn cancel_scan(s: State<'_, Sessions>, id: Id, token: String) -> Result {
    let files = s.files(&id)?;
    let slot = files.scan.lock().await;
    if let Some((key, cancel)) = slot.as_ref() {
        if key == &token {
            cancel.cancel()
        }
    }
    Ok(())
}
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt},
    time::{timeout, Duration},
};

#[derive(Clone, Serialize, Deserialize)]
pub struct Guard {
    pub source: String,
    pub target: Option<String>,
}
#[derive(Serialize)]
pub struct Difference {
    name: String,
    kind: &'static str,
    job: Job,
}

#[derive(Clone, Copy, PartialEq)]
enum Entry {
    Directory,
    File(u64),
    Skip,
}
type Pairs = BTreeMap<String, (String, [Option<Entry>; 2])>;
fn insert(pairs: &mut Pairs, name: String, entry: Entry, idx: usize) -> Result {
    if !safe_name(&name) {
        return Err("unsafe".into());
    }
    if pairs.len() >= MAX_ENTRIES && !pairs.contains_key(&name.to_uppercase()) {
        return Err("limit".into());
    }
    let row = pairs
        .entry(name.to_uppercase())
        .or_insert_with(|| (name.clone(), [None; 2]));
    if name != row.0 || row.1[idx].is_some() {
        return Err("duplicate".into());
    }
    row.1[idx] = Some(if name.contains(".tideterm-") && name.ends_with(".part") {
        Entry::Skip
    } else {
        entry
    });
    Ok(())
}
pub(crate) async fn digest(mut reader: impl AsyncRead + Unpin, size: u64) -> Result<String> {
    let mut hash = Sha256::new();
    let mut n = 0;
    let mut buf = vec![0; if size == 0 { 1 } else { 65536 }];
    loop {
        let got = reader.read(&mut buf).await.map_err(|_| "changed")?;
        if got == 0 {
            break;
        }
        n += got as u64;
        if n > size {
            return Err("changed".into());
        }
        hash.update(&buf[..got]);
    }
    if n != size {
        return Err("changed".into());
    }
    Ok(format!("{:x}", hash.finalize()))
}
async fn hash(cli: &SftpSession, local: &Path, remote: &str, from_local: bool) -> Result<String> {
    if from_local {
        let m = fs::symlink_metadata(local).await.map_err(|_| "changed")?;
        if !m.is_file() || linked(&m) {
            return Err("special".into());
        }
        digest(fs::File::open(local).await.map_err(|_| "local")?, m.len()).await
    } else {
        let m = cli.symlink_metadata(remote).await.map_err(|_| "changed")?;
        if !m.is_regular() {
            return Err("special".into());
        }
        digest(cli.open(remote).await.map_err(|_| "remote")?, m.len()).await
    }
}
pub async fn verify(
    cli: &SftpSession,
    local: &Path,
    remote: &str,
    upload: bool,
    guard: &Option<Guard>,
    exists: bool,
    copied: &str,
) -> Result {
    if let Some(g) = guard {
        if g.source != copied || exists != g.target.is_some() {
            return Err("syncChanged".into());
        }
        if let Some(want) = &g.target {
            if *want != hash(cli, local, remote, !upload).await? {
                return Err("syncChanged".into());
            }
        }
    }
    Ok(())
}
async fn compare(
    cli: &SftpSession,
    local: PathBuf,
    remote: String,
    upload: bool,
    pages: &Channel<Page>,
) -> Result<usize> {
    if !local.is_absolute()
        || !valid_remote(&remote)
        || cli
            .canonicalize(remote.clone())
            .await
            .map_err(|_| "remote")?
            != remote
    {
        return Err("path".into());
    }
    let mut dirs = VecDeque::from([(local, remote, String::new(), 0u8, true, true)]);
    let mut out = Vec::new();
    let mut budget = MAX_BYTES;
    let mut total = 0;
    while let Some((a, b, prefix, depth, read_local, read_remote)) = dirs.pop_front() {
        if depth > 32 {
            return Err("limit".into());
        }
        let mut pairs = Pairs::new();
        if read_local {
            let meta = fs::symlink_metadata(&a).await.map_err(|_| "local")?;
            if linked(&meta) || !meta.is_dir() {
                return Err("special".into());
            }
            let mut entries = fs::read_dir(&a).await.map_err(|_| "local")?;
            while let Some(e) = entries.next_entry().await.map_err(|_| "local")? {
                let m = fs::symlink_metadata(e.path()).await.map_err(|_| "local")?;
                insert(
                    &mut pairs,
                    e.file_name().into_string().map_err(|_| "unsafe")?,
                    if linked(&m) {
                        Entry::Skip
                    } else if m.is_dir() {
                        Entry::Directory
                    } else if m.is_file() {
                        Entry::File(m.len())
                    } else {
                        Entry::Skip
                    },
                    0,
                )?;
            }
        }
        if read_remote {
            if cli.canonicalize(b.clone()).await.map_err(|_| "path")? != b
                || !cli
                    .symlink_metadata(b.clone())
                    .await
                    .map_err(|_| "remote")?
                    .is_dir()
            {
                return Err("special".into());
            }
            for e in cli.read_dir(b.clone()).await.map_err(|_| "remote")? {
                let name = e.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let m = e.metadata();
                insert(
                    &mut pairs,
                    name,
                    if m.is_dir() {
                        Entry::Directory
                    } else if m.is_regular() {
                        Entry::File(m.len())
                    } else {
                        Entry::Skip
                    },
                    1,
                )?;
            }
        }
        for (leaf, [l, r]) in pairs.into_values() {
            if total >= MAX_ENTRIES {
                return Err("limit".into());
            }
            let name = format!("{prefix}{leaf}");
            let local = a.join(&leaf);
            let remote = format!("{}/{}", b.trim_end_matches('/'), leaf);
            let (src, dst) = if upload { (l, r) } else { (r, l) };
            let dir = matches!(src.or(dst), Some(Entry::Directory));
            let mut guard = None;
            let mut size = 0;
            let kind = match (src, dst) {
                (Some(Entry::Directory), None | Some(Entry::Directory)) => {
                    dirs.push_back((
                        local.clone(),
                        remote.clone(),
                        format!("{name}/"),
                        depth + 1,
                        l.is_some(),
                        r.is_some(),
                    ));
                    if dst.is_some() {
                        "same"
                    } else {
                        "add"
                    }
                }
                (Some(Entry::File(n)), None | Some(Entry::File(_)))
                | (None, Some(Entry::File(n))) => {
                    size = n;
                    for item in [l, r] {
                        if let Some(Entry::File(bytes)) = item {
                            budget = budget.checked_sub(bytes).ok_or("syncLimit")?
                        }
                    }
                    let source = if src.is_some() {
                        hash(cli, &local, &remote, upload).await?
                    } else {
                        String::new()
                    };
                    let target = if dst.is_some() {
                        Some(hash(cli, &local, &remote, !upload).await?)
                    } else {
                        None
                    };
                    let kind = if src.is_none() {
                        "extra"
                    } else if target.is_none() {
                        "add"
                    } else if target.as_ref() == Some(&source) {
                        "same"
                    } else {
                        "update"
                    };
                    guard = Some(Guard { source, target });
                    kind
                }
                (None, Some(Entry::Directory)) => "extra",
                _ => "skip",
            };
            total += 1;
            out.push(Difference {
                name,
                kind,
                job: Job {
                    batch: None,
                    local,
                    remote,
                    upload,
                    dir,
                    depth: Some(depth),
                    size: Some(size),
                    guard,
                    relay: None,
                    resume: None,
                    overwrite: false,
                },
            });
            if out.len() == PAGE {
                pages
                    .send(Page {
                        rows: std::mem::take(&mut out),
                        total,
                        bytes: MAX_BYTES - budget,
                    })
                    .map_err(|_| "closed")?;
                tokio::task::yield_now().await;
            }
        }
    }
    if !out.is_empty() {
        pages
            .send(Page {
                rows: out,
                total,
                bytes: MAX_BYTES - budget,
            })
            .map_err(|_| "closed")?;
    }
    Ok(total)
}
#[tauri::command]
pub async fn sync_plan(
    s: State<'_, Sessions>,
    id: Id,
    local: PathBuf,
    remote: String,
    upload: bool,
    token: String,
    pages: Channel<Page>,
) -> Result<usize> {
    let files = s.files(&id)?;
    let work = async {
        let cli = files.connect().await?;
        let result = compare(&cli, local, remote, upload, &pages).await;
        let _ = cli.close().await;
        result
    };
    scan(&files, token, work).await
}
#[tauri::command]
pub async fn sync_remove(
    s: State<'_, Sessions>,
    db: State<'_, crate::storage::Storage>,
    id: Id,
    job: Job,
) -> Result {
    let files = s.files(&id)?;
    files.allow_write()?;
    crate::audit::record(
        &db,
        crate::audit::Event::FileChange,
        files.profile.get().map(|p| p.id.as_str()),
    )
    .await;
    let work = async {
        if job.dir
            || !job.upload
            || !job.local.is_absolute()
            || job.depth.is_none()
            || !job
                .guard
                .as_ref()
                .is_some_and(|g| g.source.is_empty() && g.target.is_some())
        {
            return Err("unsafe".into());
        }
        let cli = files.connect().await?;
        check_parents(&cli, &job).await?;
        crate::actions::parent(&cli, &job.remote).await?;
        verify(&cli, &job.local, &job.remote, true, &job.guard, true, "").await?;
        if !matches!(fs::symlink_metadata(&job.local).await,Err(e) if e.kind()==std::io::ErrorKind::NotFound)
        {
            return Err("syncChanged".into());
        }
        cli.remove_file(job.remote)
            .await
            .map_err(|_| "remote".to_owned())
    };
    tokio::select! {_=files.stop.cancelled()=>Err("closed".into()),res=timeout(Duration::from_secs(45),work)=>res.map_err(|_|"timeout")?}
}
#[test]
fn t106_names() {
    let mut pairs = Pairs::new();
    assert!(insert(&mut pairs, "../x".into(), Entry::Directory, 0).is_err());
    insert(&mut pairs, "A".into(), Entry::Directory, 0).unwrap();
    assert!(insert(&mut pairs, "a".into(), Entry::Skip, 1).is_err());
    insert(&mut pairs, "z.tideterm-abc.part".into(), Entry::File(10), 1).unwrap();
    assert!(pairs["Z.TIDETERM-ABC.PART"].1[1] == Some(Entry::Skip));
}
