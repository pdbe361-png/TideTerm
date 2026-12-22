use crate::session::Result;
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
    SqlitePool,
};
use std::{path::Path, sync::Arc};
use tauri::Manager;
use tokio::sync::Semaphore;
#[derive(Clone)]
pub struct Storage {
    pub db: SqlitePool,
    pub editor_root: std::path::PathBuf,
    pub permits: Arc<Semaphore>,
    pub transfers: Arc<crate::transfer_control::Scheduler>,
    pub completed_transfers: Arc<crate::transfer_completion::CompletedTransfers>,
    credential_service: String,
}
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct Metadata {
    pub tags: String,
    pub note: String,
    pub owner: String,
    pub expires: String,
    pub env: String,
    pub pin: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rank: Option<i32>,
}
impl Metadata {
    pub fn valid(&self) -> bool {
        matches!(self.env.as_str(), "" | "生产" | "测试" | "开发")
            && self.expires.len() <= 10
            && [
                (&self.owner, 80),
                (&self.note, 500),
                (&self.tags, 160),
                (&self.expires, 10),
            ]
            .iter()
            .all(|(v, n)| v.is_empty() || crate::organizer::short(v, *n))
    }
}
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<Metadata>,
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub key_path: String,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub remember: bool,
    #[serde(default)]
    pub blocked: bool,
    #[serde(default)]
    pub jump_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy: Option<crate::proxy::Config>,
}
impl Profile {
    pub fn is_blocked(&self) -> bool {
        self.proxy.as_ref().map_or(self.blocked, |p| p.blocked)
    }
    pub fn same_proxy(&self, other: &Self) -> bool {
        match (&self.proxy, &other.proxy) {
            (Some(a), Some(b)) => a.same_endpoint(b),
            (None, None) => true,
            _ => false,
        }
    }
    pub fn same_login(&self, other: &Self) -> bool {
        self.id == other.id
            && self.host.eq_ignore_ascii_case(&other.host)
            && self.port == other.port
            && self.user == other.user
            && self.auth == other.auth
            && self.key_path == other.key_path
            && self.jump_id == other.jump_id
            && self.is_blocked() == other.is_blocked()
            && self.same_proxy(other)
            && self.meta.as_ref().map_or("", |m| m.env.as_str())
                == other.meta.as_ref().map_or("", |m| m.env.as_str())
    }
    pub fn validate(&self) -> Result {
        if self.is_blocked()
            || self
                .proxy
                .as_ref()
                .is_some_and(|p| !p.valid() || crate::proxy::address(&self.host).is_err())
            || self.port == 0
            || self.host.is_empty()
            || self.host.len() > 255
            || self
                .host
                .contains(|c: char| c.is_whitespace() || c.is_control() || "/\\@".contains(c))
            || self.user.trim().is_empty()
            || self.user.chars().any(|c| c.is_control())
            || !matches!(
                self.auth.as_str(),
                "password" | "key" | "interactive" | "agent"
            )
            || (self.auth == "key" && self.key_path.is_empty())
            || (self.auth == "agent" && (self.remember || !self.key_path.is_empty()))
        {
            return Err("invalid".into());
        }
        Ok(())
    }
}
impl Storage {
    pub async fn new(dir: &Path) -> std::result::Result<Self, sqlx::Error> {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(dir.join("tideterm.db"))
                    .busy_timeout(std::time::Duration::from_secs(5))
                    .create_if_missing(true),
            )
            .await?;
        sqlx::query("CREATE TABLE IF NOT EXISTS known_hosts(host TEXT NOT NULL COLLATE NOCASE,port INTEGER NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(host,port))").execute(&db).await?;
        sqlx::query("CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY,body TEXT NOT NULL,rev INTEGER NOT NULL DEFAULT 1)").execute(&db).await?;
        sqlx::query("CREATE TABLE IF NOT EXISTS terminal_preferences(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL)").execute(&db).await?;
        crate::journal::init(&db).await?;
        crate::assistant::init(&db).await?;
        crate::migration::init(&db).await?;
        crate::editor_versions::init(&db).await?;
        crate::workspace::init(&db).await?;
        crate::backup::init(&db).await?;
        crate::audit::init(&db).await?;
        crate::lock::init(&db).await?;
        sqlx::query("CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),font INTEGER NOT NULL,sidebar INTEGER NOT NULL)").execute(&db).await?;
        crate::snippets::init(&db).await?;
        // Keep legacy source associations for the recycle bin and old-version
        // rollback. Current releases manage already migrated profiles natively.
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS import_batches(id TEXT PRIMARY KEY,added INTEGER NOT NULL)",
        )
        .execute(&db)
        .await?;
        sqlx::query("CREATE TABLE IF NOT EXISTS import_items(source TEXT PRIMARY KEY,batch TEXT NOT NULL,target TEXT NOT NULL)").execute(&db).await?;
        crate::library::init(&db).await?;
        sqlx::query("CREATE TABLE IF NOT EXISTS transfer_resume(scope TEXT NOT NULL,task TEXT NOT NULL,body BLOB NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(scope,task))").execute(&db).await?;
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS file_folders(scope TEXT PRIMARY KEY, body BLOB NOT NULL)",
        )
        .execute(&db)
        .await?;
        crate::organizer::init(&db).await?;
        crate::batch_catalog::init(&db).await?;
        crate::tunnel_catalog::init(&db).await?;
        crate::batch_history::init(&db).await?;
        crate::monitor_archive::init(&db).await?;
        crate::deploy_catalog::init(&db).await?;
        crate::deploy_history::init(&db).await?;
        crate::scroll::init(&db).await?;
        let transfer_preferences = crate::transfer_control::load(&db).await?;
        let store = Self {
            editor_root: dir.join("editor-temp"),
            db,
            permits: Arc::new(Semaphore::new(5)),
            transfers: Arc::new(crate::transfer_control::Scheduler::new(
                transfer_preferences,
            )),
            completed_transfers: Arc::new(Default::default()),
            credential_service: "TideTerm".into(),
        };
        crate::drafts::init(&store).await?;
        Ok(store)
    }
    pub async fn isolate_credentials(&mut self) -> std::result::Result<(), sqlx::Error> {
        sqlx::query("CREATE TABLE IF NOT EXISTS credential_scope(id INTEGER PRIMARY KEY CHECK(id=1), namespace TEXT NOT NULL)").execute(&self.db).await?;
        sqlx::query("INSERT OR IGNORE INTO credential_scope VALUES(1,?)")
            .bind(uuid::Uuid::new_v4().to_string())
            .execute(&self.db)
            .await?;
        let namespace: String =
            sqlx::query_scalar("SELECT namespace FROM credential_scope WHERE id=1")
                .fetch_one(&self.db)
                .await?;
        let namespace = uuid::Uuid::parse_str(&namespace)
            .map_err(|_| sqlx::Error::Protocol("invalid credential namespace".into()))?;
        self.credential_service = format!("TideTerm.Profile.{namespace}");
        Ok(())
    }
    pub async fn verify_pin(
        &self,
        host: &str,
        port: u16,
        fingerprint: &str,
        save: bool,
    ) -> Result<bool> {
        if save {
            sqlx::query("INSERT OR IGNORE INTO known_hosts VALUES(?,?,?)")
                .bind(host)
                .bind(port)
                .bind(fingerprint)
                .execute(&self.db)
                .await
                .map_err(|_| "storage")?;
        }
        let pin: Option<String> =
            sqlx::query_scalar("SELECT fingerprint FROM known_hosts WHERE host=? AND port=?")
                .bind(host)
                .bind(port)
                .fetch_optional(&self.db)
                .await
                .map_err(|_| "storage")?;
        match pin {
            None => Ok(false),
            Some(v) if v == fingerprint => Ok(true),
            Some(_) => Err("changed".into()),
        }
    }
}

