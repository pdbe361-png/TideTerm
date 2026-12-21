use crate::{
    file_state, protection,
    resume::Checkpoint,
    session::{Id, Result, Sessions},
    sftp::{Files, Job},
    storage::{Profile, Storage},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    sync::{LazyLock, Mutex},
};
use tauri::State;

static ACTIVE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

pub struct Ticket {
    db: Storage,
    scope: String,
    key: String,
    job: Job,
}
impl Drop for Ticket {
    fn drop(&mut self) {
        if let Ok(mut keys) = ACTIVE.lock() {
            keys.remove(&self.key);
        }
    }
}
#[derive(Serialize)]
pub struct Record {
    job: Job,
    key: String,
    version: String,
    ready: bool,
}
#[derive(Serialize)]
pub struct RecoveryList {
    rows: Vec<Record>,
    invalid: u32,
}

pub(crate) async fn saved_scope(files: &Files, db: &Storage) -> Result<String> {
    let p = files.profile.get().ok_or("stale")?;
    // Read the saved profile and host pin in one database snapshot.
    let (row, pin): (String, String) = sqlx::query_as(
        "SELECT p.body,k.fingerprint FROM profiles p JOIN known_hosts k ON k.host=? AND k.port=? WHERE p.id=?",
    )
    .bind(&p.host)
    .bind(p.port)
    .bind(&p.id)
    .fetch_one(&db.db)
    .await
    .map_err(|_| "stale")?;
    let saved: Profile = serde_json::from_str(&row).map_err(|_| "storage")?;
    if saved.blocked
        || saved.host != p.host
        || saved.port != p.port
        || saved.user != p.user
        || saved.jump_id != p.jump_id
    {
        return Err("stale".into());
    }
    file_state::scope_for(p, &pin)
}
fn decode(scope: &str, key: String, bytes: &[u8]) -> Result<Record> {
    let data = protection::open(&format!("resume:{scope}:{key}"), bytes).map_err(|_| "partial")?;
    let mut job: Job = serde_json::from_slice(&data).map_err(|_| "partial")?;
    if job.overwrite || (job.resume.is_none() && job.batch.is_none()) {
        return Err("partial".into());
    }
    if let Some(point) = job.resume.as_mut() {
        if point.bytes == 0 || point.bytes > point.source.size || job.dir {
            return Err("partial".into());
        }
        point.strict = true;
    }
    Ok(Record {
        ready: job.relay.is_none(),
        job,
        key,
        version: format!("{:x}", Sha256::digest(bytes)),
    })
}

