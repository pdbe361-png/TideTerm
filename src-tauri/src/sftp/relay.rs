use super::*;
use crate::{
    actions::{available, create, info, parent, valid},
    file_state::scope,
    storage::Storage,
};

#[derive(Serialize)]
pub struct Item {
    job: Job,
    conflict: bool,
}

#[tauri::command]
pub async fn relay_plan(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    mut job: Job,
) -> Result<Vec<Item>> {
    let route = job.relay.as_mut().ok_or("unsafe")?;
    if id.tab_id == route.to.tab_id || !valid(&route.dest) || !valid(&job.remote) {
        return Err("unsafe".into());
    }
    let a = s.files(&id)?;
    let b = s.files(&route.to)?;
    route.from_scope = scope(&a, &db).await?;
    route.to_scope = scope(&b, &db).await?;
    let route = job.relay.as_ref().ok_or("unsafe")?;
    let scan = async {
        let (src, dst) = tokio::try_join!(a.connect(), b.connect())?;
        parent(&dst, &route.dest).await?;
        if info(&src, &job.remote).await? != route.expected {
            return Err("changed".into());
        }
        let mut pending =
            std::collections::VecDeque::from([(job.remote.clone(), route.dest.clone(), 0u8)]);
        let mut items = Vec::new();
        while let Some((path, dest, depth)) = pending.pop_front() {
            if !valid(&dest) {
                return Err("path".into());
            }
            let expected = info(&src, &path).await?;
            let mut conflict = false;
            if let Ok(m) = dst.symlink_metadata(dest.clone()).await {
                if expected.dir != m.is_dir() || !(m.is_regular() || m.is_dir()) {
                    return Err("special".into());
                }
                conflict = !expected.dir;
            }
            if expected.dir {
                if depth >= 32 {
                    return Err("limit".into());
                }
                for entry in src.read_dir(path.clone()).await.map_err(|_| "remote")? {
                    let n = entry.file_name();
                    if n == "." || n == ".." || n.contains(".tideterm-") && n.ends_with(".part") {
                        continue;
                    }
                    if !crate::plan::safe_name(&n) {
                        return Err("unsafe".into());
                    }
                    if items.len() + pending.len() + 1 >= 1500 {
                        return Err("limit".into());
                    }
                    pending.push_back((format!("{path}/{n}"), format!("{dest}/{n}"), depth + 1));
                }
            }
            let mut child = job.clone();
            child.dir = expected.dir;
            child.size = Some(if expected.dir { 0 } else { expected.size });
            child.remote = path;
            child.relay = Some(Relay {
                expected,
                dest,
                ..child.relay.take().ok_or("unsafe")?
            });
            items.push(Item {
                job: child,
                conflict,
            });
        }
        Ok(items)
    };
    tokio::select! { _=a.stop.cancelled()=>Err("closed".into()), _=b.stop.cancelled()=>Err("closed".into()), r=timeout(Duration::from_secs(180),scan)=>r.map_err(|_|"timeout")? }
}

pub(super) async fn send(
    s: &Sessions,
    id: &Id,
    cli: &SftpSession,
    job: &Job,
    progress: &Channel<Progress>,
    active: (&CancellationToken, &Flow),
    issue: &mut Issue,
) -> Result {
    let (cancel, flow) = active;
    let route = job.relay.as_ref().ok_or("stale")?;
    let dest = &route.dest;
    let source = &job.remote;
    if id.tab_id == route.to.tab_id
        || route.to.connection_id == id.connection_id
        || job.overwrite
        || job.upload
        || job.dir != route.expected.dir
    {
        return Err("unsafe".into());
    }
    let peer = s.files(&route.to)?;
    let target = timeout(
        Duration::from_secs(20),
        peer.connect_config(russh_sftp::client::Config {
            max_concurrent_writes: 4,
            ..Default::default()
        }),
    )
    .await
    .map_err(|_| "timeout")??;
    if info(cli, source).await? != route.expected {
        return Err("changed".into());
    }
    parent(&target, dest).await?;
    if job.dir {
        if let Ok(m) = target.symlink_metadata(dest.clone()).await {
            return if m.is_dir() {
                Ok(())
            } else {
                Err("peerExists".into())
            };
        }
        return target
            .create_dir(dest.clone())
            .await
            .map_err(|_| "remote".into());
    }
    let check = async || {
        available(&target, dest).await.map_err(|e| {
            if e == "exists" {
                "peerExists".to_string()
            } else {
                e
            }
        })
    };
    check().await?;
    let mut src = cli.open(source.clone()).await.map_err(|_| "remote")?;
    let meta = cli
        .symlink_metadata(source.clone())
        .await
        .map_err(|_| "remote")?;
    let mut point = Checkpoint::start(Stamp::remote(&meta)?, job.size, job.resume.clone())?;
    let binding = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&(&route.from_scope, source, &route.to_scope, dest))
                .map_err(|_| "unsafe")?
        )
    );
    if point.bytes > 0 && point.route.as_ref() != Some(&binding) {
        return Err("partial".into());
    }
    point.route = Some(binding);
    let temp = format!("{dest}{}", point.suffix());
    let operation = async {
        let (dst, digest) = if point.bytes > 0 {
            let digest = tokio::select! {
                _=cancel.cancelled()=>return Err("cancel".into()),
                r=point.upload(&target,&temp,&mut src)=>r?,
            };
            let mut dst = target
                .open_with_flags(temp.clone(), OpenFlags::WRITE)
                .await
                .map_err(|_| "remote")?;
            seek(&mut dst, point.bytes).await?;
            (dst, digest)
        } else {
            (create(&target, &temp).await?, Sha256::new())
        };
        issue.part = Some(temp.clone());
        // Allow pump to commit the last usable prefix if the destination session closes.
        {
            let stop = cancel.child_token();
            let transfer = pump(src, dst, &mut point, digest, progress, &stop, flow);
            tokio::pin!(transfer);
            tokio::select! {
                _=peer.stop.cancelled()=>{stop.cancel();let _=transfer.await;return Err("peerClosed".into())},
                result=&mut transfer=>result?,
            }
        }
        let verify = async {
            if info(cli, source).await? != route.expected {
                return Err("changed".into());
            }
            if !target
                .symlink_metadata(temp.clone())
                .await
                .map_err(|_| "remote")?
                .is_regular()
            {
                return Err("special".into());
            }
            let mut reader = target.open(temp.clone()).await.map_err(|_| "remote")?;
            let (a, b) = tokio::try_join!(
                crate::sync::digest(
                    cli.open(source.clone()).await.map_err(|_| "remote")?,
                    point.bytes
                ),
                crate::sync::digest(&mut reader, point.bytes)
            )?;
            reader.shutdown().await.map_err(|_| "remote")?;
            if a != point.hash {
                return Err("changed".into());
            }
            if b != point.hash {
                return Err("partial".into());
            }
            check().await
        };
        tokio::select! {_=cancel.cancelled()=>return Err("cancel".into()), r=verify=>r?}
        if peer.stop.is_cancelled() || cancel.is_cancelled() {
            return Err("cancel".into());
        }
        target
            .rename(temp.clone(), dest.clone())
            .await
            .map_err(|_| "rename".to_owned())
    };
    let result = operation.await;
    if point.bytes > 0 && result.is_err() {
        issue.resume = Some(Box::new(point))
    } else if result.is_err() && issue.part.is_some() && target.remove_file(temp).await.is_ok() {
        issue.part = None
    }
    let _ = timeout(Duration::from_secs(3), target.close()).await;
    result
}
