use crate::session::{Event, Id, Input, Result, Sessions, Target};
use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};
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
pub async fn shutdown_sessions(
    s: State<'_, Sessions>,
    batch: State<'_, crate::batch_run::BatchState>,
    deploy: State<'_, crate::deploy_run::DeployState>,
) -> Result<bool> {
    tokio::join!(batch.stop(), deploy.stop());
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
        .set_title(crate::locale::text(
            "选择本地私钥",
            "Select local private key",
        ))
        .pick_file()
        .await
        .map(|f| f.path().to_string_lossy().into_owned())
}

pub(crate) fn publish_terminal_output(path: &Path, bytes: &[u8]) -> Result {
    let parent = path.parent().ok_or("write")?;
    let mut output = tempfile::NamedTempFile::new_in(parent).map_err(|_| "write")?;
    output.write_all(bytes).map_err(|_| "write")?;
    output.as_file().sync_all().map_err(|_| "write")?;
    output.persist_noclobber(path).map_err(|error| {
        if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            "exists"
        } else {
            "write"
        }
    })?;
    Ok(())
}

async fn terminal_output_destination(raw: bool) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        return Some(PathBuf::from(dir).join(if raw {
            "fixture-terminal-raw.txt"
        } else {
            "fixture-terminal-formatted.txt"
        }));
    }
    rfd::AsyncFileDialog::new()
        .set_title(crate::locale::text("保存终端输出", "Save terminal output"))
        .set_file_name(if raw {
            "TideTerm-output.txt"
        } else {
            "TideTerm-formatted.txt"
        })
        .add_filter(
            crate::locale::text("文本文件", "Text files"),
            &["txt", "log"],
        )
        .save_file()
        .await
        .map(|file| file.path().to_path_buf())
}

#[tauri::command]
pub async fn export_terminal_output(
    security: State<'_, crate::lock::Security>,
    text: String,
    raw: bool,
) -> Result<bool> {
    if security.locked() {
        return Err("locked".into());
    }
    if text.is_empty() || text.len() > 64 * 1024 * 1024 {
        return Err("large".into());
    }
    let Some(path) = terminal_output_destination(raw).await else {
        return Ok(false);
    };
    if security.locked() {
        return Err("locked".into());
    }
    tokio::task::spawn_blocking(move || publish_terminal_output(&path, text.as_bytes()))
        .await
        .map_err(|_| "write")??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_output_export_does_not_overwrite() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("log.txt");
        let original = "中文\n{\"id\":900719925474099312345}".as_bytes();
        publish_terminal_output(&path, original).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(
            publish_terminal_output(&path, b"different"),
            Err("exists".into())
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
    }
}
