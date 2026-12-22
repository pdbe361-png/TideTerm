//! Encrypted, bounded batch history. Runtime parameter values are never part
//! of the persisted record. A durable running row precedes its SSH request.
use crate::{
    batch_run::{Output, Phase, Snapshot},
    protection,
    session::Result,
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::State;

const MAX_RUNS: i64 = 100;
const MAX_BYTES: i64 = 32 * 1024 * 1024;
const DAYS: i64 = 30;
const OUTPUT_BYTES: usize = 8192;
fn cutoff() -> i64 {
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    at - DAYS * 86_400_000
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Record {
    pub snapshot: Snapshot,
    pub stamps: Vec<String>,
    pub outputs: Vec<Option<Output>>,
    pub owner: u32,
    pub updated: u64,
    pub keep_output: bool,
}
impl Record {
    fn valid(&self) -> bool {
        self.snapshot.rows.len() == self.stamps.len()
            && self.outputs.len() == self.stamps.len()
            && self.stamps.len() <= crate::batch_catalog::MAX_TARGETS
    }
    fn normalize(&mut self) {
        if self.snapshot.ended_at.is_some() || owner_running(self.owner) {
            return;
        }
        for row in &mut self.snapshot.rows {
            match row.phase {
                Phase::Running => row.phase = Phase::Unknown,
                Phase::Pending => row.phase = Phase::NotStarted,
                _ => continue,
            }
            row.reason = "interrupted".into();
            row.finished_at = Some(self.updated);
        }
        self.snapshot.ended_at = Some(self.updated);
        self.snapshot.paused = false;
        self.snapshot.stop_reason = "interrupted".into();
    }
}

#[cfg(windows)]
pub(crate) fn owner_running(pid: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, STILL_ACTIVE},
        System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return GetLastError() != ERROR_INVALID_PARAMETER;
        }
        let mut code = 0;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok == 0 || code == STILL_ACTIVE as u32
    }
}
#[cfg(not(windows))]
pub(crate) fn owner_running(_pid: u32) -> bool {
    true
}

fn recognized_sensitive(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    [
        "password",
        "passwd",
        "private key",
        "private_key",
        "private-key",
        "-----begin ",
        "bearer ",
        "authorization:",
        "token=",
        "--token",
        "api_key",
        "api-key",
        "apikey",
        "secret=",
        "secret:",
        "access_key",
        "credential",
        "sshpass",
    ]
    .iter()
    .any(|s| lower.contains(s))
        || line.split_whitespace().any(|word| {
            word.len() >= 48
                && word
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"+/=_-".contains(&c))
        })
}

fn sanitized(text: &str) -> String {
    let mut result = String::new();
    for line in text.split_inclusive('\n') {
        let cleaned = if recognized_sensitive(line) {
            "[redacted]\n".to_owned()
        } else {
            line.chars()
                .map(|c| {
                    if c.is_control() && !matches!(c, '\t' | '\r' | '\n') {
                        '�'
                    } else {
                        c
                    }
                })
                .collect()
        };
        let remaining = OUTPUT_BYTES.saturating_sub(result.len());
        if cleaned.len() > remaining {
            let limit = cleaned.floor_char_boundary(remaining);
            result.push_str(&cleaned[..limit]);
            break;
        }
        result.push_str(&cleaned);
    }
    result
}

pub(crate) fn retained(output: &Output, has_secret: bool, enabled: bool) -> Option<Output> {
    if !enabled || has_secret {
        return None;
    }
    Some(Output {
        stdout: sanitized(&output.stdout),
        stderr: sanitized(&output.stderr),
    })
}

pub async fn init(db: &sqlx::SqlitePool) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("CREATE TABLE IF NOT EXISTS batch_history(run TEXT PRIMARY KEY,started INTEGER NOT NULL,updated INTEGER NOT NULL,bytes INTEGER NOT NULL,body BLOB NOT NULL)").execute(db).await?;
    sqlx::query("DELETE FROM batch_history WHERE updated < ?")
        .bind(cutoff())
        .execute(db)
        .await?;
    Ok(())
}

