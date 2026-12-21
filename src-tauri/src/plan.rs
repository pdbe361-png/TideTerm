use crate::{
    browse::{linked, path_text},
    session::{Id, Result, Sessions},
    sftp::Job,
};
use russh_sftp::{client::SftpSession, protocol::FileAttributes};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::State;
use tokio::{fs, time::timeout};

pub const LIMIT: usize = 12_000;

#[tauri::command]
pub async fn choose_uploads() -> Result<Vec<String>> {
    rfd::AsyncFileDialog::new()
        .pick_files()
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|file| path_text(file.path()))
        .collect()
}

// A server supplied component must stay a single ordinary filename on Windows.
pub(crate) fn safe_name(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with(['.', ' '])
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix)
            .is_some_and(|s| s.chars().count() == 1 && "0123456789¹²³".contains(s))
    })
}

pub fn valid_remote(path: &str) -> bool {
    path.starts_with('/')
        && !path.contains('\0')
        && !path.split('/').any(|s| matches!(s, "." | ".."))
}

fn pair(source: String, dest: &str, upload: bool) -> Result<(PathBuf, String)> {
    let (local, remote) = if upload {
        let path = PathBuf::from(source);
        let name = path.file_name().and_then(|v| v.to_str()).ok_or("path")?;
        if !safe_name(name) {
            return Err("unsafe".into());
        }
        let path_on_server = format!("{}/{}", dest.trim_end_matches('/'), name);
        (path, path_on_server)
    } else {
        let name = source.rsplit('/').next().ok_or("path")?;
        if !safe_name(name) {
            return Err("unsafe".into());
        }
        (Path::new(dest).join(name), source)
    };
    if !local.is_absolute() || !valid_remote(&remote) {
        return Err("path".into());
    }
    Ok((local, remote))
}

async fn build(
    cli: &SftpSession,
    upload: bool,
    sources: Vec<String>,
    dest: String,
) -> Result<Vec<Job>> {
    if sources.is_empty() || sources.len() > LIMIT {
        return Err("limit".into());
    }
    if upload {
        if !valid_remote(&dest)
            || !cli
                .symlink_metadata(dest.clone())
                .await
                .map_err(|_| "remote")?
                .is_dir()
        {
            return Err("path".into());
        }
    } else {
        let root = Path::new(&dest);
        if !root.is_absolute() {
            return Err("path".into());
        }
        let meta = fs::symlink_metadata(root).await.map_err(|_| "local")?;
        if !meta.is_dir() || linked(&meta) {
            return Err("unsafe".into());
        }
    }
    let mut unique = HashSet::new();
    let mut plan = Vec::new();
    let mut pending = std::collections::VecDeque::new();
    for source in sources {
        let (local, remote) = pair(source, &dest, upload)?;
        pending.push_back((local, remote, 0u8, None::<FileAttributes>));
    }
    while let Some((local, remote, depth, cached)) = pending.pop_front() {
        let key = if upload {
            remote.clone()
        } else {
            path_text(&local)?.to_uppercase()
        };
        if !unique.insert(key) {
            return Err("duplicate".into());
        }
        let (dir, size) = if upload {
            let info = fs::symlink_metadata(&local).await.map_err(|_| "local")?;
            if linked(&info) || !(info.is_file() || info.is_dir()) {
                return Err("special".into());
            }
            (info.is_dir(), info.len())
        } else {
            let info = match cached {
                Some(meta) if meta.is_regular() && meta.size.is_some() => meta,
                _ => cli
                    .symlink_metadata(remote.clone())
                    .await
                    .map_err(|_| "remote")?,
            };
            if !(info.is_dir() || info.is_regular()) {
                return Err("special".into());
            }
            (info.is_dir(), info.len())
        };
        if dir {
            if depth >= 32 {
                return Err("limit".into());
            }
            let mut children = Vec::new();
            let mut push = |name: String, meta: Option<FileAttributes>| -> Result {
                if pending.len() + plan.len() + children.len() + 1 >= LIMIT {
                    return Err("limit".into());
                }
                if !safe_name(&name) {
                    return Err("unsafe".into());
                }
                children.push((name, meta));
                Ok(())
            };
            if upload {
                let mut reader = fs::read_dir(&local).await.map_err(|_| "local")?;
                while let Some(entry) = reader.next_entry().await.map_err(|_| "local")? {
                    push(entry.file_name().into_string().map_err(|_| "unsafe")?, None)?;
                }
            } else {
                for entry in cli.read_dir(remote.clone()).await.map_err(|_| "remote")? {
                    let name = entry.file_name();
                    if name != "." && name != ".." {
                        push(name, Some(entry.metadata()))?
                    }
                }
            }
            children.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            for (child, meta) in children {
                pending.push_back((
                    local.join(&child),
                    format!("{remote}/{child}"),
                    depth + 1,
                    meta,
                ));
            }
        }
        plan.push(Job {
            batch: None,
            depth: Some(depth),
            dir,
            upload,
            local,
            remote,
            size: Some(if dir { 0 } else { size }),
            overwrite: false,
            resume: None,
            guard: None,
            relay: None,
        });
    }
    Ok(plan)
}

