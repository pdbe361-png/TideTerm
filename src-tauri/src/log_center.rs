//! Bounded log records and separately protected archive storage.
use crate::{
    protection,
    redaction::Redactor,
    session::{Id, Result, Sessions},
    sftp::Files,
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
    QueryBuilder, Sqlite, SqlitePool,
};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering::Relaxed},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;
use tokio::{
    io::AsyncReadExt,
    sync::{mpsc, OnceCell},
    time::timeout,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zeroize::Zeroizing;
const MAX_LINE: usize = 8192;
const MAX_BATCH: usize = 60 * 1024;
const CAPTURE_BYTES: usize = 512 * 1024;
const CAPTURE_PACKETS: usize = 1024;
const MAX_SOURCES: usize = 32;
const MAX_REMOTE: usize = 16;
const LEASE_MS: i64 = 120000;
const CATALOG_LIMIT: i64 = 2048;
const MIB: i64 = 1024 * 1024;
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}
fn storage(_: sqlx::Error) -> String {
    "storage".into()
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub days: u16,
    pub total_mib: u32,
    pub source_mib: u32,
    pub new_sessions: bool,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            days: 7,
            total_mib: 1024,
            source_mib: 100,
            new_sessions: false,
        }
    }
}
impl Policy {
    fn valid(&self) -> bool {
        (1..=90).contains(&self.days)
            && (16..=5120).contains(&self.total_mib)
            && (1..=self.total_mib).contains(&self.source_mib)
    }
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Kind {
    Terminal,
    File {
        path: String,
        #[serde(rename = "fromStart")]
        from_start: bool,
    },
    Docker {
        object: String,
    },
    Systemd {
        object: String,
    },
    Snapshot,
    Archive,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub profile_id: String,
    pub name: String,
    pub route: String,
    pub kind: Kind,
    pub created: i64,
    pub connection_id: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    #[serde(flatten)]
    source: Source,
    active: bool,
    controllable: bool,
    status: String,
    bytes: i64,
    dropped: u64,
    watermark: i64,
}
struct LogDb {
    pool: SqlitePool,
    key: Zeroizing<Vec<u8>>,
    catalog: Mutex<HashMap<String, Source>>,
    last_prune: AtomicU64,
    rules: Arc<std::sync::RwLock<Vec<(String, String)>>>,
}
async fn create_db(root: &Path) -> Result<LogDb> {
    let pool = SqlitePoolOptions::new()
        .max_connections(2)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(root.join("logs.db"))
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal)
                .foreign_keys(true)
                .busy_timeout(Duration::from_secs(5)),
        )
        .await
        .map_err(storage)?;
    for sql in [
        "CREATE TABLE IF NOT EXISTS log_meta(id INTEGER PRIMARY KEY CHECK(id=1),policy TEXT NOT NULL,key BLOB NOT NULL,bytes INTEGER NOT NULL DEFAULT 0)",
        "CREATE TABLE IF NOT EXISTS log_policy(profile TEXT PRIMARY KEY,enabled INTEGER NOT NULL)",
        "CREATE TABLE IF NOT EXISTS log_sources(id TEXT PRIMARY KEY,profile TEXT NOT NULL,created INTEGER NOT NULL,body BLOB NOT NULL,status TEXT NOT NULL,bytes INTEGER NOT NULL DEFAULT 0,owner TEXT NOT NULL DEFAULT '',lease INTEGER NOT NULL DEFAULT 0,remote INTEGER NOT NULL DEFAULT 0)",
        "CREATE TABLE IF NOT EXISTS log_chunks(id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL REFERENCES log_sources(id) ON DELETE CASCADE,created INTEGER NOT NULL,bytes INTEGER NOT NULL,nonce TEXT NOT NULL,body BLOB NOT NULL)",
        "CREATE TABLE IF NOT EXISTS log_rows(id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL,chunk INTEGER NOT NULL REFERENCES log_chunks(id) ON DELETE CASCADE,slot INTEGER NOT NULL,at INTEGER NOT NULL,received INTEGER NOT NULL,level TEXT NOT NULL,digest BLOB NOT NULL,marked INTEGER NOT NULL DEFAULT 0)",
        "CREATE INDEX IF NOT EXISTS log_rows_at ON log_rows(at,id)",
        "CREATE INDEX IF NOT EXISTS log_rows_source ON log_rows(source,at,id)",
        "CREATE INDEX IF NOT EXISTS log_rows_digest ON log_rows(digest,id)",
        "CREATE INDEX IF NOT EXISTS log_rows_chunk ON log_rows(chunk)",
        "CREATE INDEX IF NOT EXISTS log_chunks_source ON log_chunks(source,id)",
        "CREATE INDEX IF NOT EXISTS log_chunks_created ON log_chunks(created)",
        "CREATE TRIGGER IF NOT EXISTS log_add AFTER INSERT ON log_chunks BEGIN UPDATE log_meta SET bytes=bytes+NEW.bytes WHERE id=1; UPDATE log_sources SET bytes=bytes+NEW.bytes WHERE id=NEW.source; END",
        "CREATE TRIGGER IF NOT EXISTS log_remove AFTER DELETE ON log_chunks BEGIN UPDATE log_meta SET bytes=max(0,bytes-OLD.bytes) WHERE id=1; UPDATE log_sources SET bytes=max(0,bytes-OLD.bytes) WHERE id=OLD.source; END",
    ]{sqlx::query(sql).execute(&pool).await.map_err(storage)?;}
    // Older experimental databases did not have a cross-window lease.
    for (column, sql) in [
        (
            "owner",
            "ALTER TABLE log_sources ADD COLUMN owner TEXT NOT NULL DEFAULT ''",
        ),
        (
            "lease",
            "ALTER TABLE log_sources ADD COLUMN lease INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "remote",
            "ALTER TABLE log_sources ADD COLUMN remote INTEGER NOT NULL DEFAULT 0",
        ),
    ] {
        let fields: Vec<String> =
            sqlx::query_scalar("SELECT name FROM pragma_table_info('log_sources')")
                .fetch_all(&pool)
                .await
                .map_err(storage)?;
        if !fields.iter().any(|n| n == column) {
            if sqlx::query(sql).execute(&pool).await.is_err() {
                let fields: Vec<String> =
                    sqlx::query_scalar("SELECT name FROM pragma_table_info('log_sources')")
                        .fetch_all(&pool)
                        .await
                        .map_err(storage)?;
                if !fields.iter().any(|n| n == column) {
                    return Err("storage".into());
                }
            }
        }
    }
    let key = Zeroizing::new(crate::secure::random::<32>()?);
    let blob = protection::seal("log-index-key", &*key).map_err(storage)?;
    sqlx::query("INSERT OR IGNORE INTO log_meta(id,policy,key) VALUES(1,?,?)")
        .bind(serde_json::to_string(&Policy::default()).map_err(|_| "storage")?)
        .bind(blob)
        .execute(&pool)
        .await
        .map_err(storage)?;
    let key: Vec<u8> = sqlx::query_scalar("SELECT key FROM log_meta WHERE id=1")
        .fetch_one(&pool)
        .await
        .map_err(storage)?;
    let key = Zeroizing::new(protection::open("log-index-key", &key).map_err(storage)?);
    if key.len() != 32 {
        return Err("storage".into());
    }
    sqlx::query("UPDATE log_sources SET status='interrupted' WHERE status='running' AND lease<?")
        .bind(now() - LEASE_MS)
        .execute(&pool)
        .await
        .map_err(storage)?;
    Ok(LogDb {
        pool,
        key,
        catalog: Default::default(),
        last_prune: AtomicU64::new(0),
        rules: Default::default(),
    })
}
struct Inner {
    root: PathBuf,
    owner: String,
    db: OnceCell<LogDb>,
    active: tokio::sync::Mutex<HashMap<String, Arc<Run>>>,
    shutdown: Mutex<CancellationToken>,
}
#[derive(Clone)]
pub struct LogCenter(Arc<Inner>);
impl LogCenter {
    pub fn new(root: &Path) -> Self {
        Self(Arc::new(Inner {
            root: root.to_owned(),
            owner: Uuid::new_v4().to_string(),
            db: OnceCell::new(),
            active: Default::default(),
            shutdown: Default::default(),
        }))
    }
    async fn db(&self) -> Result<&LogDb> {
        self.0.db.get_or_try_init(|| create_db(&self.0.root)).await
    }
    pub async fn update_rules(&self, store: &Storage) -> Result {
        let Some(db) = self.0.db.get() else {
            return Ok(());
        };
        let mut rules = Vec::new();
        for item in crate::organizer::list(&store.db).await? {
            if let crate::organizer::Detail::Plugin {
                enabled: true,
                rules: values,
                ..
            } = item.detail
            {
                for rule in values.into_iter().take(32) {
                    if rules.len() >= 128 {
                        break;
                    }
                    rules.push((
                        rule.contains.to_lowercase(),
                        match rule.level.as_str() {
                            "错误" => "error",
                            "警告" => "warn",
                            "成功" => "success",
                            _ => "other",
                        }
                        .into(),
                    ));
                }
            }
        }
        *db.rules.write().map_err(|_| "busy")? = rules;
        Ok(())
    }
    pub fn cancel_all(&self) {
        if let Ok(mut stop) = self.0.shutdown.lock() {
            stop.cancel();
            *stop = CancellationToken::new();
        }
    }
    fn child(&self) -> Result<CancellationToken> {
        self.0
            .shutdown
            .lock()
            .map(|s| s.child_token())
            .map_err(|_| "busy".into())
    }
}
struct Run {
    source: Source,
    stop: CancellationToken,
    done: CancellationToken,
    dropped: AtomicU64,
    credit: Arc<tokio::sync::Semaphore>,
}
struct Packet {
    start: u64,
    body: Vec<u8>,
    _credit: tokio::sync::OwnedSemaphorePermit,
}
pub struct Feed {
    run: Arc<Run>,
    tx: mpsc::Sender<Packet>,
    offset: u64,
}
impl Feed {
    pub fn push(&mut self, data: &[u8]) {
        if self.run.stop.is_cancelled() || self.tx.is_closed() {
            return;
        }
        let start = self.offset;
        self.offset = self.offset.saturating_add(data.len() as u64);
        // Small SSH packets use the same byte budget as large ones. Allow
        // a burst of fragments without giving every terminal an unbounded queue.
        if let Ok(credit) = self
            .run
            .credit
            .clone()
            .try_acquire_many_owned(data.len() as u32)
        {
            if let Ok(permit) = self.tx.try_reserve() {
                permit.send(Packet {
                    start,
                    body: data.to_vec(),
                    _credit: credit,
                });
                return;
            }
        }
        self.run.dropped.fetch_add(data.len() as u64, Relaxed);
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    at: i64,
    received: i64,
    level: String,
    text: String,
    source_time: Option<String>,
    #[serde(default)]
    command: Option<String>,
}
fn level(value: &str, json: Option<&serde_json::Value>) -> &'static str {
    if let Some(v) = json {
        if let Some(p) = v
            .get("PRIORITY")
            .and_then(|x| x.as_u64().or_else(|| x.as_str()?.parse().ok()))
        {
            return match p {
                0..=3 => "error",
                4 => "warn",
                5..=6 => "info",
                _ => "debug",
            };
        }
        if let Some(l) = v.get("level").or_else(|| v.get("severity")) {
            if let Some(n) = l.as_u64() {
                return match n {
                    0..=29 => "debug",
                    30..=39 => "info",
                    40..=49 => "warn",
                    _ => "error",
                };
            }
            if let Some(word) = l.as_str() {
                match word.to_ascii_lowercase().as_str() {
                    "critical" | "fatal" | "error" | "err" | "panic" => return "error",
                    "warning" | "warn" => return "warn",
                    "info" | "notice" => return "info",
                    "success" | "ok" => return "success",
                    "debug" | "trace" => return "debug",
                    _ => {}
                }
            }
        }
    }
    use std::sync::LazyLock;
    static ERROR: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r"(?i)\b(error|exception|fatal|panic|failed|failure|err)\b|错误|失败|异常",
        )
        .unwrap()
    });
    static WARN: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?i)\b(warn|warning)\b|警告|告警").unwrap());
    static OK: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?i)\b(ok|success|passed)\b|成功|通过").unwrap());
    static INFO: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?i)\b(info|notice)\b").unwrap());
    if ERROR.is_match(value) {
        "error"
    } else if WARN.is_match(value) {
        "warn"
    } else if OK.is_match(value) {
        "success"
    } else if INFO.is_match(value) {
        "info"
    } else {
        "other"
    }
}
fn timestamp(text: &str, json: Option<&serde_json::Value>, received: i64) -> (i64, Option<String>) {
    use time::{format_description::well_known::Rfc3339, OffsetDateTime};
    if let Some(value) = json {
        if let Some(micros) = value
            .get("__REALTIME_TIMESTAMP")
            .and_then(|t| t.as_str())
            .and_then(|v| v.parse::<i64>().ok())
        {
            return (micros / 1000, Some(micros.to_string()));
        }
        for key in ["timestamp", "@timestamp", "time", "ts"] {
            if let Some(v) = value.get(key) {
                if let Some(n) = v
                    .as_i64()
                    .filter(|n| (946684800..=4102444800000).contains(n))
                {
                    return (
                        if n < 10_000_000_000 { n * 1000 } else { n },
                        Some(n.to_string()),
                    );
                }
                if let Some(s) = v.as_str().filter(|s| s.len() <= 64) {
                    let at = OffsetDateTime::parse(s, &Rfc3339)
                        .ok()
                        .and_then(|t| i64::try_from(t.unix_timestamp_nanos() / 1_000_000).ok())
                        .unwrap_or(received);
                    return (at, Some(s.into()));
                }
            }
        }
    }
    if let Some(raw) = text
        .split_whitespace()
        .next()
        .filter(|s| s.len() <= 64 && s.contains('T'))
    {
        if let Ok(t) = OffsetDateTime::parse(raw, &Rfc3339) {
            if let Ok(at) = i64::try_from(t.unix_timestamp_nanos() / 1_000_000) {
                return (at, Some(raw.into()));
            }
        }
    }
    (received, None)
}