impl Ticket {
    pub async fn begin(
        files: &Files,
        db: &Storage,
        job: &mut Job,
        key: String,
        recovery: Option<String>,
    ) -> Result<Option<Self>> {
        if key.is_empty() {
            return if recovery.is_none() {
                Ok(None)
            } else {
                Err("stale".into())
            };
        }
        if uuid::Uuid::parse_str(&key).is_err() {
            return Err("unsafe".into());
        }
        let scope = match saved_scope(files, db).await {
            Ok(s) => s,
            Err(_) if recovery.is_none() => return Ok(None),
            Err(e) => return Err(e),
        };
        if !ACTIVE.lock().map_err(|_| "busy")?.insert(key.clone()) {
            return Err("busy".into());
        }
        let mut ticket = Self {
            db: db.clone(),
            scope,
            key,
            job: job.clone(),
        };
        if let Some(version) = recovery {
            let data: Vec<u8> =
                sqlx::query_scalar("SELECT body FROM transfer_resume WHERE scope=? AND task=? AND updated>=unixepoch()-604800")
                    .bind(&ticket.scope)
                    .bind(&ticket.key)
                    .fetch_one(&db.db)
                    .await
                    .map_err(|_| "stale")?;
            let mut record = decode(&ticket.scope, ticket.key.clone(), &data)?;
            if version != record.version {
                return Err("stale".into());
            }
            if let Some(route) = &mut record.job.relay {
                let next = job.relay.as_ref().ok_or("stale")?;
                if next.to_scope != route.to_scope || route.from_scope != ticket.scope {
                    return Err("stale".into());
                }
                route.to = next.to.clone();
            }
            let overwrite = job.overwrite;
            *job = record.job;
            job.overwrite = overwrite;
            ticket.job = job.clone();
        }
        ticket.job.resume = None;
        ticket.job.overwrite = false;
        Ok(Some(ticket))
    }
    pub async fn save(&self, point: &Checkpoint) -> Result {
        let mut job = self.job.clone();
        job.resume = Some(point.clone());
        let data = serde_json::to_vec(&job).map_err(|_| "storage")?;
        let body = protection::seal(&format!("resume:{}:{}", self.scope, self.key), &data)
            .map_err(|_| "storage")?;
        sqlx::query("INSERT INTO transfer_resume(scope,task,body,updated) VALUES(?,?,?,unixepoch()) ON CONFLICT(scope,task) DO UPDATE SET body=excluded.body,updated=excluded.updated")
 .bind(&self.scope).bind(&self.key).bind(body).execute(&self.db.db).await.map_err(|_|"storage")?;
        Ok(())
    }
    pub async fn forget(&self) {
        let _ = crate::transfer_completion::CompletedTransfers::forget(
            &self.db,
            &self.scope,
            &self.key,
        )
        .await;
    }
}
async fn remove(db: &Storage, scope: &str, key: &str) -> Result {
    sqlx::query("DELETE FROM transfer_resume WHERE scope=? AND task=?")
        .bind(scope)
        .bind(key)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?;
    Ok(())
}
#[tauri::command]
pub async fn interrupted_files(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    forget: Option<String>,
    peers: Option<Vec<Id>>,
) -> Result<RecoveryList> {
    let files = s.files(&id)?;
    let scope = saved_scope(&files, &db).await?;
    if let Some(key) = forget {
        if ACTIVE.lock().map_err(|_| "busy")?.contains(&key) {
            return Err("busy".into());
        }
        remove(&db, &scope, &key).await?;
    }
    sqlx::query(EXPIRE)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?;
    let mut targets = std::collections::HashMap::new();
    for peer_id in peers.unwrap_or_default() {
        if let Ok(peer) = s.files(&peer_id) {
            if let Ok(key) = saved_scope(&peer, &db).await {
                targets.insert(key, peer_id);
            }
        }
    }
    let list: Vec<(String, Vec<u8>)> = sqlx::query_as(
        "SELECT task,body FROM transfer_resume WHERE scope=? ORDER BY rowid LIMIT ?",
    )
    .bind(&scope)
    .bind(crate::plan::LIMIT as i64)
    .fetch_all(&db.db)
    .await
    .map_err(|_| "storage")?;
    let mut result = RecoveryList {
        rows: Vec::new(),
        invalid: 0,
    };
    for (key, body) in list {
        if ACTIVE.lock().map_err(|_| "busy")?.contains(&key) {
            continue;
        }
        match decode(&scope, key, &body) {
            Ok(mut r) => {
                if let Some(route) = &mut r.job.relay {
                    if let Some(peer) = targets.get(&route.to_scope) {
                        route.to = peer.clone();
                        r.ready = true;
                    }
                }
                result.rows.push(r)
            }
            Err(_) => result.invalid += 1,
        }
    }
    Ok(result)
}

#[derive(Clone, serde::Deserialize, Serialize)]
pub struct Batch {
    pub group: String,
    pub index: u32,
    pub count: u32,
    #[serde(default)]
    pub stamp: Option<crate::resume::Stamp>,
}

#[derive(serde::Deserialize)]
pub struct Pending {
    key: String,
    job: Job,
}

