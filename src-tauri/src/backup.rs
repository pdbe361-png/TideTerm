use crate::{
    organizer::{short, Detail, Item},
    session::Result,
    snippets::Snippet,
    storage::{Profile, Settings, Storage},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, Transaction};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};
use tauri::State;
use tokio::{fs, io::AsyncWriteExt};
use uuid::Uuid;

const FORMAT: &str = "TideTerm/config-1";
const EXTENDED: &str = "TideTerm/config-2";
const MAX: usize = crate::secure::MAX_PLAINTEXT;
const MAX_WORKSPACE: usize = 2 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Backup {
    pub(crate) format: String,
    pub(crate) profiles: Vec<Profile>,
    pub(crate) items: Vec<Item>,
    pub(crate) snippets: Vec<Snippet>,
    pub(crate) settings: Option<Settings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) terminal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) workspace: Option<String>,
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    stamp: String,
    #[serde(skip)]
    additions: Vec<String>,
    #[serde(skip)]
    previous: Vec<String>,
    profiles: usize,
    updated_profiles: usize,
    items: usize,
    snippets: usize,
    settings: bool,
    skipped: usize,
    code: usize,
    targets: Vec<String>,
}
fn storage(_: sqlx::Error) -> String {
    "storage".into()
}
fn invalid(_: serde_json::Error) -> String {
    "format".into()
}

pub(crate) async fn snapshot_from(
    tx: &mut Transaction<'_, Sqlite>,
    include_code: bool,
    extended: bool,
) -> Result<Backup> {
    let raw: Vec<String> = sqlx::query_scalar("SELECT body FROM profiles ORDER BY rowid")
        .fetch_all(&mut **tx)
        .await
        .map_err(storage)?;
    let mut profiles = Vec::new();
    for body in raw {
        let mut p: Profile = serde_json::from_str(&body).map_err(invalid)?;
        p.key_path.clear();
        p.remember = false;
        if let Some(proxy) = &mut p.proxy {
            proxy.remember = false;
            p.blocked = true;
        }
        profiles.push(p)
    }
    let raw: Vec<String> = sqlx::query_scalar("SELECT body FROM organizer ORDER BY rowid")
        .fetch_all(&mut **tx)
        .await
        .map_err(storage)?;
    let mut items = Vec::new();
    for body in raw {
        let mut item: Item = serde_json::from_str(&body).map_err(invalid)?;
        if matches!(item.detail, Detail::Script { .. }) && !include_code {
            continue;
        }
        if let Detail::Plugin { enabled, .. } = &mut item.detail {
            *enabled = false
        }
        item.rev = 1;
        items.push(item)
    }
    let mut snippets = vec![];
    if include_code {
        snippets = crate::snippets::list(&mut **tx).await.map_err(storage)?;
    }
    let prefs: Option<(u8, bool)> = sqlx::query_as("SELECT font,sidebar FROM settings WHERE id=1")
        .fetch_optional(&mut **tx)
        .await
        .map_err(storage)?;
    let (terminal, workspace) = if extended {
        let terminal = sqlx::query_scalar("SELECT body FROM terminal_preferences WHERE id=1")
            .fetch_optional(&mut **tx)
            .await
            .map_err(storage)?;
        let workspace = sqlx::query_scalar("SELECT body FROM workspace_preferences WHERE id=1")
            .fetch_optional(&mut **tx)
            .await
            .map_err(storage)?;
        (terminal, workspace)
    } else {
        (None, None)
    };
    Ok(Backup {
        format: if extended { EXTENDED } else { FORMAT }.to_string(),
        profiles,
        items,
        snippets,
        settings: prefs.map(|(font, sidebar)| Settings { font, sidebar }),
        terminal,
        workspace,
    })
}

async fn snapshot(db: &Storage, include_code: bool, extended: bool) -> Result<Backup> {
    let mut tx = db.db.begin().await.map_err(storage)?;
    let data = snapshot_from(&mut tx, include_code, extended).await?;
    tx.commit().await.map_err(storage)?;
    Ok(data)
}