// Strip terminal control streams, preserve complete logical rows and skip
// alternate-screen content. Redaction and decoding span incoming SSH chunks.
#[derive(Default)]
struct Parser {
    bytes: Vec<u8>,
    state: u8,
    csi: Vec<u8>,
    alternate: bool,
    discard: bool,
    truncated: bool,
    cr: bool,
    redactor: Redactor,
    command: Option<String>,
    rules: Option<Arc<std::sync::RwLock<Vec<(String, String)>>>>,
}
impl Parser {
    fn gap(&mut self) {
        self.bytes.clear();
        self.state = 0;
        self.csi.clear();
        self.discard = true;
        self.cr = false;
        self.truncated = false;
        self.command = None;
    }
    fn logical(&mut self) -> Option<Line> {
        let body = String::from_utf8_lossy(&self.bytes);

        let json = serde_json::from_str::<serde_json::Value>(&body).ok();
        let received = now();
        let (at, source_time) = timestamp(&body, json.as_ref(), received);
        let mut level = level(&body, json.as_ref()).to_owned();
        if level == "other" {
            if let Some(rules) = &self.rules {
                if let Ok(rules) = rules.read() {
                    let lower = body.to_lowercase();
                    if let Some((_, value)) =
                        rules.iter().find(|(marker, _)| lower.contains(marker))
                    {
                        level = value.clone();
                    }
                }
            }
        }
        let (mut text, masked) = self.redactor.line(&body);
        if self.truncated && !masked {
            text = "[truncated: oversized log row]".into();
        }
        self.bytes.clear();
        self.truncated = false;
        if text.trim().is_empty() {
            return None;
        }
        static PROMPT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(r"^(?:\[[^\]]{1,128}@[^\]]{1,128}\]|[a-zA-Z0-9_.-]+@[^#$\n]{1,160}|PS [^>\n]{1,160})[#$>]\s*(.*)$").unwrap()
        });
        if !masked && !self.truncated {
            if let Some(cue) = PROMPT.captures(&text).and_then(|c| c.get(1)) {
                let command = cue.as_str().trim();
                self.command = if command.is_empty() {
                    None
                } else {
                    Some(command.chars().take(256).collect())
                };
            }
        } else if masked {
            self.command = None;
        }
        // Timestamp fields may themselves contain confidential strings.
        Some(Line {
            at,
            received,
            level,
            text,
            source_time: if masked { None } else { source_time },
            command: self.command.clone(),
        })
    }
    fn feed(&mut self, buf: &[u8]) -> Vec<Line> {
        let mut lines = Vec::new();
        for byte in buf.iter().copied() {
            match self.state {
                1 => {
                    self.state = match byte {
                        b'[' => {
                            self.csi.clear();
                            2
                        }
                        b']' | b'P' | b'^' | b'_' => 3,
                        _ => 0,
                    };
                    continue;
                }
                2 => {
                    if (0x40..=0x7e).contains(&byte) {
                        if matches!(self.csi.as_slice(), b"?1049" | b"?1047" | b"?47") {
                            self.alternate = byte == b'h';
                            self.bytes.clear();
                            self.discard = false;
                        }
                        self.state = 0;
                    } else if self.csi.len() < 64 {
                        self.csi.push(byte);
                    }
                    continue;
                }
                3 => {
                    if byte == 7 {
                        self.state = 0;
                    } else if byte == 27 {
                        self.state = 4;
                    }
                    continue;
                }
                4 => {
                    self.state = if byte == b'\\' { 0 } else { 3 };
                    continue;
                }
                _ => {}
            }
            if byte == 27 {
                self.state = 1;
                continue;
            }
            if self.alternate {
                continue;
            }
            if byte == b'\n' {
                if !self.discard {
                    if let Some(line) = self.logical() {
                        lines.push(line);
                    }
                } else {
                    self.bytes.clear();
                    self.discard = false;
                }
                self.cr = false;
                self.truncated = false;
                continue;
            }
            if self.discard {
                continue;
            }
            if self.cr {
                self.bytes.clear();
                self.truncated = false;
                self.cr = false;
            }
            match byte {
                b'\r' => self.cr = true,
                8 => {
                    self.bytes.pop();
                }
                b'\t' | 32..=255 if self.bytes.len() < MAX_LINE => self.bytes.push(byte),
                b'\t' | 32..=255 => self.truncated = true,
                _ => {}
            }
        }
        lines
    }
    fn marker(text: &str) -> Line {
        let at = now();
        Line {
            at,
            received: at,
            level: "other".into(),
            text: text.into(),
            source_time: None,
            command: None,
        }
    }
}

