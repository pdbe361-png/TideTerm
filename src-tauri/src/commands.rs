use crate::session::{Event, Id, Input, Result, Sessions, Target};
use std::sync::Arc;
use tauri::{ipc::Channel, State};

#[tauri::command]
pub async fn open_session(
    s: State<'_, Sessions>,
    db: State<'_, crate::storage::Storage>,
    id: Id,
    target: Target,
    events: Channel<Event>,
) -> Result {
    let readonly_profile = match &target {
        Target::Ssh {
            profile,
            read_only: true,
            ..
        } => Some(profile.id.clone()),
        _ => None,
    };
    s.open(
        id,
        target,
        Arc::new(move |ev| events.send(ev).map_err(|_| "closed".into())),
    )?;
    if let Some(profile) = readonly_profile {
        crate::audit::record(&db, crate::audit::Event::ReadOnlyOpen, Some(&profile)).await;
    }
    Ok(())
}
#[tauri::command]
pub async fn write_input(s: State<'_, Sessions>, id: Id, data: Vec<u8>) -> Result {
    s.write(&id, Input::Data(data)).await
}
#[tauri::command]
pub async fn resize_pty(s: State<'_, Sessions>, id: Id, cols: u16, rows: u16) -> Result {
    if cols == 0 || rows == 0 {
        return Ok(());
    }
    s.write(&id, Input::Resize(cols, rows)).await
}
#[tauri::command]
pub fn ack(s: State<'_, Sessions>, id: Id, end: u64) -> Result {
    s.acknowledge(&id, end)
}
#[tauri::command]
pub async fn close_session(s: State<'_, Sessions>, id: Id) -> Result {
    s.close(&id).await
}
#[tauri::command]
pub async fn shutdown_sessions(s: State<'_, Sessions>) -> Result<bool> {
    s.shutdown().await
}
#[tauri::command]
pub fn active_tasks(s: State<'_, Sessions>) -> usize {
    s.count()
}
#[tauri::command]
pub fn reply(
    s: State<'_, Sessions>,
    id: Id,
    request: String,
    answers: Option<Vec<String>>,
) -> Result {
    s.reply(&id, &request, answers)
}
#[tauri::command]
pub async fn select_key() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title(crate::locale::text("选择本地私钥", "Select local private key"))
        .pick_file()
        .await
        .map(|f| f.path().to_string_lossy().into_owned())
}