pub async fn list(store: &Storage) -> Result<Vec<Profile>> {
    let rows: Vec<String> = sqlx::query_scalar("SELECT body FROM profiles ORDER BY rowid")
        .fetch_all(&store.db)
        .await
        .map_err(|_| "storage")?;
    rows.into_iter()
        .map(|s| serde_json::from_str(&s).map_err(|_| "storage".to_string()))
        .collect()
}
impl Profile {
    fn credential_ref(&self) -> String {
        serde_json::to_string(&(
            &self.id,
            &self.user,
            &self.host,
            self.port,
            &self.auth,
            &self.key_path,
        ))
        .expect("strings")
    }
}
impl Storage {
    pub async fn vault(&self, profile: &Profile, op: SecretOp) -> Result<Option<String>> {
        if !profile.remember {
            return Ok(None);
        }
        if matches!(&op, SecretOp::Save(_)) {
            let mut tx = self
                .db
                .begin_with("BEGIN IMMEDIATE")
                .await
                .map_err(|_| "storage")?;
            let body: Option<String> = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
                .bind(&profile.id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|_| "storage")?;
            let saved: Option<Profile> = body
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(|_| "storage")?;
            let result = if saved
                .as_ref()
                .is_some_and(|p| p.remember && p.credential_ref() == profile.credential_ref())
            {
                self.secret(profile.credential_ref(), op).await?
            } else {
                None
            };
            tx.commit().await.map_err(|_| "storage")?;
            return Ok(result);
        }
        self.secret(profile.credential_ref(), op).await
    }

