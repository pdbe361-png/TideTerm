use crate::{
    browse::linked,
    protection,
    session::{Id, Result, Sessions},
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use std::{fs, io::Read, path::Path};
use tauri::State;

#[derive(Serialize, Deserialize)]
struct Draft {
    folder: String,
    #[serde(default = "legacy_name")]
    file: String,
    stamp: String,
    text: Option<String>,
}

const LEGACY_PREFIX: &str = "TideTerm-edit-";
const EXTERNAL_PREFIX: &str = "TideTerm-local-edit-";
fn legacy_name() -> String {
    "draft.txt".into()
}

pub(crate) fn key(scope: &str, path: &str) -> String {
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

pub(crate) async fn read_local(path: &Path) -> Result<String> {
    use tokio::io::AsyncReadExt;
    let parent = path.parent().ok_or("local")?;
    let folder = tokio::fs::symlink_metadata(parent)
        .await
        .map_err(|_| "local")?;
    let before = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|_| "local")?;
    if !folder.is_dir() || linked(&folder) || !before.is_file() || linked(&before) {
        return Err("local".into());
    }
    if before.len() > crate::remote::EXTERNAL_LIMIT as u64 {
        return Err("large".into());
    }
    let mut bytes = Vec::new();
    tokio::fs::File::open(path)
        .await
        .map_err(|_| "local")?
        .take((crate::remote::EXTERNAL_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| "local")?;
    let after = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|_| "local")?;
    if !after.is_file()
        || linked(&after)
        || before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || bytes.len() as u64 != after.len()
    {
        return Err("localChanged".into());
    }
    if bytes.len() > crate::remote::EXTERNAL_LIMIT {
        return Err("large".into());
    }
    Ok(crate::text_encoding::decode(&bytes)?.0)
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
    name: &str,
) -> Result<(fs::File, tempfile::TempDir, String)> {
    let (lock, dir) = new_copy(db, name)?;
    let k = key(scope, path);
    let row = Draft {
        folder: dir
            .path()
            .file_name()
            .ok_or("local")?
            .to_string_lossy()
            .into_owned(),
        file: name.into(),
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

fn new_copy(db: &Storage, name: &str) -> Result<(fs::File, tempfile::TempDir)> {
    if !crate::local_editor::valid_copy_name(name) {
        return Err("unsafe".into());
    }
    let root = &db.editor_root;
    fs::create_dir_all(root).map_err(|_| "local")?;
    if !ordinary(root, true) {
        return Err("local".into());
    }
    // Older releases keep unfamiliar registrations for recovery by a newer release.
    let dir = tempfile::Builder::new()
        .prefix(if name == "draft.txt" {
            LEGACY_PREFIX
        } else {
            EXTERNAL_PREFIX
        })
        .tempdir_in(root)
        .map_err(|_| "local")?;
    let lock = lease(dir.path())?;
    Ok((lock, dir))
}

pub(crate) struct Retained {
    pub stamp: String,
    pub text: String,
    raw: Vec<u8>,
}

pub(crate) async fn retained(db: &Storage, k: &str) -> Result<Option<Retained>> {
    let Some(raw) = sqlx::query_scalar::<_, Vec<u8>>("SELECT body FROM edit_drafts WHERE id=?")
        .bind(k)
        .fetch_optional(&db.db)
        .await
        .map_err(|_| "storage")?
    else {
        return Ok(None);
    };
    let draft = decode(k, &raw)?;
    if !draft.folder.is_empty() {
        return Err("busy".into());
    }
    let text = draft.text.ok_or("stale")?;
    if text.len() > crate::remote::EXTERNAL_LIMIT * 2 || text.contains('\0') {
        return Err("large".into());
    }
    Ok(Some(Retained {
        stamp: draft.stamp,
        text,
        raw,
    }))
}

pub(crate) struct RestoredRegistration {
    pub lease: fs::File,
    pub dir: tempfile::TempDir,
    previous: Vec<u8>,
    registered: Vec<u8>,
}

pub(crate) async fn register_restored(
    db: &Storage,
    k: &str,
    name: &str,
    retained: &Retained,
) -> Result<RestoredRegistration> {
    let (lease, dir) = new_copy(db, name)?;
    let mut draft = decode(k, &retained.raw)?;
    draft.folder = dir
        .path()
        .file_name()
        .ok_or("local")?
        .to_string_lossy()
        .into_owned();
    draft.file = name.into();
    // The encrypted draft remains in the registered row until a verified
    // upload or finish, so a launch interruption cannot consume the only copy.
    let registered = update_record(db, k, retained.raw.clone(), &draft).await?;
    Ok(RestoredRegistration {
        lease,
        dir,
        previous: retained.raw.clone(),
        registered,
    })
}

impl RestoredRegistration {
    pub fn into_parts(self) -> (fs::File, tempfile::TempDir, (Vec<u8>, Vec<u8>)) {
        (self.lease, self.dir, (self.previous, self.registered))
    }
}

pub(crate) async fn rollback_restored(
    db: &Storage,
    k: &str,
    previous: Vec<u8>,
    registered: Vec<u8>,
) -> Result {
    let n = sqlx::query("UPDATE edit_drafts SET body=?,updated=unixepoch() WHERE id=? AND body=?")
        .bind(previous)
        .bind(k)
        .bind(registered)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?
        .rows_affected();
    if n != 1 {
        return Err("stale".into());
    }
    Ok(())
}
pub async fn remove(db: &Storage, k: &str) -> Result {
    sqlx::query("DELETE FROM edit_drafts WHERE id=?")
        .bind(k)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?;
    Ok(())
}

async fn active_record(db: &Storage, k: &str, dir: &Path, name: &str) -> Result<(Draft, Vec<u8>)> {
    let raw: Vec<u8> = sqlx::query_scalar("SELECT body FROM edit_drafts WHERE id=?")
        .bind(k)
        .fetch_optional(&db.db)
        .await
        .map_err(|_| "storage")?
        .ok_or("stale")?;
    let draft = decode(k, &raw)?;
    if dir.parent() != Some(db.editor_root.as_path())
        || dir.file_name().and_then(|name| name.to_str()) != Some(draft.folder.as_str())
        || draft.file != name
        || !ordinary(&db.editor_root, true)
        || !ordinary(dir, true)
    {
        return Err("stale".into());
    }
    Ok((draft, raw))
}

async fn update_record(db: &Storage, k: &str, prior: Vec<u8>, draft: &Draft) -> Result<Vec<u8>> {
    let body = protect(k, draft)?;
    let count =
        sqlx::query("UPDATE edit_drafts SET body=?,updated=unixepoch() WHERE id=? AND body=?")
            .bind(&body)
            .bind(k)
            .bind(prior)
            .execute(&db.db)
            .await
            .map_err(|_| "storage")?
            .rows_affected();
    if count != 1 {
        return Err("stale".into());
    }
    Ok(body)
}

pub(crate) async fn mark_synced(
    db: &Storage,
    k: &str,
    dir: &Path,
    name: &str,
    stamp: &str,
) -> Result {
    let (mut draft, raw) = active_record(db, k, dir, name).await?;
    draft.stamp = stamp.into();
    draft.text = None;
    update_record(db, k, raw, &draft).await?;
    Ok(())
}

// Capture the last disk save while the edit still owns its exclusive lease.
// Encryption happens before the local copy can be removed.
pub(crate) async fn finish_active(
    db: &Storage,
    k: &str,
    dir: &Path,
    name: &str,
    stamp: &str,
    copy_removed: &mut bool,
) -> Result<bool> {
    let (mut draft, mut raw) = active_record(db, k, dir, name).await?;
    let file = dir.join(name);
    if file.try_exists().map_err(|_| "local")? {
        *copy_removed = false;
        let text = read_local(&file).await?;
        draft.stamp = stamp.into();
        draft.text = (!stamp.starts_with(&crate::text_encoding::hash_for_stamp(
            stamp,
            &text,
            crate::remote::EXTERNAL_LIMIT,
        )?))
        .then_some(text.clone());
        raw = update_record(db, k, raw, &draft).await?;
        if read_local(&file).await? != text {
            return Err("localChanged".into());
        }
        tokio::fs::remove_file(&file).await.map_err(|_| "local")?;
        *copy_removed = true;
    } else if !*copy_removed {
        // An editor may briefly remove the original while replacing it. Only
        // resume finalizing a missing copy if this edit already removed it.
        return Err("localChanged".into());
    }
    let retained = draft.text.is_some();
    if retained {
        draft.folder.clear();
        update_record(db, k, raw, &draft).await?;
    } else {
        let count = sqlx::query("DELETE FROM edit_drafts WHERE id=? AND body=?")
            .bind(k)
            .bind(raw)
            .execute(&db.db)
            .await
            .map_err(|_| "storage")?
            .rows_affected();
        if count != 1 {
            return Err("stale".into());
        }
    }
    Ok(retained)
}

// Only process registered folders. Never enumerate or recursively clean the system temp directory.
async fn recover(db: &Storage, k: &str, body: &[u8]) -> Result {
    let mut draft = decode(k, body)?;
    if draft.folder.is_empty() {
        return Ok(());
    }
    if !(draft.folder.starts_with(EXTERNAL_PREFIX)
        || (draft.folder.starts_with(LEGACY_PREFIX) && draft.file == "draft.txt"))
        || !crate::plan::safe_name(&draft.folder)
        || !crate::local_editor::valid_copy_name(&draft.file)
    {
        return Err("unsafe".into());
    }
    let dir = db.editor_root.join(&draft.folder);
    if dir.try_exists().map_err(|_| "local")? {
        if !ordinary(&db.editor_root, true)
            || !ordinary(&dir, true)
            || !ordinary(&dir.join("active"), false)
        {
            return Err("unsafe".into());
        }
        let lock = lease(&dir)?;
        let file = dir.join(&draft.file);
        if file.try_exists().map_err(|_| "local")? {
            let limit = if draft.folder.starts_with(EXTERNAL_PREFIX) {
                crate::remote::EXTERNAL_LIMIT
            } else {
                crate::remote::LIMIT
            };
            if !ordinary(&file, false)
                || fs::metadata(&file).map_err(|_| "local")?.len() > limit as u64
            {
                return Err("local".into());
            }
            let mut bytes = Vec::new();
            fs::File::open(&file)
                .map_err(|_| "local")?
                .take(limit as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| "binary")?;
            if bytes.len() > limit {
                return Err("large".into());
            }
            let (text, _) = crate::text_encoding::decode(&bytes)?;
            if !draft
                .stamp
                .starts_with(&crate::text_encoding::hash_for_stamp(
                    &draft.stamp,
                    &text,
                    limit,
                )?)
            {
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
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn older_draft_records_default_to_original_filename() {
        let old: Draft =
            serde_json::from_str(r#"{"folder":"TideTerm-edit-old","stamp":"old","text":null}"#)
                .unwrap();
        assert_eq!(old.file, "draft.txt");
    }

    #[tokio::test]
    async fn interrupted_cleanup_keeps_the_already_encrypted_draft_recoverable() {
        let temp = tempfile::tempdir().unwrap();
        let db = Storage::new(temp.path()).await.unwrap();
        let k = key("fixture", "/config.yaml");
        let draft = Draft {
            folder: format!("{EXTERNAL_PREFIX}fixture"),
            file: "config.yaml".into(),
            stamp: "fixture".into(),
            text: Some("saved draft".into()),
        };
        let body = protect(&k, &draft).unwrap();
        sqlx::query("INSERT INTO edit_drafts(id,body,updated) VALUES(?,?,unixepoch())")
            .bind(&k)
            .bind(&body)
            .execute(&db.db)
            .await
            .unwrap();
        // The directory was removed before the process could finish updating its database row.
        recover(&db, &k, &body).await.unwrap();
        let stored: Vec<u8> = sqlx::query_scalar("SELECT body FROM edit_drafts WHERE id=?")
            .bind(&k)
            .fetch_one(&db.db)
            .await
            .unwrap();
        let restored = decode(&k, &stored).unwrap();
        assert!(restored.folder.is_empty());
        assert_eq!(restored.text.as_deref(), Some("saved draft"));
        db.db.close().await;
    }

    #[tokio::test]
    async fn synchronized_copy_advances_the_recovery_baseline_and_finish_keeps_new_edits() {
        use sha2::{Digest, Sha256};
        let temp = tempfile::tempdir().unwrap();
        let db = Storage::new(temp.path()).await.unwrap();
        let stamp = |text: &str| format!("{:x}:fixture", Sha256::digest(text.as_bytes()));
        let (lease, dir, key) = register(
            &db,
            "fixture",
            "/config.yaml",
            &stamp("initial"),
            "config.yaml",
        )
        .await
        .unwrap();
        let file = dir.path().join("config.yaml");
        fs::write(&file, "first saved").unwrap();
        mark_synced(&db, &key, dir.path(), "config.yaml", &stamp("first saved"))
            .await
            .unwrap();
        let mut copy_removed = false;
        fs::rename(&file, dir.path().join("editor-save")).unwrap();
        assert_eq!(
            finish_active(
                &db,
                &key,
                dir.path(),
                "config.yaml",
                &stamp("first saved"),
                &mut copy_removed,
            )
            .await
            .unwrap_err(),
            "localChanged"
        );
        fs::rename(dir.path().join("editor-save"), &file).unwrap();
        fs::write(&file, "new local draft").unwrap();
        assert!(finish_active(
            &db,
            &key,
            dir.path(),
            "config.yaml",
            &stamp("first saved"),
            &mut copy_removed
        )
        .await
        .unwrap());
        assert!(copy_removed);
        assert!(!file.exists());
        let encoded: Vec<u8> = sqlx::query_scalar("SELECT body FROM edit_drafts WHERE id=?")
            .bind(&key)
            .fetch_one(&db.db)
            .await
            .unwrap();
        assert!(!encoded
            .windows(b"new local draft".len())
            .any(|bytes| bytes == b"new local draft"));
        let draft = decode(&key, &encoded).unwrap();
        assert!(draft.folder.is_empty());
        assert_eq!(draft.stamp, stamp("first saved"));
        assert_eq!(draft.text.as_deref(), Some("new local draft"));
        drop(lease);
        dir.close().unwrap();
    }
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