// Check the entire relative route again at execution time. Earlier jobs may have
// encountered a pre-existing link or a file in place of the expected directory.
pub async fn check_parents(cli: &SftpSession, job: &Job) -> Result {
    let Some(depth) = job.depth else {
        return Ok(());
    };
    if depth > 32 {
        return Err("limit".into());
    }
    let mut local = job.local.as_path();
    let mut remote = job.remote.as_str();
    let mut parents = Vec::new();
    for _ in 0..=depth {
        local = local.parent().ok_or("unsafe")?;
        let head = remote.rsplit_once('/').ok_or("unsafe")?.0;
        remote = if head.is_empty() { "/" } else { head };
        parents.push((local, remote));
    }
    for (dir, path) in parents.into_iter().rev() {
        let (local, remote) = tokio::join!(fs::symlink_metadata(dir), cli.symlink_metadata(path));
        let meta = local.map_err(|_| "local")?;
        if linked(&meta) || !meta.is_dir() {
            return Err("unsafe".into());
        }
        let meta = remote.map_err(|_| "remote")?;
        if !meta.is_dir() {
            return Err("unsafe".into());
        }
    }
    Ok(())
}
pub async fn directory(cli: &SftpSession, job: &Job) -> Result {
    if job.upload {
        let meta = fs::symlink_metadata(&job.local)
            .await
            .map_err(|_| "local")?;
        if linked(&meta) || !meta.is_dir() {
            return Err("changed".into());
        }
        match crate::sftp::remote_metadata(cli, &job.remote)
            .await
            .map_err(|_| "remote")?
        {
            Some(meta) if meta.is_dir() => return Ok(()),
            Some(_) => return Err("unsafe".into()),
            None => cli
                .create_dir(job.remote.clone())
                .await
                .map_err(|_| "remote")?,
        }
    }
    if !cli
        .symlink_metadata(job.remote.clone())
        .await
        .map_err(|_| "remote")?
        .is_dir()
    {
        return Err("unsafe".into());
    }
    if !job.upload {
        match fs::symlink_metadata(&job.local).await {
            Ok(meta) if meta.is_dir() && !linked(&meta) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&job.local).await.map_err(|_| "local")?
            }
            _ => return Err("unsafe".into()),
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn transfer_plan(
    s: State<'_, Sessions>,
    id: Id,
    upload: bool,
    sources: Vec<String>,
    destination: String,
) -> Result<Vec<Job>> {
    let files = s.files(&id)?;
    if upload {
        files.allow_write()?;
    }
    let operation = async {
        let cli = files.connect().await?;
        let result = build(&cli, upload, sources, destination).await;
        let _ = timeout(Duration::from_secs(2), cli.close()).await;
        result
    };
    tokio::select! {
        _=files.stop.cancelled()=>Err("closed".into()),
        res=timeout(Duration::from_secs(90),operation)=>res.map_err(|_|"timeout")?,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_batch_names() {
        for s in [
            "..", ".", "../x", "a:b", "C:\\bad", "a/b", "a\\b", "NUL.txt", "lpt1", "CoM4.log",
            "name.", "bad ", "a\nb",
        ] {
            assert!(!safe_name(s), "{s}")
        }
        for s in ["中文 资料.txt", ".config", "COMPILE", "db.sql"] {
            assert!(safe_name(s))
        }
        assert!(!valid_remote("/tmp/../outside"));
        assert!(valid_remote("/home/user/.config"));
    }
}