async fn destination(encrypted: bool) -> Option<PathBuf> {
    let extension = if encrypted { "tidebackup" } else { "json" };
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        return Some(PathBuf::from(dir).join(format!("fixture-backup.{extension}")));
    }
    let name = format!("TideTerm-{}.{extension}", &Uuid::new_v4().to_string()[..8]);
    rfd::AsyncFileDialog::new()
        .set_title(crate::locale::text("另存为新备份", "Save new backup"))
        .add_filter(
            if encrypted {
                crate::locale::text("TideTerm 加密备份", "TideTerm encrypted backup")
            } else {
                "JSON"
            },
            &[extension],
        )
        .set_file_name(name)
        .save_file()
        .await
        .map(|f| f.path().to_path_buf())
}
async fn publish(path: PathBuf, bytes: &[u8], encrypted: bool) -> Result {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(if encrypted { "tidebackup" } else { "json" }))
    {
        return Err("extension".into());
    }
    publish_bytes(path, bytes).await
}
async fn publish_bytes(path: PathBuf, bytes: &[u8]) -> Result {
    let tmp = path.with_file_name(format!(".tideterm-{}.part", Uuid::new_v4()));
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .await
        .map_err(|_| "write")?;
    let result = async {
        out.write_all(bytes).await.map_err(|_| "write")?;
        out.sync_all().await.map_err(|_| "write")?;
        drop(out);
        // Publish without overwriting an existing file, even in a race.
        fs::hard_link(&tmp, path).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "exists".into()
            } else {
                "write".into()
            }
        })
    }
    .await;
    fs::remove_file(tmp).await.map_err(|_| "cleanup")?;
    result
}

#[tauri::command]
pub async fn export_backup(
    s: State<'_, Storage>,
    include_code: bool,
    password: Option<String>,
    extended: Option<bool>,
) -> Result<Option<usize>> {
    let encrypted = password.is_some();
    let Some(dest) = destination(encrypted).await else {
        return Ok(None);
    };
    let data = snapshot(&s, include_code, encrypted || extended.unwrap_or_default()).await?;
    let count = data.profiles.len();
    let mut bytes = serde_json::to_vec_pretty(&data).map_err(invalid)?;
    if bytes.len() > MAX {
        return Err("large".into());
    }
    if let Some(secret) = password {
        bytes = crate::secure::encrypt(bytes, secret).await?;
    }
    publish(dest, &bytes, encrypted).await?;
    Ok(Some(count))
}
pub(crate) fn check_profile(p: &Profile) -> bool {
    p.meta.as_ref().is_none_or(|m| m.valid())
        && Uuid::parse_str(&p.id).is_ok()
        && short(&p.name, 256)
        && short(&p.host, 255)
        && !p
            .host
            .contains(|c: char| c.is_whitespace() || "/\\@".contains(c))
        && p.port > 0
        && (p.user.is_empty() || short(&p.user, 256))
        && (p.group.is_empty() || short(&p.group, 512))
        && matches!(
            p.auth.as_str(),
            "key" | "password" | "interactive" | "agent"
        )
        && !p.remember
        && p.proxy.as_ref().is_none_or(|proxy| {
            p.blocked && !proxy.remember && proxy.valid() && crate::proxy::address(&p.host).is_ok()
        })
        && p.key_path.is_empty()
        && (p.jump_id.is_empty() || (p.id != p.jump_id && Uuid::parse_str(&p.jump_id).is_ok()))
}

fn stamp_previous(report: &mut Report, id: &str, value: &str) {
    report
        .previous
        .push(format!("{id}:{:x}", Sha256::digest(value.as_bytes())));
}

// The table names are internal constants; content travels as bound parameters.
async fn merge_preference(
    tx: &mut Transaction<'_, Sqlite>,
    report: &mut Report,
    table: &str,
    value: String,
    replace: bool,
) -> Result {
    let existing: Option<String> =
        sqlx::query_scalar(&format!("SELECT body FROM {table} WHERE id=1"))
            .fetch_optional(&mut **tx)
            .await
            .map_err(storage)?;
    if let Some(old) = existing {
        if !replace || old == value {
            report.skipped += 1;
            return Ok(());
        }
        stamp_previous(report, table, &old);
        sqlx::query(&format!("UPDATE {table} SET body=? WHERE id=1"))
            .bind(value)
            .execute(&mut **tx)
            .await
            .map_err(storage)?;
    } else {
        sqlx::query(&format!("INSERT INTO {table}(id,body) VALUES(1,?)"))
            .bind(value)
            .execute(&mut **tx)
            .await
            .map_err(storage)?;
        report.additions.push(table.into());
    }
    report.settings = true;
    Ok(())
}

