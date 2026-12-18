use crate::{
    browse::linked,
    protection,
    session::{Id, Result, Sessions},
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use tauri::State;

#[derive(Serialize, Deserialize)]
struct Draft {
    folder: String,
    stamp: String,
    text: Option<String>,
}

fn key(scope: &str, path: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("draft:{:x}", Sha256::digest(format!("{scope}|{path}")))
}
fn protect(k: &str, d: &Draft) -> Result<Vec<u8>> {
    protection::seal(k, &serde_json::to_vec(d).map_err(|_| "storage")?)
        .map_err(|_| "storage".into())
}
fn decode(k: &str, body: &[u8]) -> Result<Draft> {
    serde_json::from_slice(&protection::open(k, body).map_err(|_| "storage")?)
        .map_err(|_| "storage".into())
}

fn ordinary(path: &Path, dir: bool) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|m| !linked(&m) && if dir { m.is_dir() } else { m.is_file() })
}
fn lease(path: &Path) -> Result<fs::File> {
    let mut opts = fs::OpenOptions::new();
    opts.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(0);
    }
    opts.open(path.join("active")).map_err(|_| "busy".into())
}

pub async fn register(
    db: &Storage,
    scope: &str,
    path: &str,
    stamp: &str,
) -> Result<(fs::File, tempfile::TempDir, String)> {
    let root = &db.editor_root;
    fs::create_dir_all(root).map_err(|_| "local")?;
    if !ordinary(root, true) {
        return Err("local".into());
    }
    let dir = tempfile::Builder::new()
        .prefix("TideTerm-edit-")
        .tempdir_in(root)
        .map_err(|_| "local")?;
    let lock = lease(dir.path())?;
    let k = key(scope, path);
    let row = Draft {
        folder: dir
            .path()
            .file_name()
            .ok_or("local")?
            .to_string_lossy()
            .into_owned(),
        stamp: stamp.into(),
        text: None,
    };
    sqlx::query("INSERT INTO edit_drafts(id,body,updated) VALUES(?,?,unixepoch())")
        .bind(&k)
        .bind(protect(&k, &row)?)
        .execute(&db.db)
        .await
        .map_err(|_| "busy")?;
    Ok((lock, dir, k))
}
pub async fn remove(db: &Storage, k: &str) -> Result {
    sqlx::query("DELETE FROM edit_drafts WHERE id=?")
        .bind(k)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?;
    Ok(())
}

// Only process registered folders. Never enumerate or recursively clean the system temp directory.
async fn recover(db: &Storage, k: &str, body: &[u8]) -> Result {
    let mut draft = decode(k, body)?;
    if draft.folder.is_empty() {
        return Ok(());
    }
    if !draft.folder.starts_with("TideTerm-edit-") || !crate::plan::safe_name(&draft.folder) {
        return Err("unsafe".into());
    }
    let dir = db.editor_root.join(&draft.folder);
    if !dir.try_exists().map_err(|_| "local")? {
        if draft.text.is_none() {
            return remove(db, k).await;
        }
        return Ok(());
    }
    if !ordinary(&db.editor_root, true)
        || !ordinary(&dir, true)
        || !ordinary(&dir.join("active"), false)
    {
        return Err("unsafe".into());
    }
    let lock = lease(&dir)?;
    let file = dir.join("draft.txt");
    if file.try_exists().map_err(|_| "local")? {
        if !ordinary(&file, false) || fs::metadata(&file).map_err(|_| "local")?.len() > 1048576 {
            return Err("local".into());
        }
        let text = fs::read_to_string(&file).map_err(|_| "binary")?;
        if text.contains('\0') {
            return Err("binary".into());
        }
        if !draft.stamp.starts_with(&format!(
            "{:x}:",
            <sha2::Sha256 as sha2::Digest>::digest(text.as_bytes())
        )) {
            draft.text = Some(text);
            sqlx::query("UPDATE edit_drafts SET body=?,updated=unixepoch() WHERE id=?")
                .bind(protect(k, &draft)?)
                .bind(k)
                .execute(&db.db)
                .await
                .map_err(|_| "storage")?;
        }
        fs::remove_file(&file).map_err(|_| "local")?;
    }
    drop(lock);
    let _ = fs::remove_file(dir.join("active"));
    let _ = fs::remove_dir(dir);
    if draft.text.is_none() {
        return remove(db, k).await;
    }
    draft.folder.clear();
    sqlx::query("UPDATE edit_drafts SET body=? WHERE id=?")
        .bind(protect(k, &draft)?)
        .bind(k)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?;
    Ok(())
}
pub async fn init(db: &Storage) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS edit_drafts(id TEXT PRIMARY KEY,body BLOB NOT NULL,updated INTEGER NOT NULL)").execute(&db.db).await?;
    let rows: Vec<(String, Vec<u8>)> = sqlx::query_as("SELECT id,body FROM edit_drafts")
        .fetch_all(&db.db)
        .await?;
    for (k, body) in rows {
        let _ = recover(db, &k, &body).await;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Preview {
    stale: bool,
    text: Option<String>,
}

#[tauri::command]
pub async fn editor_draft(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    path: String,
    stamp: String,
    action: String,
) -> Result<Option<Preview>> {
    let files = s.files(&id)?;
    let scope = crate::file_state::scope(&files, &db).await?;
    let k = key(&scope, &path);
    let Some(body) = sqlx::query_scalar::<_, Vec<u8>>("SELECT body FROM edit_drafts WHERE id=?")
        .bind(&k)
        .fetch_optional(&db.db)
        .await
        .map_err(|_| "storage")?
    else {
        return Ok(None);
    };
    let draft = decode(&k, &body)?;
    if draft.text.is_none() || !draft.folder.is_empty() {
        return Err("busy".into());
    }
    if action == "discard" {
        sqlx::query("DELETE FROM edit_drafts WHERE id=? AND body=?")
            .bind(&k)
            .bind(body)
            .execute(&db.db)
            .await
            .map_err(|_| "storage")?;
        return Ok(None);
    }
    Ok(Some(Preview {
        stale: draft.stamp != stamp,
        text: if action == "restore" {
            draft.text
        } else {
            None
        },
    }))
}
