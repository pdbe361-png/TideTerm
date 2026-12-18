use crate::{session::Result, storage::Storage};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Clone, Serialize, Deserialize)]
pub struct HostPin {
    host: String,
    port: u16,
    fingerprint: String,
}

#[tauri::command]
pub async fn host_pins(s: State<'_, Storage>) -> Result<Vec<HostPin>> {
    let rows: Vec<(String, u16, String)> = sqlx::query_as(
        "SELECT host,port,fingerprint FROM known_hosts ORDER BY host COLLATE NOCASE,port",
    )
    .fetch_all(&s.db)
    .await
    .map_err(|_| "storage")?;
    Ok(rows
        .into_iter()
        .map(|(host, port, fingerprint)| HostPin {
            host,
            port,
            fingerprint,
        })
        .collect())
}

#[tauri::command]
pub async fn forget_host_pin(s: State<'_, Storage>, expected: HostPin) -> Result {
    if expected.host.is_empty()
        || expected.host.len() > 255
        || expected.port == 0
        || expected.fingerprint.len() > 256
    {
        return Err("invalid".into());
    }
    let changed = sqlx::query("DELETE FROM known_hosts WHERE host=? AND port=? AND fingerprint=?")
        .bind(expected.host)
        .bind(expected.port)
        .bind(expected.fingerprint)
        .execute(&s.db)
        .await
        .map_err(|_| "storage")?
        .rows_affected();
    if changed != 1 {
        return Err("stale".into());
    }
    crate::audit::record(&s, crate::audit::Event::HostTrustCleared, None).await;
    Ok(())
}