pub(crate) async fn merge(
    tx: &mut Transaction<'_, Sqlite>,
    data: Backup,
    code: bool,
    replace: bool,
) -> Result<Report> {
    let mut report = Report::default();
    let mut seen = HashSet::new();
    let current: Vec<String> = sqlx::query_scalar("SELECT body FROM profiles")
        .fetch_all(&mut **tx)
        .await
        .map_err(storage)?;
    let mut existing = HashMap::new();
    for row in current {
        let p: Profile = serde_json::from_str(&row).map_err(invalid)?;
        existing.insert(p.id.clone(), p);
    }
    for profile in data.profiles {
        if !check_profile(&profile) || !seen.insert(profile.id.clone()) {
            return Err("format".into());
        }
        if let Some(prev) = existing.get(&profile.id) {
            if (
                prev.host.as_str(),
                prev.port,
                prev.user.as_str(),
                prev.jump_id.as_str(),
            ) != (
                profile.host.as_str(),
                profile.port,
                profile.user.as_str(),
                profile.jump_id.as_str(),
            ) || !prev.same_proxy(&profile)
            {
                return Err("collision".into());
            }
            if replace {
                // Restore catalog metadata. Login identity, credential bindings
                // and connection policy remain attached to the saved ID.
                let mut edited = prev.clone();
                edited.name = profile.name;
                edited.group = profile.group;
                edited.favorite = profile.favorite;
                let environment = prev
                    .meta
                    .as_ref()
                    .map(|m| m.env.clone())
                    .unwrap_or_default();
                edited.meta = profile.meta;
                if !environment.is_empty() || edited.meta.is_some() {
                    edited.meta.get_or_insert_with(Default::default).env = environment;
                }
                if &edited != prev {
                    stamp_previous(
                        &mut report,
                        &edited.id,
                        &serde_json::to_string(prev).map_err(invalid)?,
                    );
                    sqlx::query("UPDATE profiles SET body=?,rev=rev+1 WHERE id=?")
                        .bind(serde_json::to_string(&edited).map_err(invalid)?)
                        .bind(&edited.id)
                        .execute(&mut **tx)
                        .await
                        .map_err(storage)?;
                    report.updated_profiles += 1;
                    report.targets.push(format!(
                        "{} · {} · {}@{}:{}",
                        crate::locale::text("恢复资料", "Restore details"),
                        edited.name,
                        edited.user,
                        edited.host,
                        edited.port
                    ));
                    continue;
                }
            }
            report.skipped += 1;
            continue;
        }
        sqlx::query("INSERT INTO profiles(id,body) VALUES(?,?)")
            .bind(&profile.id)
            .bind(serde_json::to_string(&profile).map_err(invalid)?)
            .execute(&mut **tx)
            .await
            .map_err(storage)?;
        report.additions.push(format!("p:{}", profile.id));
        report.profiles += 1;
        report.targets.push(format!(
            "{} · {}@{}:{}",
            profile.name, profile.user, profile.host, profile.port
        ));
    }
    seen.clear();
    for mut item in data.items {
        item.validate()?;
        if let Detail::Plugin { enabled, .. } = &mut item.detail {
            *enabled = false
        }
        if !seen.insert(item.id.clone()) {
            return Err("format".into());
        }
        if matches!(item.detail, Detail::Script { .. }) {
            report.code += 1;
            if !code {
                report.skipped += 1;
                continue;
            }
        }
        item.rev = 1;
        let table = if crate::organizer::extended(&item) {
            "plugin_extensions"
        } else {
            "organizer"
        };
        let other = if table == "organizer" {
            "plugin_extensions"
        } else {
            "organizer"
        };
        let added = sqlx::query(&format!("INSERT OR IGNORE INTO {table}(id,rev,body) SELECT ?,1,? WHERE NOT EXISTS(SELECT 1 FROM {other} WHERE id=?)"))
            .bind(&item.id)
            .bind(serde_json::to_string(&item).map_err(invalid)?)
            .bind(&item.id)
            .execute(&mut **tx)
            .await
            .map_err(storage)?
            .rows_affected();
        if added == 1 {
            report.additions.push(format!("i:{}", item.id));
            report.items += 1
        } else {
            report.skipped += 1
        }
    }
    seen.clear();
    for item in data.snippets {
        report.code += 1;
        if !code {
            report.skipped += 1;
            continue;
        }
        if !item.valid() || !seen.insert(item.id.clone()) {
            return Err("format".into());
        }
        let added = sqlx::query(
            "INSERT OR IGNORE INTO snippets(id,name,body,category,star,rank) VALUES(?,?,?,?,?,?)",
        )
        .bind(&item.id)
        .bind(item.name)
        .bind(item.body)
        .bind(item.category)
        .bind(item.star)
        .bind(item.rank)
        .execute(&mut **tx)
        .await
        .map_err(storage)?
        .rows_affected();
        if added == 1 {
            report.additions.push(format!("s:{}", item.id));
            report.snippets += 1
        } else {
            report.skipped += 1
        }
    }
    if let Some(prefs) = data.settings {
        if !(11..=26).contains(&prefs.font) {
            return Err("format".into());
        }
        let current: Option<(u8, bool)> =
            sqlx::query_as("SELECT font,sidebar FROM settings WHERE id=1")
                .fetch_optional(&mut **tx)
                .await
                .map_err(storage)?;
        if current.is_none() {
            sqlx::query("INSERT INTO settings(id,font,sidebar) VALUES(1,?,?)")
                .bind(prefs.font)
                .bind(prefs.sidebar)
                .execute(&mut **tx)
                .await
                .map_err(storage)?;
            report.settings = true;
            report.additions.push("settings".into());
        } else if replace && current != Some((prefs.font, prefs.sidebar)) {
            stamp_previous(
                &mut report,
                "settings",
                &serde_json::to_string(&current).map_err(invalid)?,
            );
            sqlx::query("UPDATE settings SET font=?,sidebar=? WHERE id=1")
                .bind(prefs.font)
                .bind(prefs.sidebar)
                .execute(&mut **tx)
                .await
                .map_err(storage)?;
            report.settings = true;
        } else {
            report.skipped += 1;
        }
    }
    if let Some(body) = data.terminal {
        if body.len() > 8192
            || !matches!(
                serde_json::from_str::<serde_json::Value>(&body),
                Ok(serde_json::Value::Object(_))
            )
        {
            return Err("format".into());
        }
        merge_preference(tx, &mut report, "terminal_preferences", body, replace).await?;
    }
    if let Some(body) = data.workspace {
        if body.len() > MAX_WORKSPACE {
            return Err("format".into());
        }
        let model: crate::workspace::WorkspaceState =
            serde_json::from_str(&body).map_err(invalid)?;
        if !model.valid_backup() {
            return Err("format".into());
        }
        merge_preference(tx, &mut report, "workspace_preferences", body, replace).await?;
    }
    Ok(report)
}
async fn restore(
    s: &Storage,
    text: &str,
    include_code: bool,
    replace: bool,
    apply: bool,
    stamp: Option<&str>,
) -> Result<Report> {
    if text.len() > MAX {
        return Err("large".into());
    }
    let data: Backup =
        serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(invalid)?;
    if !matches!(data.format.as_str(), FORMAT | EXTENDED)
        || (data.format == FORMAT && (data.terminal.is_some() || data.workspace.is_some()))
    {
        return Err("format".into());
    }
    let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await.map_err(storage)?;
    let mut report = merge(&mut tx, data, include_code, replace).await?;
    // Only commit the exact set of insertions that was shown during preview.
    let mut digest = Sha256::new();
    digest.update(text.as_bytes());
    digest.update([
        u8::from(include_code),
        u8::from(report.settings),
        u8::from(replace),
    ]);
    for id in &report.additions {
        digest.update(id.as_bytes());
    }
    for prior in &report.previous {
        digest.update(prior.as_bytes());
    }
    report.stamp = format!("{:x}", digest.finalize());
    if apply {
        if stamp != Some(report.stamp.as_str()) {
            return Err("stale".into());
        }
        tx.commit().await.map_err(storage)?
    } else {
        tx.rollback().await.map_err(storage)?
    }
    Ok(report)
}
#[tauri::command]
pub async fn restore_backup(
    s: State<'_, Storage>,
    text: String,
    include_code: bool,
    apply: bool,
    stamp: Option<String>,
    password: Option<String>,
    replace_existing: Option<bool>,
) -> Result<Report> {
    let replace = replace_existing.unwrap_or_default();
    if let Some(password) = password {
        let decoded = crate::secure::decrypt(&text, password).await?;
        let json = std::str::from_utf8(&decoded).map_err(|_| "format")?;
        restore(&s, json, include_code, replace, apply, stamp.as_deref()).await
    } else {
        restore(&s, &text, include_code, replace, apply, stamp.as_deref()).await
    }
}

