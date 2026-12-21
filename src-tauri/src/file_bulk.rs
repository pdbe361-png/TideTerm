//! SFTP bulk mutations use an explicit, connection-bound preflight. The
//! ordinary rename request refuses an existing destination. Recursive owner
//! changes visit real children first and never intentionally follow links.
use crate::{
    actions::{self, ModeSnapshot},
    session::{Id, Result, Sessions},
    sftp::{remote_metadata, Files},
    storage::Storage,
};
use russh_sftp::{client::SftpSession, protocol::FileAttributes};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, time::Duration};
use tauri::State;
use tokio::time::timeout;

const ROOTS: usize = 100;
const LIMIT: usize = 10_000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
enum Operation {
    Rename {
        destinations: Vec<String>,
    },
    Owner {
        uid: Option<u32>,
        gid: Option<u32>,
        recursive: bool,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    paths: Vec<String>,
    operation: Operation,
}
fn parent_path(path: &str) -> &str {
    path.rsplit_once('/')
        .map(|(parent, _)| parent)
        .unwrap_or("")
}
fn request_valid(request: &Request) -> bool {
    let paths = &request.paths;
    if paths.is_empty()
        || paths.len() > ROOTS
        || paths
            .iter()
            .any(|p| !actions::valid(p) || parent_path(p) != parent_path(&paths[0]))
        || paths.iter().collect::<HashSet<_>>().len() != paths.len()
    {
        return false;
    }
    match &request.operation {
        Operation::Rename { destinations } => {
            destinations.len() == paths.len()
                && destinations.iter().collect::<HashSet<_>>().len() == destinations.len()
                && destinations.iter().zip(paths).all(|(to, from)| {
                    actions::valid(to)
                        && parent_path(to) == parent_path(from)
                        && (to == from || !paths.contains(to))
                })
        }
        Operation::Owner { uid, gid, .. } => {
            (uid.is_some() || gid.is_some()) && *uid != Some(u32::MAX) && *gid != Some(u32::MAX)
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    token: String,
    files: usize,
    directories: usize,
    skipped: usize,
    samples: Vec<Sample>,
}
#[derive(Serialize)]
struct Sample {
    path: String,
    target: Option<String>,
    uid: Option<u32>,
    gid: Option<u32>,
}
struct Item {
    path: String,
    to: Option<String>,
    before: ModeSnapshot,
}

async fn require_absent(cli: &SftpSession, path: &str) -> Result {
    actions::parent(cli, path).await?;
    if remote_metadata(cli, path).await?.is_some() {
        return Err("exists".into());
    }
    Ok(())
}

async fn plan(cli: &SftpSession, id: &Id, request: &Request) -> Result<(Review, Vec<Item>)> {
    if !request_valid(request) {
        return Err("invalid".into());
    }
    let mut pending: Vec<_> = request
        .paths
        .iter()
        .enumerate()
        .rev()
        .map(|(i, path)| (i, path.clone(), 0))
        .collect();
    let mut digest = Sha256::new();
    digest.update(serde_json::to_vec(&(id, request)).map_err(|_| "invalid")?);
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    let mut review = Review {
        token: String::new(),
        files: 0,
        directories: 0,
        skipped: 0,
        samples: Vec::new(),
    };
    while let Some((root, path, depth)) = pending.pop() {
        if depth > 32 || seen.len() >= LIMIT {
            return Err("limit".into());
        }
        if !seen.insert(path.clone()) {
            return Err("changed".into());
        }
        actions::parent(cli, &path).await?;
        let meta = cli
            .symlink_metadata(path.clone())
            .await
            .map_err(|_| "changed")?;
        let before = ModeSnapshot::from(&meta);
        digest.update(serde_json::to_vec(&(&path, &before)).map_err(|_| "invalid")?);
        let ordinary = meta.is_dir() || meta.is_regular();
        let owner_eligible = meta.uid.is_some()
            && meta.gid.is_some()
            && meta.permissions.is_some_and(|m| m & 0o7000 == 0);
        if !ordinary || (matches!(request.operation, Operation::Owner { .. }) && !owner_eligible) {
            if matches!(request.operation, Operation::Rename { .. }) {
                return Err("special".into());
            }
            review.skipped += 1;
        } else {
            let to = match &request.operation {
                Operation::Rename { destinations } => {
                    let target = &destinations[root];
                    if target != &path {
                        require_absent(cli, target).await?;
                    }
                    Some(target.clone())
                }
                Operation::Owner { .. } => None,
            };
            if meta.is_dir() {
                review.directories += 1;
            } else {
                review.files += 1;
            }
            if review.samples.len() < 100 {
                review.samples.push(Sample {
                    path: path.clone(),
                    target: to.clone(),
                    uid: meta.uid,
                    gid: meta.gid,
                });
            }
            items.push(Item {
                path: path.clone(),
                to,
                before,
            });
        }
        if meta.is_dir()
            && matches!(
                request.operation,
                Operation::Owner {
                    recursive: true,
                    ..
                }
            )
        {
            if cli
                .canonicalize(path.clone())
                .await
                .map_err(|_| "changed")?
                != path
            {
                return Err("changed".into());
            }
            let mut children = Vec::new();
            for entry in cli.read_dir(path.clone()).await.map_err(|_| "read")? {
                let name = entry.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let child = format!("{path}/{name}");
                if name.contains('/') || !actions::valid(&child) {
                    return Err("path".into());
                }
                if seen.len() + pending.len() + children.len() >= LIMIT {
                    return Err("limit".into());
                }
                children.push(child);
            }
            children.sort_unstable();
            pending.extend(
                children
                    .into_iter()
                    .rev()
                    .map(|child| (root, child, depth + 1)),
            );
        }
    }
    items.reverse();
    review.token = format!("{:x}", digest.finalize());
    Ok((review, items))
}

async fn change(cli: &SftpSession, item: &Item, operation: &Operation) -> Result<bool> {
    actions::parent(cli, &item.path).await?;
    let meta = cli
        .symlink_metadata(item.path.clone())
        .await
        .map_err(|_| "changed")?;
    if ModeSnapshot::from(&meta) != item.before {
        return Err("changed".into());
    }
    match operation {
        Operation::Rename { .. } => {
            let to = item.to.as_ref().ok_or("invalid")?;
            if to == &item.path {
                return Ok(false);
            }
            require_absent(cli, to).await?;
            cli.rename(item.path.clone(), to.clone())
                .await
                .map_err(|_| "rename")?;
            if remote_metadata(cli, &item.path).await?.is_some() {
                return Err("verify".into());
            }
            let after = cli
                .symlink_metadata(to.clone())
                .await
                .map_err(|_| "verify")?;
            if after.is_dir() != meta.is_dir()
                || after.is_regular() != meta.is_regular()
                || after.size != meta.size
            {
                return Err("verify".into());
            }
        }
        Operation::Owner { uid, gid, .. } => {
            let owner = uid.or(meta.uid).ok_or("changed")?;
            let group = gid.or(meta.gid).ok_or("changed")?;
            if meta.uid == Some(owner) && meta.gid == Some(group) {
                return Ok(false);
            }
            if cli
                .canonicalize(item.path.clone())
                .await
                .map_err(|_| "changed")?
                != item.path
            {
                return Err("changed".into());
            }
            let mut attrs = FileAttributes::empty();
            attrs.uid = Some(owner);
            attrs.gid = Some(group);
            cli.set_metadata(item.path.clone(), attrs)
                .await
                .map_err(|_| "write")?;
            let updated = cli
                .symlink_metadata(item.path.clone())
                .await
                .map_err(|_| "verify")?;
            if updated.uid != Some(owner)
                || updated.gid != Some(group)
                || updated.permissions != meta.permissions
                || updated.is_dir() != meta.is_dir()
                || updated.is_regular() != meta.is_regular()
            {
                return Err("verify".into());
            }
        }
    }
    Ok(true)
}

#[derive(Default, Serialize)]
pub struct Outcome {
    changed: usize,
    unchanged: usize,
    failed: usize,
    skipped: usize,
    failures: Vec<String>,
}

async fn with_preview(files: &Files, id: &Id, request: &Request) -> Result<Review> {
    let cli = files.connect().await?;
    let result = plan(&cli, id, request).await.map(|(review, _)| review);
    let _ = cli.close().await;
    result
}
#[tauri::command]
pub async fn file_bulk_preview(s: State<'_, Sessions>, id: Id, request: Request) -> Result<Review> {
    let files = s.files(&id)?;
    files.allow_write()?;
    tokio::select! {
        _ = files.stop.cancelled() => Err("closed".into()),
        result = timeout(Duration::from_secs(90), with_preview(&files,&id,&request)) => result.map_err(|_| "timeout")?,
    }
}
#[tauri::command]
pub async fn file_bulk_apply(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    request: Request,
    token: String,
) -> Result<Outcome> {
    let files = s.files(&id)?;
    files.allow_write()?;
    crate::audit::record(
        &db,
        crate::audit::Event::FileChange,
        files.profile.get().map(|p| p.id.as_str()),
    )
    .await;
    tokio::select! {
        _ = files.stop.cancelled() => Err("closed".into()),
        result = timeout(Duration::from_secs(180), async {
            let cli = files.connect().await?;
            let result = async {
                let (review, items) = plan(&cli, &id, &request).await?;
                if review.token != token { return Err("changed".into()); }
                let mut outcome = Outcome { skipped: review.skipped, ..Default::default() };
                for item in items {
                    files.allow_write()?;
                    match change(&cli, &item, &request.operation).await {
                        Ok(true) => outcome.changed += 1,
                        Ok(false) => outcome.unchanged += 1,
                        Err(_) => { outcome.failed += 1; if outcome.failures.len() < 20 { outcome.failures.push(item.path); } }
                    }
                }
                Ok(outcome)
            }.await;
            let _ = cli.close().await;
            result
        }) => result.map_err(|_| "timeout")?,
    }
}

#[derive(Serialize)]
pub struct LinkTarget {
    path: String,
    dir: bool,
}
async fn resolve_link(cli: &SftpSession, path: &str) -> Result<LinkTarget> {
    actions::parent(cli, path).await?;
    if !cli
        .symlink_metadata(path)
        .await
        .map_err(|_| "missing")?
        .is_symlink()
    {
        return Err("changed".into());
    }
    let target = cli.canonicalize(path).await.map_err(|_| "missing")?;
    if target == path || (target != "/" && !actions::valid(&target)) {
        return Err("special".into());
    }
    if target != "/" {
        actions::parent(cli, &target).await?;
    }
    let meta = cli
        .symlink_metadata(target.clone())
        .await
        .map_err(|_| "missing")?;
    if !meta.is_dir() && !meta.is_regular() {
        return Err("special".into());
    }
    Ok(LinkTarget {
        path: target,
        dir: meta.is_dir(),
    })
}
#[tauri::command]
pub async fn file_link_target(s: State<'_, Sessions>, id: Id, path: String) -> Result<LinkTarget> {
    let files = s.files(&id)?;
    tokio::select! {
        _ = files.stop.cancelled() => Err("closed".into()),
        result = timeout(Duration::from_secs(20), async {
            let cli = files.connect().await?;
            let result = resolve_link(&cli, &path).await;
            let _ = cli.close().await;
            result
        }) => result.map_err(|_| "timeout")?,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bulk_request_rejects_collisions_and_outside_parent() {
        let paths = vec!["/one/a".into(), "/one/b".into()];
        for destinations in [
            vec!["/one/b".into(), "/one/a".into()],
            vec!["/one/c".into(), "/other/d".into()],
            vec!["/one/c".into(), "/one/c".into()],
        ] {
            assert!(!request_valid(&Request {
                paths: paths.clone(),
                operation: Operation::Rename { destinations }
            }));
        }
        assert!(request_valid(&Request {
            paths,
            operation: Operation::Rename {
                destinations: vec!["/one/c".into(), "/one/b".into()]
            }
        }));
    }
}
