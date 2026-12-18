//! Optional bounded, metadata-only operation audit. Free-form command, file,
//! terminal and credential content is never accepted by this interface.
use crate::{
    session::{Id, Result, Sessions},
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Event {
    RiskApproved,
    RiskCancelled,
    ReadOnlyOpen,
    FileChange,
    TransferWrite,
    JobChange,
    TunnelOpen,
    HostTrustCleared,
    Locked,
    Unlocked,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditRow {
    time: i64,
    event: String,
    profile: String,
}
#[derive(Serialize)]
pub struct AuditStatus {
    enabled: bool,
    rows: Vec<AuditRow>,
}

pub async fn init(db: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS audit_policy(id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL)").execute(db).await?;
    sqlx::query("INSERT OR IGNORE INTO audit_policy VALUES(1,0)")
        .execute(db)
        .await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS operation_audit(id INTEGER PRIMARY KEY, time INTEGER NOT NULL, event TEXT NOT NULL, profile TEXT NOT NULL)").execute(db).await?;
    Ok(())
}

pub async fn record(s: &Storage, event: Event, profile: Option<&str>) {
    let id = profile
        .filter(|v| uuid::Uuid::parse_str(v).is_ok())
        .unwrap_or_default();
    let label = match serde_json::to_value(event) {
        Ok(serde_json::Value::String(v)) => v,
        _ => return,
    };
    // An audit storage failure is reported through the existing numeric diagnostic
    // event. It does not cause a confirmed remote operation to execute twice.
    let result = async {
        let enabled: bool = sqlx::query_scalar("SELECT enabled FROM audit_policy WHERE id=1").fetch_one(&s.db).await?;
        if !enabled { return Ok::<_, sqlx::Error>(()); }
        let mut tx = s.db.begin_with("BEGIN IMMEDIATE").await?;
        let n = sqlx::query("INSERT INTO operation_audit(time,event,profile) SELECT unixepoch(),?,? FROM audit_policy WHERE id=1 AND enabled=1")
            .bind(label).bind(id).execute(&mut *tx).await?.rows_affected();
        if n != 0 { sqlx::query("DELETE FROM operation_audit WHERE id NOT IN (SELECT id FROM operation_audit ORDER BY id DESC LIMIT 2000)").execute(&mut *tx).await?; }
        tx.commit().await
    }.await;
    if result.is_err() {
        crate::diagnostics::record(crate::diagnostics::Record::Error);
    }
}

#[tauri::command]
pub async fn audit_status(s: State<'_, Storage>) -> Result<AuditStatus> {
    let enabled: bool = sqlx::query_scalar("SELECT enabled FROM audit_policy WHERE id=1")
        .fetch_one(&s.db)
        .await
        .map_err(|_| "storage")?;
    let rows: Vec<(i64, String, String)> =
        sqlx::query_as("SELECT time,event,profile FROM operation_audit ORDER BY id DESC")
            .fetch_all(&s.db)
            .await
            .map_err(|_| "storage")?;
    Ok(AuditStatus {
        enabled,
        rows: rows
            .into_iter()
            .map(|(time, event, profile)| AuditRow {
                time,
                event,
                profile,
            })
            .collect(),
    })
}

#[tauri::command]
pub async fn audit_enabled(s: State<'_, Storage>, enabled: bool) -> Result {
    sqlx::query("UPDATE audit_policy SET enabled=? WHERE id=1")
        .bind(enabled)
        .execute(&s.db)
        .await
        .map_err(|_| "storage")?;
    Ok(())
}

#[tauri::command]
pub async fn audit_clear(s: State<'_, Storage>) -> Result {
    sqlx::query("DELETE FROM operation_audit")
        .execute(&s.db)
        .await
        .map_err(|_| "storage")?;
    Ok(())
}

#[tauri::command]
pub async fn audit_risk(
    s: State<'_, Storage>,
    sessions: State<'_, Sessions>,
    id: Id,
    approved: bool,
) -> Result {
    let files = sessions.files(&id)?;
    let profile = files.profile.get().ok_or("closed")?;
    record(
        &s,
        if approved {
            Event::RiskApproved
        } else {
            Event::RiskCancelled
        },
        Some(&profile.id),
    )
    .await;
    Ok(())
}