pub struct Safety {
    pub base: PathBuf,
    pub isolated: bool,
}
#[derive(Debug, PartialEq, Eq)]
enum CheckFailure {
    Invalid,
    NeedsRecovery,
    Unavailable,
}
impl From<sqlx::Error> for CheckFailure {
    fn from(error: sqlx::Error) -> Self {
        if let sqlx::Error::Database(db) = &error {
            let extended = db.code().and_then(|code| code.parse::<i32>().ok());
            // SQLITE_READONLY_RECOVERY and SQLITE_READONLY_ROLLBACK mean that
            // SQLite needs a writable handle to recover its own journal.
            if matches!(extended, Some(264 | 776)) {
                return Self::NeedsRecovery;
            }
            // SQLite extended result codes include the primary code in the low byte.
            let primary = extended.map(|code| code & 0xff);
            return match primary {
                Some(1 | 11 | 26) => Self::Invalid, // schema, corrupt, or not a database
                _ => Self::Unavailable,
            };
        }
        match error {
            sqlx::Error::ColumnNotFound(_) | sqlx::Error::ColumnDecode { .. } => Self::Invalid,
            _ => Self::Unavailable,
        }
    }
}
async fn verify_database(
    file: &std::path::Path,
    read_only: bool,
) -> std::result::Result<(), CheckFailure> {
    use sqlx::{
        sqlite::{SqliteConnectOptions, SqliteConnection},
        Connection,
    };
    let options = SqliteConnectOptions::new()
        .filename(file)
        .read_only(read_only)
        .create_if_missing(false)
        .busy_timeout(std::time::Duration::from_secs(5));
    let mut conn = SqliteConnection::connect_with(&options).await?;
    let status: String = sqlx::query_scalar("PRAGMA quick_check(1)")
        .fetch_one(&mut conn)
        .await?;
    if status != "ok" {
        return Err(CheckFailure::Invalid);
    }
    let profiles: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='profiles')",
    )
    .fetch_one(&mut conn)
    .await?;
    if profiles {
        let rows: Vec<(String, String)> = sqlx::query_as("SELECT id,body FROM profiles")
            .fetch_all(&mut conn)
            .await?;
        for (id, body) in rows {
            let p: Profile = serde_json::from_str(&body).map_err(|_| CheckFailure::Invalid)?;
            if p.id != id {
                return Err(CheckFailure::Invalid);
            }
        }
    }
    Ok(())
}
async fn check_database(file: &std::path::Path) -> Result {
    verify_database(file, true)
        .await
        .map_err(|_| "storage".into())
}
async fn verify_startup_database(file: &std::path::Path) -> std::result::Result<(), CheckFailure> {
    match verify_database(file, true).await {
        // SQLite takes its normal database locks and safely rolls back the
        // interrupted transaction when the existing file can be opened for writing.
        Err(CheckFailure::NeedsRecovery) => verify_database(file, false).await,
        result => result,
    }
}
impl Safety {
    pub async fn start(base: PathBuf) -> std::io::Result<Self> {
        let file = base.join("tideterm.db");
        let isolated = if fs::try_exists(&file).await? {
            match verify_startup_database(&file).await {
                Ok(()) => false,
                Err(CheckFailure::Invalid) => true,
                Err(CheckFailure::Unavailable | CheckFailure::NeedsRecovery) => {
                    return Err(std::io::Error::other("Database temporarily unavailable"))
                }
            }
        } else {
            false
        };
        let state = Self { base, isolated };
        if isolated {
            let recovery = state.active();
            fs::create_dir_all(&recovery).await?;
            let secondary = recovery.join("tideterm.db");
            if fs::try_exists(&secondary).await?
                && verify_startup_database(&secondary).await.is_err()
            {
                return Err(std::io::Error::other("Recovery database unavailable"));
            }
        }
        Ok(state)
    }
    pub fn active(&self) -> PathBuf {
        if self.isolated {
            self.base.join("recovery")
        } else {
            self.base.clone()
        }
    }
}