pub(crate) async fn write(store: &Storage, record: Record) -> Result {
    if !record.valid() {
        return Err("invalid".into());
    }
    let run = record.snapshot.run.clone();
    let started = record.snapshot.started_at as i64;
    let updated = record.updated as i64;
    let domain = format!("batch-history:{run}");
    let body = tokio::task::spawn_blocking(move || {
        let raw = serde_json::to_vec(&record).map_err(|_| "storage")?;
        protection::seal(&domain, &raw).map_err(|_| "storage")
    })
    .await
    .map_err(|_| "storage")??;
    let bytes = body.len() as i64;
    if bytes > MAX_BYTES {
        return Err("limit".into());
    }
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    sqlx::query("INSERT INTO batch_history(run,started,updated,bytes,body) VALUES(?,?,?,?,?) ON CONFLICT(run) DO UPDATE SET updated=excluded.updated,bytes=excluded.bytes,body=excluded.body WHERE batch_history.updated<=excluded.updated")
        .bind(&run).bind(started).bind(updated).bind(bytes).bind(body).execute(&mut *tx).await.map_err(|_|"storage")?;
    sqlx::query("DELETE FROM batch_history WHERE updated < ?")
        .bind(updated - DAYS * 86_400_000)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    sqlx::query("DELETE FROM batch_history WHERE run IN (SELECT run FROM (SELECT run,row_number() OVER (ORDER BY updated DESC,run) AS position,sum(bytes) OVER (ORDER BY updated DESC,run) AS budget FROM batch_history) WHERE position>? OR budget>?)")
        .bind(MAX_RUNS).bind(MAX_BYTES).execute(&mut *tx).await.map_err(|_|"storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(())
}

fn decode(run: &str, body: &[u8]) -> Result<Record> {
    let raw = protection::open(&format!("batch-history:{run}"), body).map_err(|_| "storage")?;
    let mut record: Record = serde_json::from_slice(&raw).map_err(|_| "storage")?;
    if record.snapshot.run != run || !record.valid() {
        return Err("storage".into());
    }
    record.normalize();
    Ok(record)
}

pub(crate) async fn read(store: &Storage, run: &str) -> Result<Record> {
    let body: Vec<u8> =
        sqlx::query_scalar("SELECT body FROM batch_history WHERE run=? AND updated>=?")
            .bind(run)
            .bind(cutoff())
            .fetch_optional(&store.db)
            .await
            .map_err(|_| "storage")?
            .ok_or("stale")?;
    let run = run.to_owned();
    tokio::task::spawn_blocking(move || decode(&run, &body))
        .await
        .map_err(|_| "storage")?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    run: String,
    name: String,
    started_at: u64,
    ended_at: Option<u64>,
    target_count: usize,
    targets: Vec<String>,
    succeeded: usize,
    failed: usize,
    unknown: usize,
    not_run: usize,
    has_output: bool,
    interrupted: bool,
}
impl From<Record> for Summary {
    fn from(record: Record) -> Self {
        let s = record.snapshot;
        let count = |phase: Phase| s.rows.iter().filter(|r| r.phase == phase).count();
        Self {
            run: s.run.clone(),
            name: s.name.clone(),
            started_at: s.started_at,
            ended_at: s.ended_at,
            target_count: s.rows.len(),
            targets: s
                .rows
                .iter()
                .map(|row| format!("{} {}", row.target.name, row.target.endpoint))
                .collect(),
            succeeded: count(Phase::Succeeded),
            failed: count(Phase::Failed),
            unknown: count(Phase::Unknown),
            not_run: count(Phase::NotStarted) + count(Phase::Cancelled) + count(Phase::Skipped),
            has_output: record.outputs.iter().any(Option::is_some),
            interrupted: s.stop_reason == "interrupted",
        }
    }
}

#[tauri::command]
pub async fn batch_history_list(db: State<'_, Storage>) -> Result<Vec<Summary>> {
    let rows: Vec<(String, Vec<u8>)> = sqlx::query_as(
        "SELECT run,body FROM batch_history WHERE updated>=? ORDER BY started DESC LIMIT ?",
    )
    .bind(cutoff())
    .bind(MAX_RUNS)
    .fetch_all(&db.db)
    .await
    .map_err(|_| "storage")?;
    tokio::task::spawn_blocking(move || {
        rows.into_iter()
            .map(|(run, body)| decode(&run, &body).map(Summary::from))
            .collect()
    })
    .await
    .map_err(|_| "storage")?
}

#[tauri::command]
pub async fn batch_history_read(db: State<'_, Storage>, run: String) -> Result<Snapshot> {
    Ok(read(&db, &run).await?.snapshot)
}
#[tauri::command]
pub async fn batch_history_output(
    db: State<'_, Storage>,
    run: String,
    profile_id: String,
) -> Result<Option<Output>> {
    let record = read(&db, &run).await?;
    let index = record
        .snapshot
        .rows
        .iter()
        .position(|row| row.target.profile_id == profile_id)
        .ok_or("stale")?;
    Ok(record.outputs[index].clone())
}

pub(crate) fn csv(value: &str) -> String {
    let trimmed = value.trim_start();
    let prefix = if trimmed.starts_with(['=', '+', '-', '@']) || value.starts_with(['\t', '\r']) {
        "'"
    } else {
        ""
    };
    format!("\"{}{}\"", prefix, value.replace('"', "\"\""))
}

pub(crate) async fn destination(name: &str, extension: &str) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        return Some(PathBuf::from(dir).join(format!("fixture-{name}.{extension}")));
    }
    rfd::AsyncFileDialog::new()
        .set_title(crate::locale::text(
            "保存运维结果",
            "Save operations results",
        ))
        .set_file_name(format!("TideTerm-{name}.{extension}"))
        .add_filter(extension, &[extension])
        .save_file()
        .await
        .map(|file| file.path().to_path_buf())
}

