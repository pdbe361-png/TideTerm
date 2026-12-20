use crate::protection::{open, seal};
use crate::{
    session::Result,
    storage::{Profile, Storage},
};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::HashSet;
use tauri::State;

pub async fn init(db: &sqlx::SqlitePool) -> sqlx::Result<()> {
    for statement in [
 "PRAGMA secure_delete=ON",
 "CREATE TABLE IF NOT EXISTS protected_journal(scope TEXT PRIMARY KEY,payload BLOB NOT NULL)",
 "CREATE TABLE IF NOT EXISTS protected_output(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT NOT NULL,payload BLOB NOT NULL)",
 "CREATE TABLE IF NOT EXISTS history_retention(scope TEXT PRIMARY KEY, days INTEGER NOT NULL)",
 "CREATE TABLE IF NOT EXISTS history_policy(scope TEXT PRIMARY KEY)",
 "CREATE TABLE IF NOT EXISTS history_item(scope TEXT NOT NULL, command TEXT NOT NULL, uses INTEGER NOT NULL, recent INTEGER NOT NULL, star INTEGER NOT NULL DEFAULT 0, category TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', PRIMARY KEY(scope,command))",
 "CREATE TABLE IF NOT EXISTS command_archive(id INTEGER PRIMARY KEY,scope TEXT NOT NULL,command TEXT NOT NULL,body TEXT NOT NULL,recent INTEGER NOT NULL)"
 ] {sqlx::query(statement).execute(db).await?;}

    let scopes:Vec<String>=sqlx::query_scalar("SELECT scope FROM history_item UNION SELECT scope FROM command_archive UNION SELECT scope FROM history_retention").fetch_all(db).await?;
    for scope in scopes {
        if apply(db, &scope, Request::Read).await.is_err() {
            tracing::warn!("journal upgrade or retention deferred");
        }
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
struct Item {
    text: String,
    count: i64,
    last: i64,
    star: bool,
    category: String,
    help: String,
    source: String,
}
#[derive(Serialize, Deserialize)]
struct Archive {
    id: i64,
    text: String,
    last: i64,
}
#[derive(Default, Serialize, Deserialize)]
struct Snapshot {
    entries: Vec<Item>,
    archives: Vec<Archive>,
}

type Tx<'a> = sqlx::Transaction<'a, sqlx::Sqlite>;

fn profile_scope(profile: &Profile) -> String {
    serde_json::to_string(&(
        &profile.id,
        profile.host.to_lowercase(),
        profile.port,
        &profile.user,
        &profile.jump_id,
    ))
    .expect("profile identity")
}

async fn set_policy(tx: &mut Tx<'_>, scope: &str, enabled: bool) -> sqlx::Result<()> {
    let statement = if enabled {
        "INSERT OR IGNORE INTO history_policy(scope) VALUES(?)"
    } else {
        "DELETE FROM history_policy WHERE scope=?"
    };
    sqlx::query(statement)
        .bind(scope)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub(crate) async fn initialize_saved_history(
    tx: &mut Tx<'_>,
    profile: &Profile,
) -> sqlx::Result<()> {
    let raw: Option<String> =
        sqlx::query_scalar("SELECT body FROM terminal_preferences WHERE id=1")
            .fetch_optional(&mut **tx)
            .await?;
    let enabled = raw
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .is_some_and(|value| value["historyForNewSsh"].as_bool() == Some(true));
    if enabled {
        let scope = profile_scope(profile);
        if scope.len() <= 2048 {
            set_policy(tx, &scope, true).await?;
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct HistoryPolicy {
    scope: String,
    enabled: bool,
}

async fn saved_policies(
    db: &sqlx::SqlitePool,
    scopes: Vec<String>,
    enabled: Option<bool>,
) -> Result<Vec<HistoryPolicy>> {
    if scopes.len() > 5000
        || scopes
            .iter()
            .any(|scope| scope.is_empty() || scope.len() > 2048)
        || scopes.iter().collect::<HashSet<_>>().len() != scopes.len()
    {
        return Err("invalid".into());
    }
    if scopes.is_empty() {
        return Ok(Vec::new());
    }
    let mode = if enabled.is_some() {
        "BEGIN IMMEDIATE"
    } else {
        "BEGIN"
    };
    let mut tx = db.begin_with(mode).await.map_err(|_| "storage")?;
    let profiles: Vec<String> = sqlx::query_scalar("SELECT body FROM profiles")
        .fetch_all(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    let mut valid = HashSet::new();
    for raw in profiles {
        let profile: Profile = serde_json::from_str(&raw).map_err(|_| "storage")?;
        valid.insert(profile_scope(&profile));
    }
    if scopes.iter().any(|scope| !valid.contains(scope)) {
        return Err("stale".into());
    }
    if let Some(value) = enabled {
        for scope in &scopes {
            set_policy(&mut tx, scope, value)
                .await
                .map_err(|_| "storage")?;
        }
    }
    let current: Vec<String> = sqlx::query_scalar("SELECT scope FROM history_policy")
        .fetch_all(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    let current: HashSet<_> = current.into_iter().collect();
    let result = scopes
        .into_iter()
        .map(|scope| HistoryPolicy {
            enabled: current.contains(&scope),
            scope,
        })
        .collect();
    tx.commit().await.map_err(|_| "storage")?;
    Ok(result)
}

#[tauri::command]
pub async fn journal_policies(
    s: State<'_, Storage>,
    scopes: Vec<String>,
    enabled: Option<bool>,
) -> Result<Vec<HistoryPolicy>> {
    saved_policies(&s.db, scopes, enabled).await
}

fn invalid() -> sqlx::Error {
    sqlx::Error::Protocol("journal data".into())
}
fn context(scope: &str, id: i64) -> String {
    format!("archive/{id}/{scope}")
}

impl Snapshot {
    async fn read(tx: &mut Tx<'_>, scope: &str) -> sqlx::Result<Self> {
        let row: Option<Vec<u8>> =
            sqlx::query_scalar("SELECT payload FROM protected_journal WHERE scope=?")
                .bind(scope)
                .fetch_optional(&mut **tx)
                .await?;
        match row {
            Some(bytes) => serde_json::from_slice(&open(&format!("commands/{scope}"), &bytes)?)
                .map_err(|_| invalid()),
            None => Ok(Self::default()),
        }
    }
    async fn save(&self, tx: &mut Tx<'_>, scope: &str, verify: bool) -> sqlx::Result<()> {
        let raw = serde_json::to_vec(self).map_err(|_| invalid())?;
        let key = format!("commands/{scope}");
        let payload = seal(&key, &raw)?;
        if verify && open(&key, &payload)? != raw {
            return Err(invalid());
        }
        sqlx::query("INSERT OR REPLACE INTO protected_journal(scope,payload) VALUES(?,?)")
            .bind(scope)
            .bind(payload)
            .execute(&mut **tx)
            .await?;
        Ok(())
    }
    fn normalize(&mut self) {
        self.entries
            .sort_by_key(|r| std::cmp::Reverse((r.star, r.last)));
        self.entries.truncate(500);
        self.entries.sort_by_key(|r| std::cmp::Reverse(r.last));
    }
    async fn archive(
        &mut self,
        tx: &mut Tx<'_>,
        scope: &str,
        text: String,
        body: String,
        last: i64,
        verify: bool,
    ) -> sqlx::Result<()> {
        let id = sqlx::query("INSERT INTO protected_output(scope,payload) VALUES(?,X'')")
            .bind(scope)
            .execute(&mut **tx)
            .await?
            .last_insert_rowid();
        let key = context(scope, id);
        let payload = seal(&key, body.as_bytes())?;
        if verify && open(&key, &payload)? != body.as_bytes() {
            return Err(invalid());
        }
        sqlx::query("UPDATE protected_output SET payload=? WHERE id=?")
            .bind(payload)
            .bind(id)
            .execute(&mut **tx)
            .await?;
        self.archives.insert(0, Archive { id, text, last });
        if self.archives.len() > 20 {
            let removed = self.archives.pop().ok_or_else(invalid)?;
            sqlx::query("DELETE FROM protected_output WHERE scope=? AND id=?")
                .bind(scope)
                .bind(removed.id)
                .execute(&mut **tx)
                .await?;
        }
        Ok(())
    }
    // R2 may have written new rows since the last upgrade. Verify every migrated
    // payload and remove legacy rows only inside the same SQLite transaction.
    async fn migrate(&mut self, tx: &mut Tx<'_>, scope: &str) -> sqlx::Result<bool> {
        let rows=sqlx::query("SELECT command,uses,recent,star,category,note FROM history_item WHERE scope=? ORDER BY recent DESC,rowid DESC").bind(scope).fetch_all(&mut **tx).await?;
        let archives = sqlx::query(
            "SELECT command,body,recent FROM command_archive WHERE scope=? ORDER BY id",
        )
        .bind(scope)
        .fetch_all(&mut **tx)
        .await?;
        if rows.is_empty() && archives.is_empty() {
            return Ok(false);
        }
        for row in rows {
            let text: String = row.try_get(0)?;
            if let Some(old) = self.entries.iter_mut().find(|v| v.text == text) {
                old.count = old.count.saturating_add(row.try_get(1)?);
                old.last = old.last.max(row.try_get(2)?);
                old.star |= row.try_get::<bool, _>(3)?;
                if old.category.is_empty() {
                    old.category = row.try_get(4)?;
                }
                if old.help.is_empty() {
                    old.help = row.try_get(5)?;
                }
            } else {
                self.entries.push(Item {
                    text,
                    count: row.try_get(1)?,
                    last: row.try_get(2)?,
                    star: row.try_get(3)?,
                    category: row.try_get(4)?,
                    help: row.try_get(5)?,
                    source: "历史".into(),
                });
            }
        }
        self.normalize();
        for row in archives {
            self.archive(
                tx,
                scope,
                row.try_get(0)?,
                row.try_get(1)?,
                row.try_get(2)?,
                true,
            )
            .await?;
        }
        for table in [
            "DELETE FROM history_item WHERE scope=?",
            "DELETE FROM command_archive WHERE scope=?",
        ] {
            sqlx::query(table).bind(scope).execute(&mut **tx).await?;
        }
        Ok(true)
    }
}
async fn output(db: &sqlx::SqlitePool, scope: &str, id: i64) -> sqlx::Result<String> {
    let payload: Vec<u8> =
        sqlx::query_scalar("SELECT payload FROM protected_output WHERE scope=? AND id=?")
            .bind(scope)
            .bind(id)
            .fetch_one(db)
            .await?;
    String::from_utf8(open(&context(scope, id), &payload)?).map_err(|_| invalid())
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "op")]
pub enum Request {
    Read,
    Enable,
    Disable,
    Hit {
        command: String,
    },
    Edit {
        command: String,
        star: bool,
        category: String,
        note: String,
    },
    Remove {
        command: String,
    },
    Clear,
    ClearAll,
    Retention {
        days: i64,
    },
    Archive {
        command: String,
        body: String,
    },
    Forget {
        id: i64,
    },
    Purge,
}
#[derive(Serialize)]
pub struct Journal {
    enabled: bool,
    days: i64,
    entries: Vec<Item>,
    archives: Vec<Archive>,
}
fn allowed(command: &str) -> bool {
    let lower = command.to_ascii_lowercase();
    !command.trim().is_empty()
        && command.trim_start() == command
        && command.len() <= 2048
        && !command.chars().any(char::is_control)
        && ![
            "password",
            "passwd",
            "private key",
            "bearer ",
            "--token",
            "api_key",
            "api-key",
            "secret=",
            "sshpass",
            "authorization:",
        ]
        .iter()
        .any(|s| lower.contains(s))
}
async fn apply(db: &sqlx::SqlitePool, scope: &str, req: Request) -> sqlx::Result<Journal> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    if matches!(req, Request::ClearAll) {
        for sql in [
            "DELETE FROM protected_journal",
            "DELETE FROM protected_output",
            "DELETE FROM history_item",
            "DELETE FROM command_archive",
        ] {
            sqlx::query(sql).execute(&mut *tx).await?;
        }
    }
    let mut data = Snapshot::read(&mut tx, scope).await?;
    let migrated = data.migrate(&mut tx, scope).await?;
    let enabled: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM history_policy WHERE scope=?)")
            .bind(scope)
            .fetch_one(&mut *tx)
            .await?;
    let dirty = matches!(req,Request::Hit{..} if enabled)
        || matches!(
            req,
            Request::Edit { .. }
                | Request::Remove { .. }
                | Request::Archive { .. }
                | Request::Forget { .. }
                | Request::Purge
                | Request::Clear
        );
    match req {
        Request::Enable => set_policy(&mut tx, scope, true).await?,
        Request::Disable => set_policy(&mut tx, scope, false).await?,

        Request::Hit { command } if allowed(&command) => {
            if enabled {
                let mut item =
                    if let Some(index) = data.entries.iter().position(|v| v.text == command) {
                        data.entries.remove(index)
                    } else {
                        Item {
                            text: command,
                            count: 0,
                            last: now,
                            star: false,
                            category: String::new(),
                            help: String::new(),
                            source: "历史".into(),
                        }
                    };
                item.count = item.count.saturating_add(1);
                item.last = now;
                data.entries.insert(0, item);
                data.normalize();
            }
        }
        Request::Edit {
            command,
            star,
            category,
            note,
        } if category.chars().count() <= 40 && note.chars().count() <= 160 => {
            if let Some(row) = data.entries.iter_mut().find(|v| v.text == command) {
                row.star = star;
                row.category = category;
                row.help = note;
            }
        }
        Request::Remove { command } => data.entries.retain(|v| v.text != command),
        Request::Clear => data.entries.clear(),
        Request::Archive { command, body } if allowed(&command) && body.len() <= 262144 => {
            data.archive(&mut tx, scope, command, body, now, false)
                .await?;
        }
        Request::Forget { id } => {
            data.archives.retain(|v| v.id != id);
            sqlx::query("DELETE FROM protected_output WHERE scope=? AND id=?")
                .bind(scope)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        Request::Purge => {
            data.archives.clear();
            sqlx::query("DELETE FROM protected_output WHERE scope=?")
                .bind(scope)
                .execute(&mut *tx)
                .await?;
        }
        Request::Retention { days } if [0, 7, 30, 90].contains(&days) => {
            if days == 0 {
                sqlx::query("DELETE FROM history_retention WHERE scope=?")
                    .bind(scope)
                    .execute(&mut *tx)
                    .await?;
            } else {
                sqlx::query("INSERT OR REPLACE INTO history_retention(scope,days) VALUES(?,?)")
                    .bind(scope)
                    .bind(days)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        Request::ClearAll | Request::Read => {}
        _ => return Err(invalid()),
    }
    let days: i64 = sqlx::query_scalar("SELECT days FROM history_retention WHERE scope=?")
        .bind(scope)
        .fetch_optional(&mut *tx)
        .await?
        .unwrap_or_default();

    let len = data.entries.len();
    if days > 0 {
        data.entries
            .retain(|row| row.star || row.last >= now - days.saturating_mul(86400000));
    }
    if dirty || migrated || data.entries.len() != len {
        data.save(&mut tx, scope, migrated).await?;
    }
    let enabled: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM history_policy WHERE scope=?)")
            .bind(scope)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Journal {
        enabled,
        days,
        entries: data.entries,
        archives: data.archives,
    })
}
#[tauri::command]
pub async fn journal(s: State<'_, Storage>, scope: String, request: Request) -> Result<Journal> {
    if scope.is_empty() || scope.len() > 2048 {
        return Err("scope".into());
    }
    apply(&s.db, &scope, request)
        .await
        .map_err(|_| "journal".into())
}
#[tauri::command]
pub async fn archived_output(s: State<'_, Storage>, scope: String, id: i64) -> Result<String> {
    output(&s.db, &scope, id)
        .await
        .map_err(|_| "archive".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    async fn db() -> sqlx::SqlitePool {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        init(&db).await.unwrap();
        db
    }
    fn hit(cmd: &str) -> Request {
        Request::Hit {
            command: cmd.into(),
        }
    }
    fn profile(id: &str, host: &str) -> Profile {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": id, "host": host, "port": 22, "user": "fixture", "auth": "password"
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn batch_history_policy_is_atomic_identity_bound_and_preserves_history() {
        let directory = tempfile::tempdir().unwrap();
        let store = Storage::new(directory.path()).await.unwrap();
        let profiles = [
            profile("a", "EXAMPLE.INVALID"),
            profile("b", "example.invalid"),
            profile("c", "other.invalid"),
        ];
        for profile in &profiles {
            sqlx::query("INSERT INTO profiles(id,body) VALUES(?,?)")
                .bind(&profile.id)
                .bind(serde_json::to_string(profile).unwrap())
                .execute(&store.db)
                .await
                .unwrap();
        }
        let keys: Vec<_> = profiles.iter().map(profile_scope).collect();
        assert_eq!(keys[0], r#"["a","example.invalid",22,"fixture",""]"#);
        let batch = |value| saved_policies(&store.db, keys.clone(), value);
        assert!(batch(None).await.unwrap().iter().all(|row| !row.enabled));
        saved_policies(&store.db, keys[..2].to_vec(), Some(true))
            .await
            .unwrap();
        apply(&store.db, &keys[0], hit("pwd")).await.unwrap();
        saved_policies(&store.db, vec![keys[0].clone()], Some(false))
            .await
            .unwrap();
        let states = batch(None).await.unwrap();
        assert_eq!(
            states.iter().map(|row| row.enabled).collect::<Vec<_>>(),
            [false, true, false]
        );
        assert_eq!(
            apply(&store.db, &keys[0], Request::Read)
                .await
                .unwrap()
                .entries[0]
                .text,
            "pwd"
        );

        let changed = profile("a", "moved.invalid");
        sqlx::query("UPDATE profiles SET body=? WHERE id='a'")
            .bind(serde_json::to_string(&changed).unwrap())
            .execute(&store.db)
            .await
            .unwrap();
        assert_eq!(
            saved_policies(
                &store.db,
                vec![keys[2].clone(), keys[0].clone()],
                Some(true)
            )
            .await
            .err()
            .as_deref(),
            Some("stale")
        );
        assert!(
            !apply(&store.db, &keys[2], Request::Read)
                .await
                .unwrap()
                .enabled
        );
        assert!(
            !apply(&store.db, &profile_scope(&changed), Request::Read)
                .await
                .unwrap()
                .enabled
        );
        store.db.close().await;
    }

    #[tokio::test]
    async fn new_saved_history_uses_only_the_explicit_current_preference() {
        let directory = tempfile::tempdir().unwrap();
        let store = Storage::new(directory.path()).await.unwrap();
        let original = profile("original", "example.invalid");
        let new = profile("new", "example.invalid");
        let mut tx = store.db.begin().await.unwrap();
        initialize_saved_history(&mut tx, &original).await.unwrap();
        tx.commit().await.unwrap();
        sqlx::query("INSERT INTO terminal_preferences(id,body) VALUES(1,?)")
            .bind(r#"{"historyForNewSsh":true}"#)
            .execute(&store.db)
            .await
            .unwrap();
        let mut tx = store.db.begin().await.unwrap();
        initialize_saved_history(&mut tx, &new).await.unwrap();
        tx.commit().await.unwrap();
        assert!(
            apply(&store.db, &profile_scope(&new), Request::Read)
                .await
                .unwrap()
                .enabled
        );
        assert!(
            !apply(&store.db, &profile_scope(&original), Request::Read)
                .await
                .unwrap()
                .enabled
        );
        sqlx::query("UPDATE terminal_preferences SET body=? WHERE id=1")
            .bind(r#"{"historyForNewSsh":false}"#)
            .execute(&store.db)
            .await
            .unwrap();
        let later = profile("later", "example.invalid");
        let mut tx = store.db.begin().await.unwrap();
        initialize_saved_history(&mut tx, &later).await.unwrap();
        tx.commit().await.unwrap();
        assert!(
            !apply(&store.db, &profile_scope(&later), Request::Read)
                .await
                .unwrap()
                .enabled
        );
        assert!(
            apply(&store.db, &profile_scope(&new), Request::Read)
                .await
                .unwrap()
                .enabled
        );
        store.db.close().await;
    }

    #[tokio::test]
    async fn t52_opt_in_isolation_and_clear() {
        let pool = db().await;
        assert!(apply(&pool, "a", hit("pwd"))
            .await
            .unwrap()
            .entries
            .is_empty());
        apply(&pool, "a", Request::Enable).await.unwrap();
        apply(&pool, "a", hit("pwd")).await.unwrap();
        assert!(apply(&pool, "b", Request::Read)
            .await
            .unwrap()
            .entries
            .is_empty());
        apply(&pool, "a", Request::Disable).await.unwrap();
        assert_eq!(
            apply(&pool, "a", hit("whoami"))
                .await
                .unwrap()
                .entries
                .len(),
            1
        );
        assert!(apply(&pool, "a", Request::Clear)
            .await
            .unwrap()
            .entries
            .is_empty());
    }
    #[tokio::test]
    async fn t53_frequency_and_favorites() {
        let pool = db().await;
        apply(&pool, "a", Request::Enable).await.unwrap();
        apply(&pool, "a", hit("pwd")).await.unwrap();
        apply(
            &pool,
            "a",
            Request::Edit {
                command: "pwd".into(),
                star: true,
                category: "运维".into(),
                note: "位置".into(),
            },
        )
        .await
        .unwrap();
        let result = apply(&pool, "a", hit("pwd")).await.unwrap();
        assert_eq!(result.entries[0].count, 2);
        assert!(result.entries[0].star);
        assert_eq!(result.entries[0].category, "运维");
        assert!(result.entries[0].last > 0);
        assert!(apply(&pool, "a", hit("echo --token abc")).await.is_err());
    }
    #[tokio::test]
    async fn t60_500_entries_and_keep_favorite() {
        let pool = db().await;
        apply(&pool, "a", Request::Enable).await.unwrap();
        sqlx::query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<500)
        INSERT INTO history_item(scope,command,uses,recent,star) SELECT 'a','test'||i,1,i,i=1 FROM n")
            .execute(&pool).await.unwrap();
        let data = apply(&pool, "a", hit("pwd")).await.unwrap();
        assert_eq!(data.entries.len(), 500);
        assert_eq!(data.entries[0].text, "pwd");
        assert_eq!(data.entries[499].text, "test1");
        assert!(!data.entries.iter().any(|item| item.text == "test2"));
    }

    #[tokio::test]
    async fn t72_retention_is_per_scope() {
        let pool = db().await;
        for scope in ["a", "b"] {
            apply(&pool, scope, Request::Enable).await.unwrap();
            sqlx::query("INSERT INTO history_item(scope,command,uses,recent,star) VALUES(?,'pwd',1,1,1),(?,'df -h',1,1,0)").bind(scope).bind(scope).execute(&pool).await.unwrap();
        }
        init(&pool).await.unwrap();
        let data = apply(&pool, "a", Request::Retention { days: 7 })
            .await
            .unwrap();
        assert_eq!(data.entries.len(), 1);
        assert_eq!(data.entries[0].text, "pwd");
        assert_eq!(data.days, 7);
        assert!(apply(&pool, "a", Request::Retention { days: -1 })
            .await
            .is_err());
        assert_eq!(
            apply(&pool, "b", Request::Read)
                .await
                .unwrap()
                .entries
                .len(),
            2
        );
        apply(&pool, "a", Request::ClearAll).await.unwrap();
        assert!(apply(&pool, "b", Request::Read)
            .await
            .unwrap()
            .entries
            .is_empty());
    }
    #[tokio::test]
    async fn t69_archive_is_bounded_and_separate() {
        let pool = db().await;
        for i in 0..21 {
            let result = apply(
                &pool,
                "a",
                Request::Archive {
                    command: "pwd".into(),
                    body: i.to_string(),
                },
            )
            .await
            .unwrap();
            assert_eq!(result.archives.len(), (i + 1).min(20));
        }
        assert!(apply(&pool, "b", Request::Read)
            .await
            .unwrap()
            .archives
            .is_empty());
        assert!(apply(&pool, "a", Request::Purge)
            .await
            .unwrap()
            .archives
            .is_empty());
    }

    #[tokio::test]
    async fn t81_sealed_upgrade_and_reopen() {
        let pool = db().await;
        sqlx::query("INSERT INTO history_item VALUES('ssh','demo-private-command',7,99,1,'category-demo','note-demo')").execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO command_archive VALUES(1,'ssh','demo-private-command','body-demo',98)",
        )
        .execute(&pool)
        .await
        .unwrap();
        init(&pool).await.unwrap();
        init(&pool).await.unwrap();
        let result = apply(&pool, "ssh", Request::Read).await.unwrap();
        assert_eq!(result.entries[0].count, 7);
        assert!(result.entries[0].star);
        assert_eq!(result.entries[0].help, "note-demo");
        let id = result.archives[0].id;
        assert_eq!(output(&pool, "ssh", id).await.unwrap(), "body-demo");
        assert!(output(&pool, "other", id).await.is_err());
        let raw: Vec<u8> = sqlx::query_scalar("SELECT payload FROM protected_journal")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(open("commands/other", &raw).is_err());
        for table in [
            "SELECT payload FROM protected_journal",
            "SELECT payload FROM protected_output",
        ] {
            let bytes: Vec<u8> = sqlx::query_scalar(table).fetch_one(&pool).await.unwrap();
            assert!(!bytes.windows(4).any(|w| w == b"demo"));
        }
        let legacy: i64 = sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM history_item)+(SELECT count(*) FROM command_archive)",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(legacy, 0);
        sqlx::query("UPDATE protected_journal SET payload=X'00'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(apply(&pool, "ssh", hit("pwd")).await.is_err());
        assert!(apply(&pool, "other", Request::Read).await.is_ok());
    }
    #[tokio::test]
    async fn t81_rollback_on_failed_save() {
        let pool = db().await;
        sqlx::query("INSERT INTO history_item VALUES('test','legacy',7,99,1,'','')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER fail BEFORE INSERT ON protected_journal BEGIN SELECT RAISE(ABORT,'simulate storage failure'); END").execute(&pool).await.unwrap();
        init(&pool).await.unwrap();
        assert!(apply(&pool, "test", Request::Read).await.is_err());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM history_item")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 1);
        sqlx::query("DROP TRIGGER fail")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            apply(&pool, "test", Request::Read).await.unwrap().entries[0].text,
            "legacy"
        );
    }
}