    pub async fn proxy_vault(&self, profile: &Profile, op: SecretOp) -> Result<Option<String>> {
        let Some(proxy) = profile
            .proxy
            .as_ref()
            .filter(|p| p.remember && !p.user.is_empty())
        else {
            return Ok(None);
        };
        let id = serde_json::json!(["proxy-v1", profile.id, proxy.identity()]).to_string();
        if !matches!(&op, SecretOp::Save(_)) {
            return self.secret(id, op).await;
        }
        // An edit or removal while the authentication prompt was open must not
        // recreate a credential belonging to a retired proxy binding.
        let mut tx = self
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
        let body: Option<String> = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
            .bind(&profile.id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| "storage")?;
        let saved: Option<Profile> = body
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|_| "storage")?;
        let value = if saved.as_ref().is_some_and(|p| {
            p.same_proxy(profile) && p.proxy.as_ref().is_some_and(|cfg| cfg.remember)
        }) {
            self.secret(id, op).await?
        } else {
            None
        };
        tx.commit().await.map_err(|_| "storage")?;
        Ok(value)
    }

    pub(crate) async fn migration_secret(
        &self,
        profile: &Profile,
        proxy: bool,
        op: SecretOp,
    ) -> Result<Option<String>> {
        let id = if proxy {
            let cfg = profile
                .proxy
                .as_ref()
                .filter(|p| !p.user.is_empty() && p.valid())
                .ok_or("invalid")?;
            serde_json::json!(["proxy-v1", profile.id, cfg.identity()]).to_string()
        } else {
            if profile.auth != "password" || !profile.key_path.is_empty() {
                return Err("invalid".into());
            }
            profile.credential_ref()
        };
        self.secret(id, op).await
    }

    pub(crate) async fn ai_secret(&self, key: &str, op: SecretOp) -> Result<Option<String>> {
        if uuid::Uuid::parse_str(key).is_err() {
            return Err("invalid".into());
        }
        self.secret(format!("ai-provider-v1:{key}"), op).await
    }

    async fn secret(&self, id: String, op: SecretOp) -> Result<Option<String>> {
        let service = self.credential_service.clone();
        // Native loopback tests exercise credential lookup without writing to the user's vault.
        #[cfg(debug_assertions)]
        if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
            use std::{
                collections::HashMap,
                sync::{Mutex, OnceLock},
            };
            static SECRETS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
            let mut secrets = SECRETS
                .get_or_init(Default::default)
                .lock()
                .map_err(|_| "vault")?;
            let id = format!("{service}:{id}");
            return Ok(match op {
                SecretOp::Read => secrets.get(&id).cloned(),
                SecretOp::Save(secret) => {
                    secrets.insert(id, secret);
                    None
                }
                SecretOp::Delete => {
                    secrets.remove(&id);
                    None
                }
                SecretOp::SaveIfAbsent(secret) => match secrets.entry(id) {
                    std::collections::hash_map::Entry::Occupied(_) => Some(String::new()),
                    std::collections::hash_map::Entry::Vacant(entry) => {
                        entry.insert(secret);
                        None
                    }
                },
                SecretOp::DeleteIfEqual(secret) => {
                    if secrets.get(&id).is_some_and(|value| value == &secret) {
                        secrets.remove(&id);
                    }
                    None
                }
            });
        }
        tokio::task::spawn_blocking(move || {
            static VAULT: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _guard = VAULT.lock().map_err(|_| "vault")?;
            let entry = keyring::Entry::new(&service, &id).map_err(|_| "vault")?;
            let result = match op {
                SecretOp::Read => entry.get_password().map(Some),
                SecretOp::Save(s) => entry
                    .set_password(&zeroize::Zeroizing::new(s))
                    .map(|_| None),
                SecretOp::Delete => entry.delete_credential().map(|_| None),
                SecretOp::SaveIfAbsent(s) => {
                    let secret = zeroize::Zeroizing::new(s);
                    match entry.get_password() {
                        Ok(existing) => {
                            drop(zeroize::Zeroizing::new(existing));
                            Ok(Some(String::new()))
                        }
                        Err(keyring::Error::NoEntry) => entry.set_password(&secret).map(|_| None),
                        Err(e) => Err(e),
                    }
                }
                SecretOp::DeleteIfEqual(s) => {
                    let expected = zeroize::Zeroizing::new(s);
                    match entry.get_password() {
                        Ok(existing) => {
                            let existing = zeroize::Zeroizing::new(existing);
                            if *existing == *expected {
                                entry.delete_credential().map(|_| None)
                            } else {
                                Ok(None)
                            }
                        }
                        Err(e) => Err(e),
                    }
                }
            };
            match result {
                Ok(v) => Ok(v),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(_) => Err("vault".into()),
            }
        })
        .await
        .map_err(|_| "vault")?
    }
}
pub enum SecretOp {
    Read,
    Save(String),
    Delete,
    SaveIfAbsent(String),
    DeleteIfEqual(String),
}