pub async fn check_peer(s: &Sessions, db: &Storage, job: &Job) -> Result {
    if let Some(route) = &job.relay {
        let peer = s.files(&route.to)?;
        peer.allow_write()?;
        if saved_scope(&peer, db).await? != route.to_scope {
            return Err("stale".into());
        }
    }
    Ok(())
}

const EXPIRE: &str = "DELETE FROM transfer_resume WHERE updated < unixepoch()-604800";

#[tauri::command]
pub async fn queue_files(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    items: Vec<Pending>,
) -> Result<Vec<Job>> {
    if items.len() > crate::plan::LIMIT || items.is_empty() {
        return Err("limit".into());
    }
    let files = s.files(&id)?;
    let scope = saved_scope(&files, &db).await?;
    let mut checked_peers = HashSet::new();
    for item in &items {
        if item.job.upload {
            files.allow_write()?;
        }
        if let Some(route) = &item.job.relay {
            let key = (&route.to.tab_id, &route.to.connection_id, &route.to_scope);
            if checked_peers.insert(key) {
                check_peer(&s, &db, &item.job).await?;
            }
        }
    }
    drop(checked_peers);
    // Batch the metadata requests on a single SFTP channel. The execution
    // path still checks every saved source stamp before transferring bytes.
    let remote_paths: Vec<_> = items
        .iter()
        .filter(|item| !item.job.upload && !item.job.dir && item.job.relay.is_none())
        .map(|item| item.job.remote.clone())
        .collect();
    let mut remote_stamps = std::collections::HashMap::new();
    if !remote_paths.is_empty() {
        let cli = std::sync::Arc::new(files.connect().await?);
        for chunk in remote_paths.chunks(32) {
            let mut requests = tokio::task::JoinSet::new();
            for path in chunk {
                let path = path.clone();
                let cli = cli.clone();
                requests.spawn(async move {
                    let meta = cli
                        .symlink_metadata(path.clone())
                        .await
                        .map_err(|_| "remote")?;
                    let stamp = crate::resume::Stamp::remote(&meta)?;
                    Ok::<_, String>((path, stamp))
                });
            }
            while let Some(result) = requests.join_next().await {
                let (path, stamp) = result.map_err(|_| "remote")??;
                remote_stamps.insert(path, stamp);
            }
        }
        let _ = cli.close().await;
    }
    // Local metadata and DPAPI protection are blocking operations. Prepare
    // the entire bounded batch off the async I/O runtime and commit atomically.
    let protection_scope = scope.clone();
    let (items, values) = tokio::task::spawn_blocking(move || {
        let mut items = items;
        let mut values = Vec::with_capacity(items.len());
        for item in &mut items {
            let job = &mut item.job;
            if uuid::Uuid::parse_str(&item.key).is_err() || job.resume.is_some() || job.overwrite {
                return Err("unsafe".into());
            }
            let batch = job.batch.as_mut().ok_or("unsafe")?;
            if !job.dir && job.relay.is_none() {
                use crate::resume::Stamp;
                let stamp = if job.upload {
                    Stamp::local(&std::fs::symlink_metadata(&job.local).map_err(|_| "local")?)?
                } else {
                    remote_stamps.get(&job.remote).cloned().ok_or("remote")?
                };
                if job.size.is_some_and(|sz| sz != stamp.size) {
                    return Err("changed".into());
                }
                job.size = Some(stamp.size);
                batch.stamp = Some(stamp);
            }
            let data = serde_json::to_vec(job).map_err(|_| "storage")?;
            let body = protection::seal(&format!("resume:{protection_scope}:{}", item.key), &data)
                .map_err(|_| "storage")?;
            values.push((item.key.clone(), body));
        }
        Ok::<_, String>((items, values))
    })
    .await
    .map_err(|_| "storage")??;
    let mut tx = db.db.begin().await.map_err(|_| "storage")?;
    sqlx::query(EXPIRE)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    for chunk in values.chunks(400) {
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
            "INSERT INTO transfer_resume(scope,task,body,updated) ",
        );
        query.push_values(chunk, |mut row, (key, body)| {
            row.push_bind(&scope)
                .push_bind(key)
                .push_bind(body.as_slice())
                .push("unixepoch()");
        });
        query
            .build()
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    }
    tx.commit().await.map_err(|_| "storage")?;
    Ok(items.into_iter().map(|v| v.job).collect())
}