#[cfg(test)]
#[tokio::test]
async fn t162_locked_database_is_not_corruption() {
    let dir = tempfile::tempdir().unwrap();
    let store = Storage::new(dir.path()).await.unwrap();
    let lock = store.db.begin_with("BEGIN EXCLUSIVE").await.unwrap();
    let result = Safety::start(dir.path().to_owned()).await;
    assert!(result.is_err());
    assert!(!dir.path().join("recovery").exists());
    lock.rollback().await.unwrap();
    assert!(!Safety::start(dir.path().to_owned()).await.unwrap().isolated);
}
#[derive(Serialize)]
pub struct SnapshotList {
    isolated: bool,
    keys: Vec<String>,
    automatic: Vec<String>,
    #[serde(rename = "automaticEnabled")]
    automatic_enabled: bool,
    report: Option<Report>,
}
fn snapshot_key(key: &str) -> bool {
    key.len() == 50
        && key.as_bytes().get(13) == Some(&b'-')
        && key.as_bytes()[..13].iter().all(u8::is_ascii_digit)
        && key.get(14..).is_some_and(|id| Uuid::parse_str(id).is_ok())
}
async fn list_keys(folder: &std::path::Path) -> Result<Vec<String>> {
    let mut entries = fs::read_dir(folder).await.map_err(|_| "storage")?;
    let mut keys = Vec::new();
    while let Some(entry) = entries.next_entry().await.map_err(|_| "storage")? {
        if !entry.file_type().await.map_err(|_| "storage")?.is_file() {
            continue;
        }
        if let Some(key) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.strip_suffix(".bin"))
            .filter(|s| snapshot_key(s))
        {
            keys.push(key.to_owned());
        }
    }
    keys.sort_unstable_by(|a, b| b.cmp(a));
    Ok(keys)
}