#[tauri::command]
pub async fn profiles(s: tauri::State<'_, Storage>) -> Result<Vec<Profile>> {
    list(&s).await
}
#[tauri::command]
pub async fn save_profile(
    s: tauri::State<'_, Storage>,
    mut profile: Profile,
    expected: Option<Profile>,
    new_only: Option<bool>,
) -> Result {
    if let Some(proxy) = &profile.proxy {
        if !proxy.valid() || crate::proxy::address(&profile.host).is_err() {
            return Err("proxyProtocol".into());
        }
        // Older versions ignore the proxy field. They must require explicit
        // review rather than silently opening a direct connection.
        profile.blocked = true;
    }
    if profile.meta.as_ref().is_some_and(|m| !m.valid())
        || profile.id.is_empty()
        || profile.name.trim().is_empty()
        || profile.host.trim().is_empty()
        || profile.port == 0
        || (profile.auth == "agent" && (profile.remember || !profile.key_path.is_empty()))
    {
        return Err("invalid".into());
    }
    let mut tx =
        s.db.begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
    let row: Option<String> = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
        .bind(&profile.id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    let old: Option<Profile> = row
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| "storage")?;
    if (expected.is_some() && expected != old) || (new_only == Some(true) && old.is_some()) {
        return Err("stale".into());
    }
    if !profile.jump_id.is_empty() && old.as_ref().is_none_or(|p| p.jump_id != profile.jump_id) {
        let rows: Vec<String> = sqlx::query_scalar("SELECT body FROM profiles")
            .fetch_all(&mut *tx)
            .await
            .map_err(|_| "storage")?;
        let profiles = rows
            .iter()
            .map(|body| serde_json::from_str(body).map_err(|_| "storage"))
            .collect::<std::result::Result<Vec<Profile>, _>>()?;
        crate::ssh_route::resolve(&profile, &profiles)?;
    }
    let body = serde_json::to_string(&profile).map_err(|_| "invalid")?;
    sqlx::query("INSERT INTO profiles(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,rev=rev+1")
        .bind(&profile.id).bind(body).execute(&mut *tx).await.map_err(|_|"storage")?;
    if old.is_none() {
        crate::journal::initialize_saved_history(&mut tx, &profile)
            .await
            .map_err(|_| "storage")?;
    }
    if let Some(prev) = old {
        if prev.remember && (!profile.remember || profile.credential_ref() != prev.credential_ref())
        {
            s.vault(&prev, SecretOp::Delete).await?;
        }
        if prev.proxy.as_ref().is_some_and(|p| p.remember)
            && (!prev.same_proxy(&profile) || !profile.proxy.as_ref().is_some_and(|p| p.remember))
        {
            s.proxy_vault(&prev, SecretOp::Delete).await?;
        }
    }
    tx.commit().await.map_err(|_| "storage".into())
}
#[tauri::command]
pub async fn remove_profile(
    s: tauri::State<'_, Storage>,
    id: String,
    expected: Option<Profile>,
) -> Result {
    crate::library::recycle(&s, &id, expected.as_ref()).await
}
#[derive(Deserialize, Serialize)]
pub struct Settings {
    pub font: u8,
    pub sidebar: bool,
}
#[tauri::command]
pub async fn settings(s: tauri::State<'_, Storage>) -> Result<Option<Settings>> {
    let row: Option<(u8, bool)> = sqlx::query_as("SELECT font,sidebar FROM settings WHERE id=1")
        .fetch_optional(&s.db)
        .await
        .map_err(|_| "storage")?;
    Ok(row.map(|(font, sidebar)| Settings {
        font: font.clamp(11, 26),
        sidebar,
    }))
}