#[tauri::command]
pub async fn forget_files(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    keys: Vec<String>,
) -> Result {
    let files = s.files(&id)?;
    let scope = saved_scope(&files, &db).await?;
    if keys.len() > crate::plan::LIMIT {
        return Err("limit".into());
    }
    // Reserve all keys until the transaction finishes, so a retry cannot
    // start between the busy check and deletion.
    let reservation = {
        let mut active = ACTIVE.lock().map_err(|_| "busy")?;
        if keys.iter().any(|key| active.contains(key)) {
            return Err("busy".into());
        }
        active.extend(keys.iter().cloned());
        CancelledRecords(&keys)
    };
    let mut tx = db.db.begin().await.map_err(|_| "storage")?;
    for chunk in keys.chunks(400) {
        let mut query =
            sqlx::QueryBuilder::<sqlx::Sqlite>::new("DELETE FROM transfer_resume WHERE scope=");
        query.push_bind(&scope).push(" AND task IN (");
        let mut list = query.separated(",");
        for key in chunk {
            list.push_bind(key);
        }
        list.push_unseparated(")");
        query
            .build()
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    }
    tx.commit().await.map_err(|_| "storage")?;
    drop(reservation);
    Ok(())
}

struct CancelledRecords<'a>(&'a [String]);

impl Drop for CancelledRecords<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            for key in self.0 {
                active.remove(key);
            }
        }
    }
}

#[cfg(all(test, windows))]
#[test]
fn t109_scope() {
    let mut protected = protection::seal("resume:host1:key", b"test-data").unwrap();
    assert!(protection::open("resume:host2:key", &protected).is_err());
    let end = protected.len() - 1;
    protected[end] ^= 1;
    assert!(protection::open("resume:host1:key", &protected).is_err());
}

#[cfg(test)]
#[tokio::test]
async fn saved_scope_uses_current_profile_and_pin_in_one_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let db = Storage::new(directory.path()).await.unwrap();
    let profile: Profile = serde_json::from_value(serde_json::json!({
        "id": "fixture-profile", "name": "test", "host": "fixture.invalid",
        "port": 2222, "user": "fixture", "auth": "password"
    }))
    .unwrap();
    sqlx::query("INSERT INTO profiles(id,body) VALUES(?,?)")
        .bind(&profile.id)
        .bind(serde_json::to_string(&profile).unwrap())
        .execute(&db.db)
        .await
        .unwrap();
    sqlx::query("INSERT INTO known_hosts(host,port,fingerprint) VALUES(?,?,?)")
        .bind(&profile.host)
        .bind(profile.port)
        .bind("fixture-pin")
        .execute(&db.db)
        .await
        .unwrap();
    let files = Files::new(false);
    assert!(files.profile.set(profile.clone()).is_ok());
    let original = saved_scope(&files, &db).await.unwrap();
    assert_eq!(original, file_state::scope(&files, &db).await.unwrap());
    assert_eq!(
        original,
        file_state::scope_for(&profile, "fixture-pin").unwrap()
    );
    let mut changed = profile.clone();
    changed.user = "different".into();
    sqlx::query("UPDATE profiles SET body=? WHERE id=?")
        .bind(serde_json::to_string(&changed).unwrap())
        .bind(&profile.id)
        .execute(&db.db)
        .await
        .unwrap();
    assert_eq!(saved_scope(&files, &db).await.unwrap_err(), "stale");
    db.db.close().await;
}
