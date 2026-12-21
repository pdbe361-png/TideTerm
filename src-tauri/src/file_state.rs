use crate::{
    protection,
    session::{Id, Result, Sessions},
    sftp::Files,
    storage::{Profile, Storage},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
pub async fn scope(files: &Files, db: &Storage) -> Result<String> {
    let p = files.profile.get().ok_or("closed")?;
    let pin: String =
        sqlx::query_scalar("SELECT fingerprint FROM known_hosts WHERE host=? AND port=?")
            .bind(&p.host)
            .bind(p.port)
            .fetch_one(&db.db)
            .await
            .map_err(|_| "stale")?;
    scope_for(p, &pin)
}

pub(crate) fn scope_for(p: &Profile, pin: &str) -> Result<String> {
    let key = serde_json::to_vec(&(
        &p.id,
        p.host.to_lowercase(),
        p.port,
        &p.user,
        &p.jump_id,
        pin,
    ))
    .map_err(|_| "stale")?;
    Ok(format!("files:{:x}", Sha256::digest(key)))
}
#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Folders {
    history: Vec<String>,
    favorites: Vec<String>,
    follow: bool,
}
#[tauri::command]
pub async fn file_folders(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    save: Option<Folders>,
) -> Result<Folders> {
    let files = s.files(&id)?;
    let key = scope(&files, &db).await?;
    if let Some(next) = save {
        if next.history.len() > 20
            || next.favorites.len() > 40
            || next.history.iter().chain(&next.favorites).any(|p| {
                p.len() > 4096 || !crate::plan::valid_remote(p) || p.chars().any(char::is_control)
            })
        {
            return Err("path".into());
        }
        let data = protection::seal(&key, &serde_json::to_vec(&next).map_err(|_| "storage")?)
            .map_err(|_| "storage")?;
        sqlx::query("INSERT INTO file_folders(scope,body) VALUES(?,?) ON CONFLICT(scope) DO UPDATE SET body=excluded.body").bind(key).bind(data).execute(&db.db).await.map_err(|_|"storage")?;
        return Ok(next);
    }
    let data: Option<Vec<u8>> = sqlx::query_scalar("SELECT body FROM file_folders WHERE scope=?")
        .bind(&key)
        .fetch_optional(&db.db)
        .await
        .map_err(|_| "storage")?;
    match data {
        None => Ok(Folders::default()),
        Some(v) => serde_json::from_slice(&protection::open(&key, &v).map_err(|_| "storage")?)
            .map_err(|_| "storage".into()),
    }
}