pub async fn init(db: &sqlx::SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS automatic_backup(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, version TEXT NOT NULL, day INTEGER NOT NULL)").execute(db).await?;
    sqlx::query("INSERT OR IGNORE INTO automatic_backup VALUES(1,1,'',-1)")
        .execute(db)
        .await?;
    Ok(())
}

pub(crate) async fn write_snapshot(folder: &std::path::Path, data: Backup) -> Result<String> {
    fs::create_dir_all(folder).await.map_err(storage_io)?;
    let plain = zeroize::Zeroizing::new(serde_json::to_vec(&data).map_err(invalid)?);
    if plain.len() > MAX {
        return Err("large".into());
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "clock")?
        .as_millis();
    let key = format!("{ts:013}-{}", Uuid::new_v4());
    let bytes = crate::protection::seal(&format!("config-v1:{key}"), &plain).map_err(storage)?;
    publish_bytes(folder.join(format!("{key}.bin")), &bytes).await?;
    Ok(key)
}
fn storage_io(_: std::io::Error) -> String {
    "storage".into()
}

pub(crate) async fn prune(folder: &std::path::Path, count: usize) -> Result<Vec<String>> {
    let mut keys = list_keys(folder).await?;
    if keys.len() > count {
        for key in keys.drain(count..) {
            if let Err(e) = fs::remove_file(folder.join(format!("{key}.bin"))).await {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err("cleanup".into());
                }
            }
        }
    }
    Ok(keys)
}

// The version/UTC-day marker is committed only after writing the protected
// snapshot. A database write transaction serializes competing windows.
pub async fn automatic_snapshot(store: &Storage, base: &std::path::Path) -> Result<bool> {
    let day = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "clock")?
        .as_secs()
        / 86400;
    let day = i64::try_from(day).map_err(|_| "clock")?;
    let version = env!("CARGO_PKG_VERSION");
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(storage)?;
    let (enabled, previous, previous_day): (bool, String, i64) =
        sqlx::query_as("SELECT enabled,version,day FROM automatic_backup WHERE id=1")
            .fetch_one(&mut *tx)
            .await
            .map_err(storage)?;
    if !enabled || (previous == version && previous_day >= day) {
        tx.rollback().await.map_err(storage)?;
        return Ok(false);
    }
    let snapshot = snapshot_from(&mut tx, false, true).await?;
    if snapshot.profiles.is_empty()
        && snapshot.items.is_empty()
        && snapshot.settings.is_none()
        && snapshot.terminal.is_none()
        && snapshot.workspace.is_none()
    {
        tx.rollback().await.map_err(storage)?;
        return Ok(false);
    }
    let folder = base.join("automatic-snapshots");
    write_snapshot(&folder, snapshot).await?;
    sqlx::query("UPDATE automatic_backup SET version=?,day=? WHERE id=1")
        .bind(version)
        .bind(day)
        .execute(&mut *tx)
        .await
        .map_err(storage)?;
    tx.commit().await.map_err(storage)?;
    prune(&folder, 7).await?;
    Ok(true)
}
#[tauri::command]
pub fn isolated_storage(safety: State<'_, Safety>) -> bool {
    safety.isolated
}