async fn read_policy(db: &LogDb) -> Result<Policy> {
    let raw: String = sqlx::query_scalar("SELECT policy FROM log_meta WHERE id=1")
        .fetch_one(&db.pool)
        .await
        .map_err(storage)?;
    let policy: Policy = serde_json::from_str(&raw).map_err(|_| "storage")?;
    if !policy.valid() {
        return Err("storage".into());
    }
    Ok(policy)
}
async fn prune(tx: &mut sqlx::Transaction<'_, Sqlite>, source: Option<&str>, p: &Policy) -> Result {
    sqlx::query("DELETE FROM log_chunks WHERE created<?")
        .bind(now() - i64::from(p.days) * 86_400_000)
        .execute(&mut **tx)
        .await
        .map_err(storage)?;
    if let Some(id) = source {
        let bytes: i64 = sqlx::query_scalar("SELECT bytes FROM log_sources WHERE id=?")
            .bind(id)
            .fetch_one(&mut **tx)
            .await
            .map_err(storage)?;
        if bytes > i64::from(p.source_mib) * MIB {
            sqlx::query("DELETE FROM log_chunks WHERE id IN (SELECT id FROM (SELECT id,SUM(bytes) OVER(ORDER BY id DESC) AS used FROM log_chunks WHERE source=?) WHERE used>?)")
                .bind(id).bind(i64::from(p.source_mib)*MIB).execute(&mut **tx).await.map_err(storage)?;
        }
    } else {
        sqlx::query("DELETE FROM log_chunks WHERE id IN (SELECT id FROM (SELECT c.id,SUM(c.bytes) OVER(PARTITION BY c.source ORDER BY c.id DESC) AS used FROM log_chunks c JOIN log_sources s ON c.source=s.id WHERE s.bytes>?) WHERE used>?)")
            .bind(i64::from(p.source_mib)*MIB).bind(i64::from(p.source_mib)*MIB).execute(&mut **tx).await.map_err(storage)?;
    }
    let bytes: i64 = sqlx::query_scalar("SELECT bytes FROM log_meta WHERE id=1")
        .fetch_one(&mut **tx)
        .await
        .map_err(storage)?;
    if bytes > i64::from(p.total_mib) * MIB {
        sqlx::query("DELETE FROM log_chunks WHERE id IN (SELECT id FROM (SELECT id,SUM(bytes) OVER(ORDER BY id DESC) AS used FROM log_chunks) WHERE used>?)").bind(i64::from(p.total_mib)*MIB).execute(&mut **tx).await.map_err(storage)?;
    }
    // Keep the catalog bounded even when many short-lived sessions produce no rows.
    sqlx::query("DELETE FROM log_sources WHERE bytes=0 AND status<>'running' AND (created<? OR id IN (SELECT id FROM log_sources WHERE bytes=0 AND status<>'running' ORDER BY created DESC LIMIT -1 OFFSET 1024))").bind(now()-i64::from(p.days)*86_400_000).execute(&mut **tx).await.map_err(storage)?;
    Ok(())
}
async fn append(db: &LogDb, source: &str, rows: &[Line]) -> Result {
    if rows.is_empty() {
        return Ok(());
    }
    let nonce = Uuid::new_v4().to_string();
    let context = format!("log:{source}:{nonce}");
    let raw = Zeroizing::new(serde_json::to_vec(rows).map_err(|_| "storage")?);
    let sealed = tokio::task::spawn_blocking(move || protection::seal(&context, &raw))
        .await
        .map_err(|_| "storage")?
        .map_err(storage)?;
    let p = read_policy(db).await?;
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &db.key);
    let mut tx = db.pool.begin().await.map_err(storage)?;
    let result =
        sqlx::query("INSERT INTO log_chunks(source,created,bytes,nonce,body) VALUES(?,?,?,?,?)")
            .bind(source)
            .bind(now())
            .bind(sealed.len() as i64)
            .bind(nonce)
            .bind(sealed)
            .execute(&mut *tx)
            .await
            .map_err(storage)?;
    let chunk = result.last_insert_rowid();
    let mut builder = QueryBuilder::<Sqlite>::new(
        "INSERT INTO log_rows(source,chunk,slot,at,received,level,digest) ",
    );
    builder.push_values(rows.iter().enumerate(), |mut b, (idx, line)| {
        let digest = ring::hmac::sign(&key, line.text.as_bytes());
        b.push_bind(source)
            .push_bind(chunk)
            .push_bind(idx as i64)
            .push_bind(line.at)
            .push_bind(line.received)
            .push_bind(&line.level)
            .push_bind(digest.as_ref().to_vec());
    });
    builder.build().execute(&mut *tx).await.map_err(storage)?;
    prune(&mut tx, Some(source), &p).await?;
    tx.commit().await.map_err(storage)
}
struct Collector<'a> {
    db: &'a LogDb,
    source: &'a str,
    parser: Parser,
    rows: Vec<Line>,
    bytes: usize,
}
impl<'a> Collector<'a> {
    fn new(db: &'a LogDb, source: &'a str) -> Self {
        Self {
            db,
            source,
            parser: Parser {
                rules: Some(db.rules.clone()),
                ..Default::default()
            },
            rows: Vec::new(),
            bytes: 0,
        }
    }
    async fn row(&mut self, line: Line) -> Result {
        let size = line.text.len() + line.command.as_ref().map_or(0, String::len) + 128;
        if self.bytes + size > MAX_BATCH || self.rows.len() >= 200 {
            self.flush().await?;
        }
        self.bytes += size;
        self.rows.push(line);
        Ok(())
    }
    async fn feed(&mut self, bytes: &[u8]) -> Result {
        for row in self.parser.feed(bytes) {
            self.row(row).await?;
        }
        Ok(())
    }
    async fn marker(&mut self, label: &str) -> Result {
        self.row(Parser::marker(label)).await
    }
    async fn gap(&mut self) -> Result {
        self.parser.gap();
        self.marker("[log capture: dropped bytes; next complete line resumes capture]")
            .await
    }
    async fn flush(&mut self) -> Result {
        append(self.db, self.source, &self.rows).await?;
        self.rows.clear();
        self.bytes = 0;
        Ok(())
    }
    async fn finish(&mut self) -> Result {
        // A trailing partial terminal line may contain unfinished input.
        self.flush().await
    }
}
async fn terminal(mut rx: mpsc::Receiver<Packet>, c: &mut Collector<'_>, run: &Run) -> Result {
    let mut next = 0;
    let mut tick = tokio::time::interval(Duration::from_millis(650));
    loop {
        tokio::select! {
            _=run.stop.cancelled()=>break,
            _=tick.tick()=>c.flush().await?,
            packet=rx.recv()=>match packet{Some(packet)=>{
                if packet.start!=next{c.gap().await?;}
                next=packet.start+packet.body.len() as u64;
                c.feed(&packet.body).await?;
            },None=>break},
        }
    }
    rx.close();
    while let Some(packet) = rx.recv().await {
        if packet.start != next {
            c.gap().await?;
        }
        next = packet.start + packet.body.len() as u64;
        c.feed(&packet.body).await?;
    }
    if run.dropped.load(Relaxed) > 0 {
        c.marker(&format!(
            "[log capture: {} total dropped bytes]",
            run.dropped.load(Relaxed)
        ))
        .await?;
    }
    Ok(())
}
fn remote_path(kind: &Kind) -> Result {
    match kind {
        Kind::File { path, .. } if path.starts_with('/') && crate::actions::valid(path) => Ok(()),
        Kind::Docker { object } | Kind::Systemd { object }
            if object.len() <= 128
                && object
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                && object.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'@')
                }) =>
        {
            Ok(())
        }
        Kind::Terminal => Ok(()),
        _ => Err("invalid".into()),
    }
}
async fn file_follow(
    files: &Files,
    path: &str,
    full: bool,
    c: &mut Collector<'_>,
    stop: &CancellationToken,
) -> Result {
    use std::io::SeekFrom;
    use tokio::io::AsyncSeekExt;
    let cli = tokio::select! {_=stop.cancelled()=>return Ok(()),r=timeout(Duration::from_secs(15),files.connect())=>r.map_err(|_|"network")??};
    let result=async{
        let mut offset=None::<u64>;
        let mut checkpoint=Vec::new();
        let mut errors=0;
        loop{
            let current=tokio::select!{
                _=stop.cancelled()=>break,
                r=timeout(Duration::from_secs(15),async{
                    let m=cli.symlink_metadata(path).await.map_err(|_|"sftp")?;
                    if !m.is_regular(){return Err("invalid")}
                    let size=m.size.unwrap_or(0);
                    let mut handle=cli.open(path).await.map_err(|_|"sftp")?;
                    let first=offset.is_none();
                    let mut start=offset.unwrap_or(if full{0}else{size.saturating_sub(64*1024)});
                    let mut rotated=start>size;
                    if !rotated&&!checkpoint.is_empty(){
                        handle.seek(SeekFrom::Start(start-checkpoint.len() as u64)).await.map_err(|_|"sftp")?;
                        let mut check=vec![0;checkpoint.len()];
                        if handle.read_exact(&mut check).await.is_err()||check!=checkpoint{rotated=true;}
                    }
                    if rotated{start=0;}
                    handle.seek(SeekFrom::Start(start)).await.map_err(|_|"sftp")?;
                    let mut data=vec![0;size.saturating_sub(start).min(32768) as usize];
                    let got=handle.read(&mut data).await.map_err(|_|"sftp")?;
                    data.truncate(got);
                    Ok::<_,&str>((start,data,rotated,first&&start>0))
                })=>r
            };
            match current{
                Ok(Ok((start,data,rotated,partial)))=>{
                    errors=0;
                    if rotated{
                        checkpoint.clear();c.parser=Parser{rules:Some(c.db.rules.clone()),..Default::default()};
                        c.marker("[log capture: file truncated or rotated]").await?;
                    }
                    if partial{c.parser.gap();}
                    checkpoint.extend_from_slice(&data);
                    if checkpoint.len()>64{checkpoint.drain(..checkpoint.len()-64);}
                    offset=Some(start+data.len() as u64);
                    let busy=data.len()==32768;
                    c.feed(&data).await?;c.flush().await?;
                    if busy{continue;}
                }
                Ok(Err("invalid"))=>return Err("invalid".into()),
                _=>{errors+=1;if errors>=5{return Err("sftp".into());}}
            }
            tokio::select!{_=stop.cancelled()=>break,_=tokio::time::sleep(Duration::from_secs(1))=>{}}
        }
        Ok(())
    }.await;

    let _ = timeout(Duration::from_secs(2), cli.close()).await;
    result
}
async fn exec_follow(
    files: &Files,
    kind: &Kind,
    c: &mut Collector<'_>,
    stop: &CancellationToken,
) -> Result {
    use russh::ChannelMsg;
    let command = match kind {
        Kind::Docker { object } => {
            format!("docker logs --follow --timestamps --tail 200 -- {object}")
        }
        Kind::Systemd { object } => {
            format!("journalctl --no-pager --follow -n 200 -o json -u {object}")
        }
        _ => return Err("invalid".into()),
    };
    let handle = files.transport()?;
    let mut channel = tokio::select! {_=stop.cancelled()=>return Ok(()),r=timeout(Duration::from_secs(15),handle.channel_open_session())=>r.map_err(|_|"network")?.map_err(|_|"network")?};
    if let Err(error) = tokio::select! {_=stop.cancelled()=>Ok(()),r=timeout(Duration::from_secs(15),channel.exec(true,command))=>r.map_err(|_|"network").and_then(|r|r.map_err(|_|"network"))}
    {
        let _ = channel.close().await;
        return Err(error.into());
    }
    let mut tick = tokio::time::interval(Duration::from_millis(650));
    let result = loop {
        tokio::select! {
            _=stop.cancelled()=>break Ok(()),
            _=tick.tick()=>{if let Err(e)=c.flush().await{break Err(e)}},
            packet=channel.wait()=>match packet{
                Some(ChannelMsg::Data{data})|Some(ChannelMsg::ExtendedData{data,..})=>{if let Err(e)=c.feed(&data).await{break Err(e)}},
                Some(ChannelMsg::ExitStatus{exit_status}) if exit_status!=0=>break Err("remoteLog".into()),
                Some(ChannelMsg::Failure)=>break Err("remoteLog".into()),
                None=>break Ok(()),_=>{}
            }
        }
    };
    let _ = timeout(Duration::from_secs(2), channel.close()).await;
    result
}