#[tauri::command]
pub async fn terminal_preferences(s: tauri::State<'_, Storage>) -> Result<Option<String>> {
    sqlx::query_scalar("SELECT body FROM terminal_preferences WHERE id=1")
        .fetch_optional(&s.db)
        .await
        .map_err(|_| "storage".into())
}

async fn write_tab_close_confirmation(db: &SqlitePool, enabled: bool) -> Result {
    // Merge inside a write transaction so a confirmation never replaces other preferences.
    let mut tx = db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let raw: Option<String> =
        sqlx::query_scalar("SELECT body FROM terminal_preferences WHERE id=1")
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    let mut prefs: serde_json::Map<String, serde_json::Value> = match raw {
        Some(body) => serde_json::from_str(&body).map_err(|_| "preference")?,
        None => serde_json::Map::new(),
    };
    prefs.insert("confirmTabClose".into(), serde_json::Value::Bool(enabled));
    let body = serde_json::to_string(&prefs).map_err(|_| "preference")?;
    if body.len() > 8192 {
        return Err("preference".into());
    }
    sqlx::query("INSERT INTO terminal_preferences(id,body) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
        .bind(body).execute(&mut *tx).await.map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage".into())
}

#[tauri::command]
pub async fn set_tab_close_confirmation(s: tauri::State<'_, Storage>, enabled: bool) -> Result {
    write_tab_close_confirmation(&s.db, enabled).await
}

#[tauri::command]
pub async fn save_settings(
    app: tauri::AppHandle,
    s: tauri::State<'_, Storage>,
    settings: Settings,
    terminal: Option<String>,
) -> Result {
    let mut tx = s.db.begin().await.map_err(|_| "storage")?;
    if let Some(body) = &terminal {
        if body.len() > 8192
            || !matches!(
                serde_json::from_str::<serde_json::Value>(body),
                Ok(serde_json::Value::Object(_))
            )
        {
            return Err("preference".into());
        }
        sqlx::query("INSERT INTO terminal_preferences(id,body) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
            .bind(body).execute(&mut *tx).await.map_err(|_|"storage")?;
    }
    sqlx::query("INSERT INTO settings(id,font,sidebar) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET font=excluded.font,sidebar=excluded.sidebar")
        .bind(settings.font.clamp(11,26)).bind(settings.sidebar).execute(&mut *tx).await.map_err(|_|"storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    if let Some(body) = terminal {
        crate::locale::apply(&app, &body);
        if let Some(placement) = app.try_state::<crate::placement::Placement>() {
            placement.preferences(&app, &body);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn independent_profiles_have_unique_persisted_credential_namespaces() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let mut a = Storage::new(first.path()).await.unwrap();
        let mut b = Storage::new(second.path()).await.unwrap();
        assert_eq!(a.credential_service, "TideTerm");
        a.isolate_credentials().await.unwrap();
        b.isolate_credentials().await.unwrap();
        assert_ne!(a.credential_service, b.credential_service);
        let namespace = a.credential_service.clone();
        a.db.close().await;
        let mut reopened = Storage::new(first.path()).await.unwrap();
        reopened.isolate_credentials().await.unwrap();
        assert_eq!(reopened.credential_service, namespace);
        reopened.db.close().await;
        b.db.close().await;
    }
    #[tokio::test]
    async fn tab_close_confirmation_merges_without_replacing_preferences_or_settings() {
        let dir = tempfile::tempdir().unwrap();
        let store = Storage::new(dir.path()).await.unwrap();
        write_tab_close_confirmation(&store.db, false)
            .await
            .unwrap();
        let stored = || {
            sqlx::query_scalar::<_, String>("SELECT body FROM terminal_preferences WHERE id=1")
                .fetch_one(&store.db)
        };
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&stored().await.unwrap()).unwrap(),
            serde_json::json!({"confirmTabClose":false})
        );
        let original =
            serde_json::json!({"theme":"forest","opacity":65,"futureField":{"keep":true}});
        sqlx::query("UPDATE terminal_preferences SET body=? WHERE id=1")
            .bind(original.to_string())
            .execute(&store.db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO settings VALUES(1,19,0)")
            .execute(&store.db)
            .await
            .unwrap();
        write_tab_close_confirmation(&store.db, false)
            .await
            .unwrap();
        let mut expected = original.clone();
        expected["confirmTabClose"] = serde_json::Value::Bool(false);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&stored().await.unwrap()).unwrap(),
            expected
        );
        let settings: (u8, bool) = sqlx::query_as("SELECT font,sidebar FROM settings WHERE id=1")
            .fetch_one(&store.db)
            .await
            .unwrap();
        assert_eq!(settings, (19, false));
        write_tab_close_confirmation(&store.db, true).await.unwrap();
        expected["confirmTabClose"] = serde_json::Value::Bool(true);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&stored().await.unwrap()).unwrap(),
            expected
        );
        sqlx::query("UPDATE terminal_preferences SET body='invalid' WHERE id=1")
            .execute(&store.db)
            .await
            .unwrap();
        assert!(write_tab_close_confirmation(&store.db, false)
            .await
            .is_err());
        assert_eq!(stored().await.unwrap(), "invalid");
    }
    #[tokio::test]
    async fn host_change_is_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let store = Storage::new(dir.path()).await.unwrap();
        assert!(!store
            .verify_pin("example.test", 2222, "a", false)
            .await
            .unwrap());
        assert!(store
            .verify_pin("example.test", 2222, "a", true)
            .await
            .unwrap());
        assert!(store
            .verify_pin("EXAMPLE.test", 2222, "b", true)
            .await
            .is_err());
        assert!(store
            .verify_pin("example.test", 2222, "a", false)
            .await
            .unwrap());
        store.db.close().await;
    }
}