pub async fn create_manual_snapshot(store: &Storage, safety: &Safety) -> Result<String> {
    check_database(&safety.active().join("tideterm.db")).await?;
    let folder = safety.base.join("snapshots");
    let key = write_snapshot(&folder, snapshot(store, false, true).await?).await?;
    prune(&folder, 5).await?;
    Ok(key)
}

#[tauri::command]
pub async fn config_snapshots(
    s: State<'_, Storage>,
    safety: State<'_, Safety>,
    op: String,
    key: Option<String>,
    stamp: Option<String>,
    automatic: Option<bool>,
    replace_existing: Option<bool>,
) -> Result<SnapshotList> {
    let folder = safety.base.join("snapshots");
    let auto_folder = safety.base.join("automatic-snapshots");
    fs::create_dir_all(&folder).await.map_err(|_| "storage")?;
    fs::create_dir_all(&auto_folder)
        .await
        .map_err(|_| "storage")?;
    let mut report = None;
    match op.as_str() {
        "check" => check_database(&safety.active().join("tideterm.db")).await?,
        "list" => {}
        "auto-on" | "auto-off" => {
            if safety.isolated {
                return Err("storage".into());
            }
            sqlx::query("UPDATE automatic_backup SET enabled=? WHERE id=1")
                .bind(op == "auto-on")
                .execute(&s.db)
                .await
                .map_err(storage)?;
            if op == "auto-on" {
                automatic_snapshot(&s, &safety.base).await?;
            }
        }
        "create" => {
            create_manual_snapshot(&s, &safety).await?;
        }
        "preview" | "apply" => {
            let key = key.filter(|k| snapshot_key(k)).ok_or("invalid")?;
            let path = if automatic.unwrap_or_default() {
                &auto_folder
            } else {
                &folder
            }
            .join(format!("{key}.bin"));
            let meta = fs::symlink_metadata(&path).await.map_err(|_| "storage")?;
            if !meta.is_file() || meta.len() > (MAX + 4096) as u64 {
                return Err("invalid".into());
            }
            let bytes = fs::read(path).await.map_err(|_| "storage")?;
            let plain = zeroize::Zeroizing::new(
                crate::protection::open(&format!("config-v1:{key}"), &bytes).map_err(storage)?,
            );
            let json = std::str::from_utf8(&plain).map_err(|_| "invalid")?;
            report = Some(
                restore(
                    &s,
                    json,
                    false,
                    replace_existing.unwrap_or_default(),
                    op == "apply",
                    stamp.as_deref(),
                )
                .await?,
            );
        }
        _ => return Err("invalid".into()),
    }
    let keys = list_keys(&folder).await?;
    let automatic_enabled: bool =
        sqlx::query_scalar("SELECT enabled FROM automatic_backup WHERE id=1")
            .fetch_one(&s.db)
            .await
            .map_err(storage)?;
    Ok(SnapshotList {
        isolated: safety.isolated,
        keys,
        automatic: list_keys(&auto_folder).await?,
        automatic_enabled,
        report,
    })
}
#[cfg(test)]
#[tokio::test]
async fn t116_isolate_bad_profile() {
    let dir = tempfile::tempdir().unwrap();
    let store = Storage::new(dir.path()).await.unwrap();
    sqlx::query("INSERT INTO profiles(id,body) VALUES('example','{')")
        .execute(&store.db)
        .await
        .unwrap();
    store.db.close().await;
    assert!(Safety::start(dir.path().to_owned()).await.unwrap().isolated);
    assert!(!snapshot_key("../tideterm.db"));
}