#[derive(Serialize)]
pub struct PolicyInfo {
    settings: Policy,
    enabled: Vec<String>,
}
async fn policy_info(db: &LogDb, store: &Storage) -> Result<PolicyInfo> {
    let settings = read_policy(db).await?;
    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM profiles ORDER BY id")
        .fetch_all(&store.db)
        .await
        .map_err(storage)?;
    let explicit: HashMap<String, bool> =
        sqlx::query_as::<_, (String, bool)>("SELECT profile,enabled FROM log_policy")
            .fetch_all(&db.pool)
            .await
            .map_err(storage)?
            .into_iter()
            .collect();
    let enabled = ids
        .into_iter()
        .filter(|id| explicit.get(id).copied().unwrap_or(settings.new_sessions))
        .collect();
    Ok(PolicyInfo { settings, enabled })
}
#[tauri::command]
pub async fn log_policy(
    center: State<'_, LogCenter>,
    db: State<'_, Storage>,
) -> Result<PolicyInfo> {
    policy_info(center.db().await?, &db).await
}
#[tauri::command]
pub async fn log_policy_save(
    center: State<'_, LogCenter>,
    db: State<'_, Storage>,
    settings: Policy,
    ids: Vec<String>,
    enabled: bool,
) -> Result<PolicyInfo> {
    if !settings.valid() || ids.len() > 10000 {
        return Err("invalid".into());
    }
    let existing: HashSet<String> = sqlx::query_scalar("SELECT id FROM profiles")
        .fetch_all(&db.db)
        .await
        .map_err(storage)?
        .into_iter()
        .collect();
    if ids.iter().any(|id| !existing.contains(id)) {
        return Err("stale".into());
    }
    let logs = center.db().await?;
    let mut tx = logs
        .pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(storage)?;
    let old_body: String = sqlx::query_scalar("SELECT policy FROM log_meta WHERE id=1")
        .fetch_one(&mut *tx)
        .await
        .map_err(storage)?;
    let old: Policy = serde_json::from_str(&old_body).map_err(|_| "storage")?;
    if old.new_sessions != settings.new_sessions {
        for id in &existing {
            sqlx::query("INSERT OR IGNORE INTO log_policy VALUES(?,?)")
                .bind(id)
                .bind(old.new_sessions)
                .execute(&mut *tx)
                .await
                .map_err(storage)?;
        }
    }
    for id in ids {
        sqlx::query("INSERT INTO log_policy VALUES(?,?) ON CONFLICT(profile) DO UPDATE SET enabled=excluded.enabled").bind(id).bind(enabled).execute(&mut *tx).await.map_err(storage)?;
    }
    sqlx::query("UPDATE log_meta SET policy=? WHERE id=1")
        .bind(serde_json::to_string(&settings).map_err(|_| "invalid")?)
        .execute(&mut *tx)
        .await
        .map_err(storage)?;
    prune(&mut tx, None, &settings).await?;
    tx.commit().await.map_err(storage)?;
    policy_info(logs, &db).await
}
async fn insert_source(db: &LogDb, source: &Source, status: &str, owner: &str) -> Result {
    let raw = Zeroizing::new(serde_json::to_vec(source).map_err(|_| "storage")?);
    let body = protection::seal(&format!("log-source:{}", source.id), &raw).map_err(storage)?;
    let remote = !matches!(source.kind, Kind::Terminal | Kind::Snapshot | Kind::Archive);
    let mut tx = db
        .pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(storage)?;
    sqlx::query("UPDATE log_sources SET status='interrupted' WHERE status='running' AND lease<?")
        .bind(now() - LEASE_MS)
        .execute(&mut *tx)
        .await
        .map_err(storage)?;
    let (active, remote_active): (i64, i64) = sqlx::query_as(
        "SELECT count(*),COALESCE(sum(remote),0) FROM log_sources WHERE status='running'",
    )
    .fetch_one(&mut *tx)
    .await
    .map_err(storage)?;
    if active >= MAX_SOURCES as i64 || remote && remote_active >= MAX_REMOTE as i64 {
        return Err("busy".into());
    }
    sqlx::query("DELETE FROM log_sources WHERE id IN (SELECT id FROM log_sources WHERE status<>'running' ORDER BY created DESC,id DESC LIMIT -1 OFFSET ?)").bind(CATALOG_LIMIT-active-1).execute(&mut *tx).await.map_err(storage)?;
    sqlx::query("INSERT INTO log_sources(id,profile,created,body,status,owner,lease,remote) VALUES(?,?,?,?,?,?,?,?)")
        .bind(&source.id).bind(&source.profile_id).bind(source.created).bind(body).bind(status).bind(owner).bind(now()).bind(remote).execute(&mut *tx).await.map_err(storage)?;
    tx.commit().await.map_err(storage)
}
#[tauri::command]
pub async fn log_start(
    center: State<'_, LogCenter>,
    db: State<'_, Storage>,
    sessions: State<'_, Sessions>,
    id: Id,
    kind: Kind,
    automatic: bool,
) -> Result<Option<String>> {
    remote_path(&kind)?;
    if automatic && kind != Kind::Terminal {
        return Err("invalid".into());
    }
    let files = sessions.files(&id)?;
    let (profile_id, name, route) = if files.ssh_requested.load(Relaxed) {
        let identity = crate::ssh_route::checked_route(&db, &files, automatic).await?;
        (
            identity.profile.id.clone(),
            identity.profile.name.clone(),
            identity.stamp(),
        )
    } else {
        if automatic {
            return Ok(None);
        }
        if kind != Kind::Terminal {
            return Err("invalid".into());
        }
        (String::new(), "Local terminal".into(), String::new())
    };
    let logs = center.db().await?;
    if automatic {
        let default = read_policy(logs).await?.new_sessions;
        let enabled =
            sqlx::query_scalar::<_, bool>("SELECT enabled FROM log_policy WHERE profile=?")
                .bind(&profile_id)
                .fetch_optional(&logs.pool)
                .await
                .map_err(storage)?
                .unwrap_or(default);
        if !enabled {
            return Ok(None);
        }
    }
    center.update_rules(&db).await?;
    let stop = center.child()?;
    let mut active = center.0.active.lock().await;
    if files.stop.is_cancelled() || stop.is_cancelled() {
        return Err("closed".into());
    }
    if let Some(old) = active.values().find(|run| {
        run.source.connection_id == id.connection_id
            && run.source.kind == kind
            && !run.stop.is_cancelled()
    }) {
        return Ok(Some(old.source.id.clone()));
    }
    let remote = kind != Kind::Terminal;
    if active.len() >= MAX_SOURCES
        || remote
            && active
                .values()
                .filter(|run| run.source.kind != Kind::Terminal)
                .count()
                >= MAX_REMOTE
        || active
            .values()
            .filter(|run| run.source.connection_id == id.connection_id)
            .count()
            >= 6
    {
        return Err("busy".into());
    }
    let source = Source {
        id: Uuid::new_v4().to_string(),
        profile_id,
        name,
        route,
        kind: kind.clone(),
        created: now(),
        connection_id: id.connection_id,
    };
    let run = Arc::new(Run {
        source,
        stop,
        done: CancellationToken::new(),
        dropped: AtomicU64::new(0),
        credit: Arc::new(tokio::sync::Semaphore::new(CAPTURE_BYTES)),
    });
    insert_source(logs, &run.source, "running", &center.0.owner).await?;
    let rx = if kind == Kind::Terminal {
        let (tx, rx) = mpsc::channel(CAPTURE_PACKETS);
        let mut capture = files.log_capture.lock().map_err(|_| "busy")?;
        if let Some(old) = capture.take() {
            old.run.stop.cancel();
        }
        *capture = Some(Feed {
            run: run.clone(),
            tx,
            offset: 0,
        });
        Some(rx)
    } else {
        None
    };
    let source_id = run.source.id.clone();
    active.insert(source_id.clone(), run.clone());
    drop(active);
    let center = center.inner().clone();
    tokio::spawn(async move {
        let control = run.clone();
        let ended = files.stop.clone();
        let watcher = tokio::spawn(async move {
            tokio::select! {_=ended.cancelled()=>control.stop.cancel(),_=control.done.cancelled()=>{}}
        });
        let lease_center = center.clone();
        let held = run.clone();
        let heartbeat = tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(5));
            loop {
                tokio::select! {_=held.done.cancelled()=>break,_=tick.tick()=>{if let Ok(logs)=lease_center.db().await{let _=sqlx::query("UPDATE log_sources SET lease=?,status='running' WHERE id=? AND owner=?").bind(now()).bind(&held.source.id).bind(&lease_center.0.owner).execute(&logs.pool).await;}}}
            }
        });
        if let Ok(logs) = center.db().await {
            let mut collector = Collector::new(logs, &run.source.id);
            let result = match (&run.source.kind, rx) {
                (Kind::Terminal, Some(rx)) => terminal(rx, &mut collector, &run).await,
                (Kind::File { path, from_start }, _) => {
                    file_follow(&files, path, *from_start, &mut collector, &run.stop).await
                }
                (Kind::Docker { .. } | Kind::Systemd { .. }, _) => {
                    exec_follow(&files, &run.source.kind, &mut collector, &run.stop).await
                }
                _ => Err("invalid".into()),
            };
            let flushed = collector.finish().await;
            let status = if let Err(e) = result.and(flushed) {
                e
            } else {
                "stopped".into()
            };
            heartbeat.abort();
            let _ = heartbeat.await;
            let _ = sqlx::query("UPDATE log_sources SET status=? WHERE id=?")
                .bind(status)
                .bind(&run.source.id)
                .execute(&logs.pool)
                .await;
        }
        if run.source.kind == Kind::Terminal {
            if let Ok(mut feed) = files.log_capture.lock() {
                if feed
                    .as_ref()
                    .is_some_and(|feed| feed.run.source.id == run.source.id)
                {
                    *feed = None;
                }
            }
        }
        center.0.active.lock().await.remove(&run.source.id);
        run.done.cancel();
        watcher.abort();
    });
    Ok(Some(source_id))
}
#[tauri::command]
pub async fn log_stop(center: State<'_, LogCenter>, source: String) -> Result {
    let control = center.0.active.lock().await.get(&source).cloned();
    if let Some(run) = control {
        run.stop.cancel();
        timeout(Duration::from_secs(8), run.done.cancelled())
            .await
            .map_err(|_| "busy")?;
    } else {
        let status: Option<String> =
            sqlx::query_scalar("SELECT status FROM log_sources WHERE id=?")
                .bind(&source)
                .fetch_optional(&center.db().await?.pool)
                .await
                .map_err(storage)?;
        if status.as_deref() == Some("running") {
            return Err("busy".into());
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn log_stop_connection(center: State<'_, LogCenter>, id: Id) -> Result {
    for run in center
        .0
        .active
        .lock()
        .await
        .values()
        .filter(|run| run.source.connection_id == id.connection_id)
    {
        run.stop.cancel();
    }
    Ok(())
}
#[tauri::command]
pub async fn log_sources(center: State<'_, LogCenter>) -> Result<Vec<SourceInfo>> {
    let db = center.db().await?;
    let last = db.last_prune.load(Relaxed);
    let current = now() as u64;
    if current.saturating_sub(last) >= 60000
        && db
            .last_prune
            .compare_exchange(last, current, Relaxed, Relaxed)
            .is_ok()
    {
        let p = read_policy(db).await?;
        let mut tx = db.pool.begin().await.map_err(storage)?;
        prune(&mut tx, None, &p).await?;
        tx.commit().await.map_err(storage)?;
        let _ = sqlx::query("PRAGMA wal_checkpoint(PASSIVE)")
            .execute(&db.pool)
            .await;
    }
    let records=sqlx::query_as::<_,(String,Vec<u8>,String,i64,i64,i64)>("SELECT s.id,s.body,s.status,s.bytes,s.lease,COALESCE((SELECT max(c.id) FROM log_chunks c WHERE c.source=s.id),0) FROM log_sources s ORDER BY s.created DESC,s.id LIMIT 2048").fetch_all(&db.pool).await.map_err(storage)?;
    let descriptions = {
        let mut cached = db.catalog.lock().map_err(|_| "busy")?;
        let current: HashSet<_> = records.iter().map(|r| r.0.as_str()).collect();
        cached.retain(|id, _| current.contains(id.as_str()));
        let mut descriptions = Vec::new();
        for (id, body, status, bytes, lease, watermark) in records {
            let source = if let Some(source) = cached.get(&id) {
                source.clone()
            } else {
                let clear = Zeroizing::new(
                    protection::open(&format!("log-source:{id}"), &body).map_err(storage)?,
                );
                let source: Source = serde_json::from_slice(&clear).map_err(|_| "storage")?;
                cached.insert(id.clone(), source.clone());
                source
            };
            descriptions.push((id, source, status, bytes, lease, watermark));
        }
        descriptions
    };
    let active = center.0.active.lock().await;
    let mut out = Vec::new();
    for (id, source, status, bytes, lease, watermark) in descriptions {
        let running = active.get(&id);
        let foreign = status == "running" && running.is_none() && lease >= now() - LEASE_MS;
        let status = if foreign {
            "otherWindow".into()
        } else if status == "running" && running.is_none() {
            "interrupted".into()
        } else {
            status
        };
        out.push(SourceInfo {
            source,
            active: running.is_some() || foreign,
            controllable: running.is_some(),
            status,
            bytes,
            dropped: running.map_or(0, |run| run.dropped.load(Relaxed)),
            watermark,
        });
    }
    Ok(out)
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cursor {
    at: i64,
    id: i64,
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Filter {
    sources: Vec<String>,
    from: Option<i64>,
    to: Option<i64>,
    level: String,
    query: String,
    regex: bool,
    marked: bool,
    repeats: bool,
    ascending: bool,
    cursor: Option<Cursor>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    id: i64,
    source_id: String,
    at: i64,
    received: i64,
    level: String,
    text: String,
    source_time: Option<String>,
    marked: bool,
    command: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    rows: Vec<Row>,
    next: Option<Cursor>,
    scanned: usize,
}
async fn query(db: &LogDb, f: &Filter) -> Result<Page> {
    if f.sources.len() > 2048
        || f.query.len() > 512
        || !matches!(
            f.level.as_str(),
            "" | "error" | "warn" | "info" | "success" | "debug" | "other"
        )
        || f.from.zip(f.to).is_some_and(|(a, b)| a > b)
    {
        return Err("invalid".into());
    }
    let term = f.query.to_lowercase();
    let re = if f.regex && !term.is_empty() {
        Some(
            regex::RegexBuilder::new(&f.query)
                .case_insensitive(true)
                .size_limit(128 * 1024)
                .dfa_size_limit(128 * 1024)
                .build()
                .map_err(|_| "regex")?,
        )
    } else {
        None
    };
    let mut q=QueryBuilder::<Sqlite>::new("SELECT r.id,r.source,r.chunk,r.slot,r.at,r.received,r.level,r.marked FROM log_rows r WHERE 1=1");
    if !f.sources.is_empty() {
        q.push(" AND r.source IN (");
        let mut sep = q.separated(",");
        for id in &f.sources {
            sep.push_bind(id);
        }
        sep.push_unseparated(")");
    }
    if let Some(from) = f.from {
        q.push(" AND r.at >= ").push_bind(from);
    }
    if let Some(to) = f.to {
        q.push(" AND r.at <= ").push_bind(to);
    }
    if !f.level.is_empty() {
        q.push(" AND r.level = ").push_bind(&f.level);
    }
    if f.marked {
        q.push(" AND r.marked=1");
    }
    if f.repeats {
        q.push(" AND EXISTS (SELECT 1 FROM log_rows d WHERE d.digest=r.digest AND d.id<>r.id)");
    }
    if let Some(c) = &f.cursor {
        let op = if f.ascending { ">" } else { "<" };
        q.push(" AND (r.at,r.id) ")
            .push(op)
            .push(" (")
            .push_bind(c.at)
            .push(",")
            .push_bind(c.id)
            .push(")");
    }
    q.push(if f.ascending {
        " ORDER BY r.at,r.id LIMIT 1501"
    } else {
        " ORDER BY r.at DESC,r.id DESC LIMIT 1501"
    });
    type Index = (i64, String, i64, i64, i64, i64, String, bool);
    let candidates = q
        .build_query_as::<Index>()
        .fetch_all(&db.pool)
        .await
        .map_err(storage)?;
    let total = candidates.len();
    let mut rows = Vec::new();
    let mut next = None;
    let mut scanned = 0;
    let mut cache = HashMap::<i64, Vec<Line>>::new();
    for (id, source_id, chunk, slot, at, received, level, marked) in
        candidates.into_iter().take(1500)
    {
        scanned += 1;
        next = Some(Cursor { at, id });
        if !cache.contains_key(&chunk) {
            let data = sqlx::query_as::<_, (String, Vec<u8>)>(
                "SELECT nonce,body FROM log_chunks WHERE id=? AND source=?",
            )
            .bind(chunk)
            .bind(&source_id)
            .fetch_optional(&db.pool)
            .await
            .map_err(storage)?;
            let Some((nonce, blob)) = data else { continue };
            let ctx = format!("log:{source_id}:{nonce}");
            let clear = tokio::task::spawn_blocking(move || protection::open(&ctx, &blob))
                .await
                .map_err(|_| "storage")?
                .map_err(storage)?;
            let values: Vec<Line> =
                serde_json::from_slice(&Zeroizing::new(clear)).map_err(|_| "storage")?;
            if cache.len() >= 48 {
                cache.clear();
            }
            cache.insert(chunk, values);
        }
        let line = cache
            .get(&chunk)
            .and_then(|v| v.get(slot as usize))
            .ok_or("storage")?;
        let matches = |text: &str| {
            re.as_ref()
                .map_or_else(|| text.to_lowercase().contains(&term), |r| r.is_match(text))
        };
        if !term.is_empty()
            && !matches(&line.text)
            && !line
                .command
                .as_ref()
                .is_some_and(|command| matches(command))
        {
            continue;
        }
        rows.push(Row {
            id,
            source_id,
            at,
            received,
            level,
            text: line.text.clone(),
            source_time: line.source_time.clone(),
            marked,
            command: line.command.clone(),
        });
        if rows.len() >= 100 {
            break;
        }
    }
    if scanned >= total {
        next = None;
    }
    Ok(Page {
        rows,
        next,
        scanned,
    })
}
#[tauri::command]
pub async fn log_query(center: State<'_, LogCenter>, filter: Filter) -> Result<Page> {
    query(center.db().await?, &filter).await
}
#[tauri::command]
pub async fn log_bookmark(center: State<'_, LogCenter>, id: i64, marked: bool) -> Result {
    sqlx::query("UPDATE log_rows SET marked=? WHERE id=?")
        .bind(marked)
        .bind(id)
        .execute(&center.db().await?.pool)
        .await
        .map_err(storage)?;
    Ok(())
}
#[tauri::command]
pub async fn log_remove(center: State<'_, LogCenter>, source: String) -> Result {
    if center.0.active.lock().await.contains_key(&source) {
        return Err("busy".into());
    }
    let db = center.db().await?;
    let result =
        sqlx::query("DELETE FROM log_sources WHERE id=? AND (status<>'running' OR lease<?)")
            .bind(source)
            .bind(now() - LEASE_MS)
            .execute(&db.pool)
            .await
            .map_err(storage)?;
    if result.rows_affected() == 0 {
        return Err("busy".into());
    }
    Ok(())
}
async fn import_text(
    db: &LogDb,
    profile_id: String,
    name: String,
    route: String,
    kind: Kind,
    text: String,
) -> Result<String> {
    if text.is_empty() || text.len() > 512 * 1024 || name.is_empty() || name.len() > 256 {
        return Err("invalid".into());
    }
    let source = Source {
        id: Uuid::new_v4().to_string(),
        profile_id,
        name,
        route,
        kind,
        created: now(),
        connection_id: String::new(),
    };
    insert_source(db, &source, "running", "").await?;
    let mut collector = Collector::new(db, &source.id);
    let result = async {
        collector.feed(text.as_bytes()).await?;
        collector.feed(b"\n").await?;
        collector.finish().await
    }
    .await;
    sqlx::query("UPDATE log_sources SET status=? WHERE id=?")
        .bind(if result.is_ok() { "stopped" } else { "storage" })
        .bind(&source.id)
        .execute(&db.pool)
        .await
        .map_err(storage)?;
    result?;
    Ok(source.id)
}
#[tauri::command]
pub async fn log_import_text(
    center: State<'_, LogCenter>,
    db: State<'_, Storage>,
    sessions: State<'_, Sessions>,
    id: Option<Id>,
    name: String,
    text: String,
    profile_id: Option<String>,
) -> Result<String> {
    let (profile, name, route) = if let Some(id) = id {
        let files = sessions.files(&id)?;
        if files.ssh_requested.load(Relaxed) {
            let identity = crate::ssh_route::checked_route(&db, &files, false).await?;
            (
                identity.profile.id.clone(),
                format!("{} · {}", identity.profile.name, name),
                identity.stamp(),
            )
        } else {
            (String::new(), name, String::new())
        }
    } else if let Some(profile) = profile_id {
        let saved = crate::storage::list(&db)
            .await?
            .into_iter()
            .find(|p| p.id == profile);
        (saved.map_or(String::new(), |p| p.id), name, String::new())
    } else {
        (String::new(), name, String::new())
    };
    let logs = center.db().await?;
    center.update_rules(&db).await?;
    import_text(logs, profile, name, route, Kind::Snapshot, text).await
}
#[tauri::command]
pub async fn log_import_archive(
    center: State<'_, LogCenter>,
    db: State<'_, Storage>,
    scope: String,
    id: i64,
    name: String,
) -> Result<String> {
    let content = crate::journal::archived_output(db, scope, id).await?;
    import_text(
        center.db().await?,
        String::new(),
        name,
        String::new(),
        Kind::Archive,
        content,
    )
    .await
}
#[tauri::command]
pub async fn log_export(
    center: State<'_, LogCenter>,
    security: State<'_, crate::lock::Security>,
    mut filter: Filter,
    json: bool,
) -> Result<usize> {
    let path = {
        #[cfg(debug_assertions)]
        let fixture = std::env::var_os("TIDETERM_TEST_DIR").map(|dir| {
            PathBuf::from(dir).join(if json {
                "fixture-log.jsonl"
            } else {
                "fixture-log.txt"
            })
        });
        #[cfg(not(debug_assertions))]
        let fixture: Option<PathBuf> = None;
        if let Some(path) = fixture {
            path
        } else {
            let Some(file) = rfd::AsyncFileDialog::new()
                .set_file_name(if json {
                    "TideTerm-log.jsonl"
                } else {
                    "TideTerm-log.txt"
                })
                .save_file()
                .await
            else {
                return Ok(0);
            };
            file.path().to_owned()
        }
    };
    let db = center.db().await?;
    filter.cursor = None;
    let mut text = Vec::new();
    let mut count = 0;
    // Scan work is bounded as well as the exported result.
    for _ in 0..150 {
        if security.locked() {
            return Err("locked".into());
        }
        let page = query(db, &filter).await?;
        for row in page.rows {
            let line = if json {
                serde_json::to_string(&row).map_err(|_| "storage")?
            } else {
                format!("{} [{}] {} {}", row.at, row.level, row.source_id, row.text)
            };
            if count >= 10000 || text.len() + line.len() > 16 * 1024 * 1024 {
                return Err("large".into());
            }
            text.extend_from_slice(line.as_bytes());
            text.push(b'\n');
            count += 1;
        }
        filter.cursor = page.next;
        if filter.cursor.is_none() {
            break;
        }
    }
    if filter.cursor.is_some() {
        return Err("large".into());
    }
    if security.locked() {
        return Err("locked".into());
    }
    tokio::task::spawn_blocking(move || crate::commands::publish_terminal_output(&path, &text))
        .await
        .map_err(|_| "write")??;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fragmented_json_and_escape_sequences() {
        let mut parser = Parser::default();
        assert!(parser
            .feed(b"\x1b[31m{\"level\":\"warn\",\"message\":\"fixture")
            .is_empty());
        let rows = parser.feed(b"\"}\x1b[0m\r\nnormal\n{\"password\":\"synthetic\"}\n");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].level, "warn");
        assert_eq!(rows[1].text, "normal");
        assert!(!rows[2].text.contains("synthetic"));
        let command = parser.feed(b"root@fixture:/app# pwd\r\noutput fixture\r\n");
        assert_eq!(command[1].command.as_deref(), Some("pwd"));
        parser.feed(b"\x1b[?1049hignored\n\x1b[?1049l");
        assert_eq!(parser.feed(b"info fixture\n").len(), 1);
    }
    #[tokio::test]
    #[cfg(windows)]
    async fn encrypted_search_bookmark_and_pruning() {
        let root = tempfile::tempdir().unwrap();
        let db = create_db(root.path()).await.unwrap();
        let id = import_text(
            &db,
            "p".into(),
            "fixture".into(),
            "route".into(),
            Kind::Snapshot,
            "info visible fixture\nwarn repeated\nwarn repeated\npassword=synthetic\n".into(),
        )
        .await
        .unwrap();
        let page = query(
            &db,
            &Filter {
                sources: vec![id.clone()],
                level: "warn".into(),
                query: "rep.*ed".into(),
                regex: true,
                repeats: true,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(page.rows.len(), 2);
        sqlx::query("UPDATE log_rows SET marked=1 WHERE id=?")
            .bind(page.rows[0].id)
            .execute(&db.pool)
            .await
            .unwrap();
        assert_eq!(
            query(
                &db,
                &Filter {
                    marked: true,
                    ..Default::default()
                }
            )
            .await
            .unwrap()
            .rows
            .len(),
            1
        );
        let blob: Vec<u8> = sqlx::query_scalar("SELECT body FROM log_chunks LIMIT 1")
            .fetch_one(&db.pool)
            .await
            .unwrap();
        assert!(!String::from_utf8_lossy(&blob).contains("visible fixture"));
        sqlx::query("UPDATE log_chunks SET created=0")
            .execute(&db.pool)
            .await
            .unwrap();
        let mut tx = db.pool.begin().await.unwrap();
        prune(&mut tx, None, &Policy::default()).await.unwrap();
        tx.commit().await.unwrap();
        assert!(query(&db, &Filter::default())
            .await
            .unwrap()
            .rows
            .is_empty());
    }
    #[test]
    fn small_fragments_do_not_exhaust_the_byte_budget() {
        let run = Arc::new(Run {
            source: Source {
                id: "fixture".into(),
                profile_id: String::new(),
                name: "fixture".into(),
                route: String::new(),
                kind: Kind::Terminal,
                created: now(),
                connection_id: "fixture".into(),
            },
            stop: CancellationToken::new(),
            done: CancellationToken::new(),
            dropped: AtomicU64::new(0),
            credit: Arc::new(tokio::sync::Semaphore::new(CAPTURE_BYTES)),
        });
        let (tx, mut rx) = mpsc::channel(CAPTURE_PACKETS);
        let mut feed = Feed {
            run: run.clone(),
            tx,
            offset: 0,
        };
        for _ in 0..256 {
            feed.push(b"fragment");
        }
        assert_eq!(run.dropped.load(Relaxed), 0);
        assert_eq!(run.credit.available_permits(), CAPTURE_BYTES - 256 * 8);
        for _ in 0..256 {
            let packet = rx.try_recv().unwrap();
            assert_eq!(packet.body, b"fragment");
        }
        assert_eq!(run.credit.available_permits(), CAPTURE_BYTES);
        for _ in 0..16 {
            feed.push(&vec![0; 32768]);
        }
        feed.push(b"overflow");
        assert_eq!(run.dropped.load(Relaxed), 8);
    }
    #[tokio::test]
    #[cfg(windows)]
    async fn active_source_survives_another_window_opening() {
        let root = tempfile::tempdir().unwrap();
        let first = create_db(root.path()).await.unwrap();
        let source = Source {
            id: Uuid::new_v4().to_string(),
            profile_id: "fixture".into(),
            name: "fixture".into(),
            route: String::new(),
            kind: Kind::Terminal,
            created: now(),
            connection_id: "fixture".into(),
        };
        insert_source(&first, &source, "running", "window-a")
            .await
            .unwrap();
        let second = create_db(root.path()).await.unwrap();
        let status: String = sqlx::query_scalar("SELECT status FROM log_sources WHERE id=?")
            .bind(&source.id)
            .fetch_one(&second.pool)
            .await
            .unwrap();
        assert_eq!(status, "running");
        sqlx::query("UPDATE log_sources SET lease=0 WHERE id=?")
            .bind(&source.id)
            .execute(&first.pool)
            .await
            .unwrap();
        let third = create_db(root.path()).await.unwrap();
        let status: String = sqlx::query_scalar("SELECT status FROM log_sources WHERE id=?")
            .bind(&source.id)
            .fetch_one(&third.pool)
            .await
            .unwrap();
        assert_eq!(status, "interrupted");
    }
}
