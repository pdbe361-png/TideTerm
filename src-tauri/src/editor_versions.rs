//! Local, encrypted editor history bound to a verified server route, file and
//! byte-range. A history entry is a draft source; restoring never writes remotely.
use crate::{
    file_state, protection,
    remote::{self, Document},
    session::{Id, Result, Sessions},
    sftp::Files,
    storage::Storage,
    text_encoding::{hash_for_stamp, Encoding},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::State;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Serialize, Deserialize)]
struct Saved {
    stamp: String,
    text: String,
    encoding: Encoding,
    at: u64,
    offset: Option<u64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    id: String,
    at: u64,
    offset: Option<u64>,
    encoding: Encoding,
    chars: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    info: Info,
    text: String,
}
fn scope(route: &str, path: &str, offset: Option<u64>) -> String {
    format!(
        "{:x}",
        Sha256::digest(
            serde_json::json!([route, path, offset])
                .to_string()
                .as_bytes()
        )
    )
}
async fn target(db: &Storage, files: &Files, path: &str, offset: Option<u64>) -> Result<String> {
    if !path.starts_with('/') || !crate::actions::valid(path) {
        return Err("path".into());
    }
    Ok(scope(&file_state::scope(files, db).await?, path, offset))
}
pub async fn init(db: &sqlx::SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS editor_versions(id TEXT PRIMARY KEY,scope TEXT NOT NULL,created INTEGER NOT NULL,bytes INTEGER NOT NULL,body BLOB NOT NULL)").execute(db).await?;
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS editor_versions_scope ON editor_versions(scope,created)",
    )
    .execute(db)
    .await?;
    Ok(())
}
pub async fn record(
    db: &Storage,
    files: &Files,
    path: &str,
    offset: Option<u64>,
    stamp: &str,
    text: &str,
    encoding: Encoding,
) -> Result {
    let scope = target(db, files, path, offset).await?;
    if text.len() > remote::EXTERNAL_LIMIT * 2 || stamp.len() > 512 {
        return Err("large".into());
    }
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    if let Some((id, body)) = sqlx::query_as::<_, (String, Vec<u8>)>(
        "SELECT id,body FROM editor_versions WHERE scope=? ORDER BY created DESC,id DESC LIMIT 1",
    )
    .bind(&scope)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| "storage")?
    {
        let saved = decode(&scope, &id, &body)?;
        if saved.stamp == stamp {
            tx.rollback().await.map_err(|_| "storage")?;
            return Ok(());
        }
    }
    let id = Uuid::new_v4().to_string();
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let saved = Saved {
        stamp: stamp.into(),
        text: text.into(),
        encoding,
        at,
        offset,
    };
    let raw = Zeroizing::new(serde_json::to_vec(&saved).map_err(|_| "storage")?);
    let body =
        protection::seal(&format!("editor-version:{scope}:{id}"), &raw).map_err(|_| "storage")?;
    sqlx::query("INSERT INTO editor_versions VALUES(?,?,?,?,?)")
        .bind(id)
        .bind(&scope)
        .bind(at as i64)
        .bind(body.len() as i64)
        .bind(body)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    sqlx::query("DELETE FROM editor_versions WHERE id IN (SELECT id FROM editor_versions WHERE scope=? ORDER BY created DESC,id DESC LIMIT -1 OFFSET 12)").bind(&scope).execute(&mut *tx).await.map_err(|_|"storage")?;
    sqlx::query("DELETE FROM editor_versions WHERE id IN (SELECT id FROM (SELECT id,SUM(bytes) OVER(ORDER BY created DESC,id DESC) AS usage FROM editor_versions) WHERE usage>?)").bind(96*1024*1024i64).execute(&mut *tx).await.map_err(|_|"storage")?;
    tx.commit().await.map_err(|_| "storage".into())
}
fn decode(scope: &str, id: &str, body: &[u8]) -> Result<Saved> {
    let clear = Zeroizing::new(
        protection::open(&format!("editor-version:{scope}:{id}"), body).map_err(|_| "storage")?,
    );
    serde_json::from_slice(&clear).map_err(|_| "storage".into())
}
fn info(id: String, saved: &Saved) -> Info {
    Info {
        id,
        at: saved.at,
        offset: saved.offset,
        encoding: saved.encoding,
        chars: saved.text.chars().count(),
    }
}
#[tauri::command]
pub async fn editor_history(
    db: State<'_, Storage>,
    sessions: State<'_, Sessions>,
    id: Id,
    path: String,
    offset: Option<u64>,
) -> Result<Vec<Info>> {
    let files = sessions.files(&id)?;
    let scope = target(&db, &files, &path, offset).await?;
    let rows: Vec<(String, Vec<u8>)> = sqlx::query_as(
        "SELECT id,body FROM editor_versions WHERE scope=? ORDER BY created DESC,id DESC LIMIT 12",
    )
    .bind(&scope)
    .fetch_all(&db.db)
    .await
    .map_err(|_| "storage")?;
    rows.into_iter()
        .map(|(id, body)| Ok(info(id.clone(), &decode(&scope, &id, &body)?)))
        .collect()
}
#[tauri::command]
pub async fn editor_history_read(
    db: State<'_, Storage>,
    sessions: State<'_, Sessions>,
    id: Id,
    path: String,
    offset: Option<u64>,
    version: String,
) -> Result<Version> {
    let files = sessions.files(&id)?;
    let scope = target(&db, &files, &path, offset).await?;
    let body: Vec<u8> =
        sqlx::query_scalar("SELECT body FROM editor_versions WHERE scope=? AND id=?")
            .bind(&scope)
            .bind(&version)
            .fetch_optional(&db.db)
            .await
            .map_err(|_| "storage")?
            .ok_or("stale")?;
    let saved = decode(&scope, &version, &body)?;
    Ok(Version {
        info: info(version, &saved),
        text: saved.text,
    })
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Merge {
    remote: Document,
    merged: String,
    conflicts: bool,
}
struct Hunk<'a> {
    start: usize,
    end: usize,
    replacement: Vec<&'a str>,
}
fn hunk<'a>(base: &[&str], updated: &[&'a str]) -> Hunk<'a> {
    let start = base.iter().zip(updated).take_while(|(a, b)| a == b).count();
    let suffix = base[start..]
        .iter()
        .rev()
        .zip(updated[start..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    Hunk {
        start,
        end: base.len() - suffix,
        replacement: updated[start..updated.len() - suffix].to_vec(),
    }
}
fn merge_text(base: &str, local: &str, remote: &str) -> (String, bool) {
    if local == remote || remote == base {
        return (local.into(), false);
    }
    if local == base {
        return (remote.into(), false);
    }
    let base = base.split_inclusive('\n').collect::<Vec<_>>();
    let local = local.split_inclusive('\n').collect::<Vec<_>>();
    let remote = remote.split_inclusive('\n').collect::<Vec<_>>();
    let a = hunk(&base, &local);
    let b = hunk(&base, &remote);
    let (first, second) = if a.start <= b.start {
        (&a, &b)
    } else {
        (&b, &a)
    };
    if first.end <= second.start && first.start != second.start {
        let mut merged = base[..first.start].concat();
        merged.push_str(&first.replacement.concat());
        merged.push_str(&base[first.end..second.start].concat());
        merged.push_str(&second.replacement.concat());
        merged.push_str(&base[second.end..].concat());
        return (merged, false);
    }
    let start = a.start.min(b.start);
    let end = a.end.max(b.end);
    let section = |change: &Hunk<'_>| {
        format!(
            "{}{}{}",
            base[start..change.start].concat(),
            change.replacement.concat(),
            base[change.end..end].concat()
        )
    };
    let mut merged = base[..start].concat();
    if !merged.is_empty() && !merged.ends_with('\n') {
        merged.push('\n');
    }
    merged.push_str("<<<<<<< LOCAL\n");
    merged.push_str(&section(&a));
    if !merged.ends_with('\n') {
        merged.push('\n');
    }
    merged.push_str("=======\n");
    merged.push_str(&section(&b));
    if !merged.ends_with('\n') {
        merged.push('\n');
    }
    merged.push_str(">>>>>>> REMOTE\n");
    merged.push_str(&base[end..].concat());
    (merged, true)
}
#[tauri::command]
pub async fn editor_merge_preview(
    db: State<'_, Storage>,
    sessions: State<'_, Sessions>,
    id: Id,
    path: String,
    base_stamp: String,
    base: String,
    local: String,
) -> Result<Merge> {
    let files = sessions.files(&id)?;
    files.allow_write()?;
    target(&db, &files, &path, None).await?;
    if !base_stamp.starts_with(&hash_for_stamp(&base_stamp, &base, remote::LIMIT)?)
        || local.len() > remote::LIMIT * 2
    {
        return Err("stale".into());
    }
    let current = tokio::select! {
        _=files.stop.cancelled()=>return Err("closed".into()),
        result=tokio::time::timeout(Duration::from_secs(30),async{
            let cli=files.connect().await?;crate::actions::parent(&cli,&path).await?;
            let result=remote::read(&cli,&path,remote::LIMIT).await.map(|(doc,_)|doc);
            let _=tokio::time::timeout(Duration::from_secs(2),cli.close()).await;result
        })=>result.map_err(|_|"timeout")??
    };
    let (merged, conflicts) = merge_text(&base, &local, &current.text);
    if merged.len() > remote::LIMIT * 3 {
        return Err("large".into());
    }
    Ok(Merge {
        remote: current,
        merged,
        conflicts,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn merge_disjoint_and_conflict() {
        let base = "first\nsecond\nthird\n";
        assert_eq!(
            merge_text(base, "local\nsecond\nthird\n", "first\nsecond\nremote\n"),
            ("local\nsecond\nremote\n".into(), false)
        );
        let (text, conflicts) = merge_text(base, "first\nlocal\nthird\n", "first\nremote\nthird\n");
        assert!(conflicts);
        assert!(text.starts_with("first\n<<<<<<< LOCAL\nlocal\n"));
        assert!(text.ends_with(">>>>>>> REMOTE\nthird\n"));
    }
}