#[tauri::command]
pub async fn batch_history_export(
    db: State<'_, Storage>,
    security: State<'_, crate::lock::Security>,
    runs: Vec<String>,
    format: String,
    include_output: bool,
) -> Result<bool> {
    if security.locked()
        || runs.is_empty()
        || runs.len() > 20
        || !matches!(format.as_str(), "csv" | "json")
    {
        return Err("invalid".into());
    }
    let mut json = Vec::new();
    let mut table = String::from(
        "task,run,profile,target,endpoint,status,startedAt,finishedAt,elapsedMs,exitCode,reason",
    );
    if include_output {
        table.push_str(",stdout,stderr");
    }
    table.push('\n');
    for id in runs {
        let record = read(&db, &id).await?;
        let snapshot = record.snapshot;
        for (index, row) in snapshot.rows.iter().enumerate() {
            let output = if include_output {
                record.outputs[index].as_ref()
            } else {
                None
            };
            let phase = serde_json::to_value(row.phase)
                .map_err(|_| "invalid")?
                .as_str()
                .unwrap_or("")
                .to_owned();
            if format == "json" {
                json.push(serde_json::json!({"task":snapshot.name,"run":id,"target":row.target,"status":phase,"startedAt":row.started_at,"finishedAt":row.finished_at,"elapsedMs":row.elapsed_ms,"exitCode":row.exit_code,"reason":row.reason,"output":output}));
            } else {
                let mut cells = vec![
                    csv(&snapshot.name),
                    csv(&id),
                    csv(&row.target.profile_id),
                    csv(&row.target.name),
                    csv(&row.target.endpoint),
                    csv(&phase),
                    row.started_at.map_or(String::new(), |v| v.to_string()),
                    row.finished_at.map_or(String::new(), |v| v.to_string()),
                    row.elapsed_ms.to_string(),
                    row.exit_code.map_or(String::new(), |v| v.to_string()),
                    csv(&row.reason),
                ];
                if include_output {
                    cells.push(csv(output.map_or("", |v| &v.stdout)));
                    cells.push(csv(output.map_or("", |v| &v.stderr)));
                }
                table.push_str(&cells.join(","));
                table.push('\n');
            }
        }
    }
    let bytes = if format == "json" {
        serde_json::to_vec_pretty(&json).map_err(|_| "storage")?
    } else {
        table.into_bytes()
    };
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("limit".into());
    }
    let Some(path) = destination("batch-results", &format).await else {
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retained_output_and_csv() {
        let output = Output {
            stdout: "ordinary\nAuthorization: Bearer fixture\nend\n".into(),
            stderr: "secret=value".into(),
        };
        assert!(retained(&output, true, true).is_none());
        assert!(retained(&output, false, false).is_none());
        let safe = retained(&output, false, true).unwrap();
        assert_eq!(safe.stdout, "ordinary\n[redacted]\nend\n");
        assert!(!safe.stderr.contains("value"));
        assert_eq!(csv("=SUM(A1:A2)"), "\"'=SUM(A1:A2)\"");
        assert!(sanitized(&"中".repeat(5000)).len() <= OUTPUT_BYTES);
    }
}
