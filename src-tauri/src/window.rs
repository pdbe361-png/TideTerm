use crate::{
    session::Result,
    storage::{self, Storage},
};
use std::process::Command;
use tauri::State;

const DETACHED: &str = "--tideterm-window";

// The child receives only a profile id. No session credentials, buffers or
// open connection handles are transferred. An empty id means a local echo tab.
#[tauri::command]
pub fn window_entry(scope: State<'_, crate::scope::Scope>) -> Option<String> {
    scope.options.entry.clone()
}

#[tauri::command]
pub async fn open_window(
    s: State<'_, Storage>,
    scope: State<'_, crate::scope::Scope>,
    id: Option<String>,
) -> Result<u32> {
    let mut child = Command::new(std::env::current_exe().map_err(|_| "window")?);
    scope.options.args_for(&mut child);
    child.arg(DETACHED);
    if let Some(id) = id {
        if !crate::organizer::short(&id, 128)
            || !storage::list(&s).await?.iter().any(|p| p.id == id)
        {
            return Err("stale".into());
        }
        child.arg(id);
    }
    test_child(&mut child);
    let handle = child.spawn().map_err(|_| "window")?;
    Ok(handle.id())
}

pub(crate) fn test_child(_child: &mut Command) {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        let child = _child;
        child.env(
            "WEBVIEW2_USER_DATA_FOLDER",
            std::path::PathBuf::from(dir).join(uuid::Uuid::new_v4().to_string()),
        );
        child.env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
        if let Some(port) = std::env::var("TIDETERM_TEST_CHILD_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
        {
            child.env("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",format!("--remote-debugging-port={port} --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-backgrounding-occluded-windows"));
        }
        child.env_remove("TIDETERM_TEST_CHILD_PORT");
    }
}
