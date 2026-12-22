//! Local, bounded history of numeric monitoring values and alerts. Session
//! identity comes from the registered monitor run, never a typed host string.
use crate::{
    monitor::MonitorState,
    organizer::short,
    protection,
    session::{Id, Result},
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    sync::{Arc, LazyLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;
const MAX_ROWS: i64 = 100_000;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub enabled: bool,
    pub days: u32,
    pub budget_mib: u32,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: true,
            days: 7,
            budget_mib: 32,
        }
    }
}
impl Policy {
    pub(crate) fn valid(self) -> bool {
        [1, 7, 14, 30].contains(&self.days) && [8, 16, 32, 64].contains(&self.budget_mib)
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    policy: Policy,
    bytes: i64,
    records: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Point {
    pub time: u64,
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
    pub swap: Option<f64>,
    pub disk: Option<f64>,
    pub load: Option<f64>,
    pub disk_read: Option<f64>,
    pub disk_write: Option<f64>,
    pub net_receive: Option<f64>,
    pub net_send: Option<f64>,
    pub latency: Option<f64>,
}
impl Point {
    fn valid(&self) -> bool {
        valid_time(self.time)
            && [self.cpu, self.memory, self.swap, self.disk]
                .into_iter()
                .flatten()
                .all(|v| v.is_finite() && (0.0..=100.0).contains(&v))
            && [
                self.load,
                self.disk_read,
                self.disk_write,
                self.net_receive,
                self.net_send,
                self.latency,
            ]
            .into_iter()
            .flatten()
            .all(|v| v.is_finite() && (0.0..=1.0e15).contains(&v))
    }
}
fn valid_time(time: u64) -> bool {
    time > 0 && time <= now().saturating_add(86_400_000)
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Alert {
    pub id: String,
    pub time: u64,
    pub kind: String,
    pub subject: Option<String>,
    pub value: Option<f64>,
    pub threshold: Option<f64>,
}
impl Alert {
    pub(crate) fn valid(&self) -> bool {
        uuid::Uuid::parse_str(&self.id).is_ok()
            && valid_time(self.time)
            && matches!(
                self.kind.as_str(),
                "cpu"
                    | "memory"
                    | "swap"
                    | "disk"
                    | "latency"
                    | "load"
                    | "diskIo"
                    | "network"
                    | "disconnect"
                    | "service"
                    | "container"
            )
            && self.subject.as_ref().is_none_or(|v| short(v, 256))
            && [self.value, self.threshold]
                .into_iter()
                .flatten()
                .all(|v| v.is_finite() && (0.0..=1.0e15).contains(&v))
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ValueRecord {
    Point { point: Point },
    Alert { alert: Alert },
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPoint {
    pub profile_id: String,
    pub point: Point,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryAlert {
    pub profile_id: String,
    pub alert: Alert,
    pub acknowledged: bool,
}
#[derive(Default, Serialize)]
pub struct History {
    pub points: Vec<HistoryPoint>,
    pub alerts: Vec<HistoryAlert>,
    pub limited: bool,
}

pub async fn init(db: &sqlx::SqlitePool) -> std::result::Result<(), sqlx::Error> {
    for sql in [
        "CREATE TABLE IF NOT EXISTS monitor_archive_policy(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL)",
        "CREATE TABLE IF NOT EXISTS monitor_archive(id TEXT PRIMARY KEY,profile TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,ack INTEGER NOT NULL DEFAULT 0,bytes INTEGER NOT NULL,body BLOB NOT NULL)",
        "CREATE INDEX IF NOT EXISTS monitor_archive_time ON monitor_archive(at)",
        "CREATE TABLE IF NOT EXISTS monitor_archive_usage(id INTEGER PRIMARY KEY CHECK(id=1),bytes INTEGER NOT NULL,records INTEGER NOT NULL)",
        "INSERT OR IGNORE INTO monitor_archive_usage SELECT 1,coalesce(sum(bytes),0),count(*) FROM monitor_archive",
        "CREATE TRIGGER IF NOT EXISTS monitor_archive_insert AFTER INSERT ON monitor_archive BEGIN UPDATE monitor_archive_usage SET bytes=bytes+NEW.bytes,records=records+1 WHERE id=1; END",
        "CREATE TRIGGER IF NOT EXISTS monitor_archive_delete AFTER DELETE ON monitor_archive BEGIN UPDATE monitor_archive_usage SET bytes=bytes-OLD.bytes,records=records-1 WHERE id=1; END",
        "CREATE TRIGGER IF NOT EXISTS monitor_archive_update AFTER UPDATE OF bytes ON monitor_archive BEGIN UPDATE monitor_archive_usage SET bytes=bytes+NEW.bytes-OLD.bytes WHERE id=1; END",
        "CREATE TABLE IF NOT EXISTS monitor_presets(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,body BLOB NOT NULL)",
        "CREATE TABLE IF NOT EXISTS monitor_webhook(id INTEGER PRIMARY KEY CHECK(id=1),body BLOB NOT NULL)",
    ] {
        sqlx::query(sql).execute(db).await?;
    }
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let body: Option<String> =
        sqlx::query_scalar("SELECT body FROM monitor_archive_policy WHERE id=1")
            .fetch_optional(&mut *tx)
            .await?;
    prune(&mut tx, decode_policy(body)).await?;
    tx.commit().await?;
    Ok(())
}
fn decode_policy(body: Option<String>) -> Policy {
    body.and_then(|v| serde_json::from_str::<Policy>(&v).ok())
        .filter(|v| v.valid())
        .unwrap_or_default()
}
async fn policy(store: &Storage) -> Result<Policy> {
    let body: Option<String> =
        sqlx::query_scalar("SELECT body FROM monitor_archive_policy WHERE id=1")
            .fetch_optional(&store.db)
            .await
            .map_err(|_| "storage")?;
    Ok(decode_policy(body))
}
async fn prune(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    policy: Policy,
) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM monitor_archive WHERE at<?")
        .bind((now() as i64) - i64::from(policy.days) * 86_400_000)
        .execute(&mut **tx)
        .await?;
    let (bytes, rows): (i64, i64) =
        sqlx::query_as("SELECT bytes,records FROM monitor_archive_usage WHERE id=1")
            .fetch_one(&mut **tx)
            .await?;
    let excess_bytes = (bytes - i64::from(policy.budget_mib) * 1024 * 1024).max(0);
    let excess_rows = (rows - MAX_ROWS).max(0);
    if excess_bytes > 0 || excess_rows > 0 {
        sqlx::query("DELETE FROM monitor_archive WHERE id IN (SELECT id FROM (SELECT id,bytes,sum(bytes) OVER (ORDER BY at,id ROWS UNBOUNDED PRECEDING) AS total,row_number() OVER (ORDER BY at,id) AS position FROM monitor_archive) WHERE total-bytes<? OR position<=?)")
            .bind(excess_bytes).bind(excess_rows).execute(&mut **tx).await?;
    }
    Ok(())
}
#[tauri::command]
pub async fn monitor_archive_settings(
    db: State<'_, Storage>,
    save: Option<Policy>,
) -> Result<Settings> {
    let policy = if let Some(p) = save {
        if !p.valid() {
            return Err("invalid".into());
        }
        let mut tx = db
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
        sqlx::query("INSERT INTO monitor_archive_policy VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body").bind(serde_json::to_string(&p).map_err(|_|"invalid")?).execute(&mut *tx).await.map_err(|_|"storage")?;
        prune(&mut tx, p).await.map_err(|_| "storage")?;
        tx.commit().await.map_err(|_| "storage")?;
        p
    } else {
        let mut tx = db
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
        let body: Option<String> =
            sqlx::query_scalar("SELECT body FROM monitor_archive_policy WHERE id=1")
                .fetch_optional(&mut *tx)
                .await
                .map_err(|_| "storage")?;
        let p = decode_policy(body);
        prune(&mut tx, p).await.map_err(|_| "storage")?;
        tx.commit().await.map_err(|_| "storage")?;
        p
    };
    let (bytes, records) =
        sqlx::query_as("SELECT bytes,records FROM monitor_archive_usage WHERE id=1")
            .fetch_one(&db.db)
            .await
            .map_err(|_| "storage")?;
    Ok(Settings {
        policy,
        bytes,
        records,
    })
}

fn encoded(id: &str, value: &ValueRecord) -> Result<Vec<u8>> {
    let text = serde_json::to_vec(value).map_err(|_| "invalid")?;
    protection::seal(&format!("monitor-archive:{id}"), &text).map_err(|_| "storage".into())
}
async fn append(store: &Storage, profile: &str, point: Option<Point>, alerts: &[Alert]) -> Result {
    let current = policy(store).await?;
    if !current.enabled {
        return Ok(());
    }
    let mut records = Vec::new();
    if let Some(point) = point {
        let id = format!("p:{profile}:{}", point.time / 60_000);
        let at = point.time;
        let body = encoded(&id, &ValueRecord::Point { point })?;
        records.push((id, "point", at, body));
    }
    for alert in alerts {
        let id = format!("a:{}", alert.id);
        let body = encoded(
            &id,
            &ValueRecord::Alert {
                alert: alert.clone(),
            },
        )?;
        records.push((id, "alert", alert.time, body));
    }
    if records.is_empty() {
        return Ok(());
    }
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let body: Option<String> =
        sqlx::query_scalar("SELECT body FROM monitor_archive_policy WHERE id=1")
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    let current = decode_policy(body);
    if !current.enabled {
        return Ok(());
    }
    for (id, kind, at, body) in records {
        sqlx::query("INSERT INTO monitor_archive(id,profile,kind,at,bytes,body) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at,bytes=excluded.bytes,body=excluded.body WHERE monitor_archive.kind='point' AND excluded.at>=monitor_archive.at")
            .bind(id).bind(profile).bind(kind).bind(at as i64).bind(body.len() as i64).bind(body).execute(&mut *tx).await.map_err(|_|"storage")?;
    }
    prune(&mut tx, current).await.map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(())
}

#[tauri::command]
pub async fn monitor_archive_record(
    db: State<'_, Storage>,
    monitor: State<'_, MonitorState>,
    security: State<'_, crate::lock::Security>,
    run: String,
    id: Id,
    point: Option<Point>,
    alerts: Vec<Alert>,
) -> Result {
    if security.locked()
        || point.as_ref().is_some_and(|v| !v.valid())
        || alerts.len() > 64
        || alerts.iter().any(|a| !a.valid())
    {
        return Err("invalid".into());
    }
    let actual = monitor.archive_profile(&run, &id)?;
    let body: Option<String> = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
        .bind(&actual.id)
        .fetch_optional(&db.db)
        .await
        .map_err(|_| "storage")?;
    let Some(body) = body else { return Ok(()) }; // temporary/removed targets are not archived
    let saved = serde_json::from_str::<crate::storage::Profile>(&body).map_err(|_| "storage")?;
    if !actual.same_login(&saved) {
        return Ok(());
    }
    if security.locked() {
        return Err("locked".into());
    }
    if !alerts.is_empty() {
        maybe_webhook(&db, &saved.name, &alerts).await;
    }
    append(&db, &actual.id, point, &alerts).await
}

async fn history(store: &Storage, profiles: Vec<String>, from: u64, to: u64) -> Result<History> {
    if from > to
        || to > i64::MAX as u64
        || profiles.len() > 500
        || profiles.iter().any(|p| !short(p, 128))
    {
        return Err("invalid".into());
    }
    let cutoff = now().saturating_sub(u64::from(policy(store).await?.days) * 86_400_000);
    let from = from.max(cutoff);
    let mut result = History::default();
    if from > to {
        return Ok(result);
    }
    for (kind, limit) in [("point", 5000i64), ("alert", 500i64)] {
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
            "SELECT id,profile,ack,body FROM monitor_archive WHERE kind=",
        );
        query
            .push_bind(kind)
            .push(" AND at>=")
            .push_bind(from as i64)
            .push(" AND at<=")
            .push_bind(to as i64);
        if !profiles.is_empty() {
            query.push(" AND profile IN (");
            let mut list = query.separated(",");
            for profile in &profiles {
                list.push_bind(profile);
            }
            list.push_unseparated(")");
        }
        query.push(" ORDER BY at DESC LIMIT ").push_bind(limit + 1);
        let rows: Vec<(String, String, i64, Vec<u8>)> = query
            .build_query_as()
            .fetch_all(&store.db)
            .await
            .map_err(|_| "storage")?;
        result.limited |= rows.len() > limit as usize;
        let decoded = tokio::task::spawn_blocking(move || -> Result<Vec<_>> {
            rows.into_iter()
                .take(limit as usize)
                .map(|(id, profile, ack, body)| {
                    let raw = protection::open(&format!("monitor-archive:{id}"), &body)
                        .map_err(|_| "storage")?;
                    let value: ValueRecord = serde_json::from_slice(&raw).map_err(|_| "storage")?;
                    Ok((profile, ack, value))
                })
                .collect()
        })
        .await
        .map_err(|_| "storage")??;
        for (profile, ack, value) in decoded {
            match value {
                ValueRecord::Point { point } => result.points.push(HistoryPoint {
                    profile_id: profile,
                    point,
                }),
                ValueRecord::Alert { alert } => result.alerts.push(HistoryAlert {
                    profile_id: profile,
                    alert,
                    acknowledged: ack != 0,
                }),
            }
        }
    }
    result.points.reverse();
    Ok(result)
}
#[tauri::command]
pub async fn monitor_archive_query(
    db: State<'_, Storage>,
    profiles: Vec<String>,
    from: u64,
    to: u64,
) -> Result<History> {
    history(&db, profiles, from, to).await
}
#[tauri::command]
pub async fn monitor_archive_ack(db: State<'_, Storage>, id: String) -> Result {
    if uuid::Uuid::parse_str(&id).is_err() {
        return Err("invalid".into());
    }
    if sqlx::query("UPDATE monitor_archive SET ack=1 WHERE id=? AND kind='alert'")
        .bind(format!("a:{id}"))
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?
        .rows_affected()
        != 1
    {
        return Err("stale".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn monitor_archive_export(
    db: State<'_, Storage>,
    security: State<'_, crate::lock::Security>,
    profiles: Vec<String>,
    from: u64,
    to: u64,
    format: String,
) -> Result<bool> {
    if security.locked() || !matches!(format.as_str(), "json" | "csv") {
        return Err("invalid".into());
    }
    let data = history(&db, profiles, from, to).await?;
    let bytes = if format == "json" {
        serde_json::to_vec_pretty(&data).map_err(|_| "storage")?
    } else {
        let mut result=String::from("record,profile,time,cpu,memory,swap,disk,load,diskRead,diskWrite,netReceive,netSend,latency,alertType,subject,value,threshold,acknowledged\n");
        for row in data.points {
            let p = row.point;
            let mut cells = vec![
                "point".into(),
                crate::batch_history::csv(&row.profile_id),
                p.time.to_string(),
            ];
            cells.extend(
                [
                    p.cpu,
                    p.memory,
                    p.swap,
                    p.disk,
                    p.load,
                    p.disk_read,
                    p.disk_write,
                    p.net_receive,
                    p.net_send,
                    p.latency,
                ]
                .into_iter()
                .map(|v| v.map_or(String::new(), |n| n.to_string())),
            );
            cells.resize(18, String::new());
            result.push_str(&cells.join(","));
            result.push('\n');
        }
        for row in data.alerts {
            let alert = row.alert;
            let mut cells = vec![
                "alert".into(),
                crate::batch_history::csv(&row.profile_id),
                alert.time.to_string(),
            ];
            cells.resize(13, String::new());
            cells.extend([
                crate::batch_history::csv(&alert.kind),
                crate::batch_history::csv(alert.subject.as_deref().unwrap_or("")),
                alert.value.map_or(String::new(), |n| n.to_string()),
                alert.threshold.map_or(String::new(), |n| n.to_string()),
                row.acknowledged.to_string(),
            ]);
            result.push_str(&cells.join(","));
            result.push('\n');
        }
        result.into_bytes()
    };
    let Some(path) = crate::batch_history::destination("monitor-history", &format).await else {
        return Ok(false);
    };
    if security.locked() {
        return Err("locked".into());
    }
    tokio::task::spawn_blocking(move || crate::commands::publish_terminal_output(&path, &bytes))
        .await
        .map_err(|_| "write")??;
    Ok(true)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preset {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) rev: i64,
    pub(crate) members: Vec<String>,
    pub(crate) settings: Value,
}
fn valid_settings(settings: &Value) -> bool {
    let Some(map) = settings.as_object() else {
        return false;
    };
    if map.len() != 16 {
        return false;
    }
    for (name, values) in [
        ("interval", &[5, 10, 15, 30, 60][..]),
        ("detailInterval", &[15, 30, 60, 120][..]),
        ("concurrency", &[1, 2, 3, 4][..]),
        ("cooldown", &[30, 60, 120, 300, 600][..]),
    ] {
        if !map
            .get(name)
            .and_then(Value::as_u64)
            .is_some_and(|v| values.contains(&v))
        {
            return false;
        }
    }
    for (name, max) in [
        ("cpuThreshold", 100),
        ("memoryThreshold", 100),
        ("swapThreshold", 100),
        ("diskThreshold", 100),
        ("latencyThreshold", 60000),
        ("loadThreshold", 10000),
        ("diskIoThreshold", 100000),
        ("networkThreshold", 100000),
    ] {
        if !map
            .get(name)
            .and_then(Value::as_u64)
            .is_some_and(|v| v <= max)
        {
            return false;
        }
    }
    [
        "disconnectAlert",
        "serviceAlert",
        "containerAlert",
        "desktopAlert",
    ]
    .iter()
    .all(|name| map.get(*name).is_some_and(Value::is_boolean))
}
impl Preset {
    pub(crate) fn valid(&self) -> bool {
        uuid::Uuid::parse_str(&self.id).is_ok()
            && short(&self.name, 80)
            && (0..i64::from(i32::MAX)).contains(&self.rev)
            && !self.members.is_empty()
            && self.members.len() <= 50
            && self.members.iter().collect::<HashSet<_>>().len() == self.members.len()
            && self.members.iter().all(|id| short(id, 128))
            && valid_settings(&self.settings)
    }
}
#[tauri::command]
pub async fn monitor_presets(db: State<'_, Storage>) -> Result<Vec<Preset>> {
    let rows: Vec<(String, Vec<u8>)> =
        sqlx::query_as("SELECT id,body FROM monitor_presets ORDER BY rowid LIMIT 100")
            .fetch_all(&db.db)
            .await
            .map_err(|_| "storage")?;
    rows.into_iter()
        .map(|(id, body)| {
            let raw =
                protection::open(&format!("monitor-preset:{id}"), &body).map_err(|_| "storage")?;
            let p: Preset = serde_json::from_slice(&raw).map_err(|_| "storage")?;
            if p.id != id || !p.valid() {
                return Err("storage".into());
            }
            Ok(p)
        })
        .collect()
}
#[tauri::command]
pub async fn monitor_preset_put(db: State<'_, Storage>, mut preset: Preset) -> Result<Preset> {
    if !preset.valid() {
        return Err("invalid".into());
    }
    let profiles = crate::storage::list(&db).await?;
    if preset
        .members
        .iter()
        .any(|id| !profiles.iter().any(|p| &p.id == id))
    {
        return Err("stale".into());
    }
    let previous = preset.rev;
    preset.rev += 1;
    let body = protection::seal(
        &format!("monitor-preset:{}", preset.id),
        &serde_json::to_vec(&preset).map_err(|_| "invalid")?,
    )
    .map_err(|_| "storage")?;
    let changed=if previous==0{sqlx::query("INSERT OR IGNORE INTO monitor_presets SELECT ?,?,? WHERE (SELECT count(*) FROM monitor_presets)<100").bind(&preset.id).bind(preset.rev).bind(body).execute(&db.db).await}else{sqlx::query("UPDATE monitor_presets SET rev=?,body=? WHERE id=? AND rev=?").bind(preset.rev).bind(body).bind(&preset.id).bind(previous).execute(&db.db).await}.map_err(|_|"storage")?.rows_affected();
    if changed != 1 {
        return Err("stale".into());
    }
    Ok(preset)
}
#[tauri::command]
pub async fn monitor_preset_delete(db: State<'_, Storage>, id: String, rev: i64) -> Result {
    if sqlx::query("DELETE FROM monitor_presets WHERE id=? AND rev=?")
        .bind(id)
        .bind(rev)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?
        .rows_affected()
        != 1
    {
        return Err("stale".into());
    }
    Ok(())
}

#[derive(Default, Serialize, Deserialize)]
struct Webhook {
    enabled: bool,
    url: String,
}
#[derive(Serialize)]
pub struct WebhookStatus {
    enabled: bool,
    configured: bool,
}
fn endpoint(value: &str) -> bool {
    if value.len() > 2048 {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(value) else {
        return false;
    };
    let local = cfg!(debug_assertions)
        && std::env::var_os("TIDETERM_TEST_DIR").is_some()
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost"));
    (url.scheme() == "https" || local)
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}
async fn webhook(store: &Storage) -> Result<Webhook> {
    let body: Option<Vec<u8>> = sqlx::query_scalar("SELECT body FROM monitor_webhook WHERE id=1")
        .fetch_optional(&store.db)
        .await
        .map_err(|_| "storage")?;
    let Some(body) = body else {
        return Ok(Webhook::default());
    };
    let raw = protection::open("monitor-webhook", &body).map_err(|_| "storage")?;
    serde_json::from_slice(&raw).map_err(|_| "storage".into())
}
#[tauri::command]
pub async fn monitor_webhook_config(
    db: State<'_, Storage>,
    enabled: Option<bool>,
    url: Option<String>,
    clear: Option<bool>,
) -> Result<WebhookStatus> {
    let mut config = webhook(&db).await?;
    let changed = enabled.is_some() || url.is_some() || clear == Some(true);
    if clear == Some(true) {
        config = Webhook::default();
    }
    if let Some(url) = url {
        if !endpoint(&url) {
            return Err("invalid".into());
        }
        config.url = url;
    }
    if let Some(enabled) = enabled {
        config.enabled = enabled;
    }
    if config.enabled && !endpoint(&config.url) {
        return Err("invalid".into());
    }
    if changed {
        let raw = serde_json::to_vec(&config).map_err(|_| "invalid")?;
        let body = protection::seal("monitor-webhook", &raw).map_err(|_| "storage")?;
        sqlx::query("INSERT INTO monitor_webhook VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body").bind(body).execute(&db.db).await.map_err(|_|"storage")?;
    }
    Ok(WebhookStatus {
        enabled: config.enabled,
        configured: !config.url.is_empty(),
    })
}
async fn send(url: &str, payload: Value) -> Result {
    if !endpoint(url) {
        return Err("invalid".into());
    }
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none());
    if cfg!(debug_assertions) && url.starts_with("http://") {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|_| "network")?;
    let data = serde_json::to_vec(&payload).map_err(|_| "invalid")?;
    let response = client
        .post(url)
        .header("Content-Type", "application/json")
        .body(data)
        .send()
        .await
        .map_err(|_| "network")?;
    if !response.status().is_success() {
        return Err("network".into());
    }
    Ok(())
}
static NOTIFICATION_PENDING: LazyLock<Arc<tokio::sync::Semaphore>> =
    LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(64)));
static NOTIFICATION_INFLIGHT: LazyLock<Arc<tokio::sync::Semaphore>> =
    LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(2)));
async fn maybe_webhook(store: &Storage, name: &str, alerts: &[Alert]) {
    let Ok(config) = webhook(store).await else {
        return;
    };
    if !config.enabled {
        return;
    }
    let Ok(permit) = NOTIFICATION_PENDING.clone().try_acquire_owned() else {
        return;
    };
    let payload = serde_json::json!({"event":"monitorAlert","session":name,"alerts":alerts.iter().map(|a|serde_json::json!({"kind":a.kind,"time":a.time,"value":a.value,"threshold":a.threshold})).collect::<Vec<_>>()});
    let db = store.clone();
    tokio::spawn(async move {
        let _permit = permit;
        let Ok(_active) = NOTIFICATION_INFLIGHT.acquire().await else {
            return;
        };
        let Ok(current) = webhook(&db).await else {
            return;
        };
        if !current.enabled || config.url != current.url {
            return;
        }
        let _ = send(&config.url, payload).await;
    });
}
#[tauri::command]
pub async fn monitor_webhook_test(db: State<'_, Storage>) -> Result {
    let config = webhook(&db).await?;
    if !config.enabled {
        return Err("invalid".into());
    }
    send(&config.url, serde_json::json!({"event":"test"})).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy_and_endpoint() {
        assert!(Policy::default().valid());
        assert!(!Policy {
            enabled: true,
            days: 365,
            budget_mib: 64
        }
        .valid());
        assert!(endpoint("https://example.invalid/webhook"));
        assert!(!endpoint("http://example.invalid/"));
        assert!(!endpoint("https://user:password@example.invalid/"));
    }
}
