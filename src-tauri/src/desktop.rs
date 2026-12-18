use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State,
};

use crate::session::Result;

const TRAY_ID: &str = "tideterm-desktop";
const SHOW: &str = "desktop-show";
const HIDE: &str = "desktop-hide";
const EXIT: &str = "desktop-exit";

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct SavedOptions {
    tray_enabled: bool,
    wake_shortcut: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopStatus {
    tray_enabled: bool,
    wake_shortcut: String,
    tray_failed: bool,
    shortcut_failed: bool,
}

#[derive(Default)]
struct Integration {
    tray: Option<TrayIcon>,
    tray_enabled: bool,
    shortcut: Option<Hotkey>,
}

#[derive(Default)]
pub struct DesktopIntegration(Mutex<Integration>);

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        #[cfg(debug_assertions)]
        if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
            return;
        }
        let _ = window.set_focus();
    }
}

fn tray_action(app: &AppHandle, id: &str) {
    match id {
        SHOW => show(app),
        HIDE => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.hide();
            }
        }
        EXIT => {
            show(app);
            if let Some(w) = app.get_webview_window("main") {
                // A regular close request goes through the existing frontend exit guard.
                let _ = w.close();
            }
        }
        _ => {}
    }
}

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use crate::locale::text;
    let show_item = MenuItem::with_id(app, SHOW, text("显示 TideTerm", "Show TideTerm"), true, None::<&str>)?;
    let hide_item = MenuItem::with_id(app, HIDE, text("收起到托盘", "Minimize to tray"), true, None::<&str>)?;
    let exit_item = MenuItem::with_id(app, EXIT, text("退出 TideTerm", "Exit TideTerm"), true, None::<&str>)?;
    Menu::with_items(app, &[&show_item, &hide_item, &exit_item])
}

fn create_tray(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let menu = tray_menu(app)?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("TideTerm")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| tray_action(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                }
            ) {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)
}

impl DesktopIntegration {
    pub fn refresh_language(&self, app: &AppHandle) {
        if let Ok(state) = self.0.lock() {
            if let Some(tray) = &state.tray {
                if let Ok(menu) = tray_menu(app) {
                    let _ = tray.set_menu(Some(menu));
                }
            }
        }
    }

    pub fn initialize(app: &AppHandle, raw: Option<String>) -> Self {
        let state = Self::default();
        let saved = raw
            .as_deref()
            .and_then(|value| serde_json::from_str::<SavedOptions>(value).ok())
            .unwrap_or_default();
        let _ = state.configure(app, saved.tray_enabled, &saved.wake_shortcut);
        state
    }

    fn configure(&self, app: &AppHandle, tray: bool, shortcut: &str) -> Result<DesktopStatus> {
        if !shortcut.is_empty() && shortcut_parts(shortcut).is_none() {
            return Err("invalid".into());
        }
        let mut state = self.0.lock().map_err(|_| "desktop")?;
        let mut status = DesktopStatus::default();
        if tray != state.tray_enabled {
            let changed = if tray {
                match &state.tray {
                    Some(icon) => icon.set_visible(true),
                    None => create_tray(app).map(|icon| state.tray = Some(icon)),
                }
            } else {
                if let Some(w) = app.get_webview_window("main") {
                    if !w.is_visible().unwrap_or(true) {
                        show(app);
                    }
                }
                state
                    .tray
                    .as_ref()
                    .map_or(Ok(()), |icon| icon.set_visible(false))
            };
            if changed.is_ok() {
                state.tray_enabled = tray;
            } else {
                status.tray_failed = true;
            }
        }
        status.tray_enabled = state.tray_enabled;
        if state
            .shortcut
            .as_ref()
            .filter(|key| key.active())
            .map(|key| key.name.as_str())
            != Some(shortcut)
        {
            state.shortcut = None;
            if !shortcut.is_empty() {
                state.shortcut = Hotkey::register(app.clone(), shortcut);
                status.shortcut_failed = state.shortcut.is_none();
            }
        }
        if let Some(key) = &state.shortcut {
            status.wake_shortcut = key.name.clone();
        }
        Ok(status)
    }

    pub fn stop(&self, app: &AppHandle) {
        if let Ok(mut state) = self.0.lock() {
            state.shortcut = None;
            if let Some(icon) = state.tray.take() {
                let _ = icon.set_visible(false);
                let _ = app.remove_tray_by_id(TRAY_ID);
            }
            state.tray_enabled = false;
        }
    }
}

#[tauri::command]
pub fn desktop_configure(
    app: AppHandle,
    state: State<'_, DesktopIntegration>,
    tray: bool,
    shortcut: String,
) -> Result<DesktopStatus> {
    state.configure(&app, tray, &shortcut)
}

#[tauri::command]
pub fn desktop_hide(app: AppHandle, state: State<'_, DesktopIntegration>) -> Result<()> {
    if !state.0.lock().map_err(|_| "desktop")?.tray_enabled {
        return Err("desktop".into());
    }
    app.get_webview_window("main")
        .ok_or("desktop")?
        .hide()
        .map_err(|_| "desktop".into())
}

fn shortcut_parts(value: &str) -> Option<(u32, u32)> {
    let (modifiers, key) = value.rsplit_once('+')?;
    let modifiers = match modifiers {
        "Ctrl+Alt" => 3,
        "Ctrl+Shift" => 6,
        "Alt+Shift" => 5,
        _ => return None,
    };
    let code = match key {
        "Space" => 0x20,
        value if value.len() == 1 && value.as_bytes()[0].is_ascii_uppercase() => {
            u32::from(value.as_bytes()[0])
        }
        value if value.starts_with('F') => {
            let number = value[1..].parse::<u32>().ok()?;
            if !(1..=11).contains(&number) || key != format!("F{number}") {
                return None;
            }
            0x70 + number - 1
        }
        _ => return None,
    };
    Some((modifiers, code))
}

#[cfg(windows)]
struct Hotkey {
    name: String,
    thread_id: u32,
    running: std::sync::Arc<std::sync::atomic::AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}

#[cfg(windows)]
impl Hotkey {
    fn register(app: AppHandle, name: &str) -> Option<Self> {
        use std::sync::{atomic::AtomicBool, atomic::Ordering, mpsc, Arc};
        use windows_sys::Win32::{
            System::Threading::GetCurrentThreadId,
            UI::{
                Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, MOD_NOREPEAT},
                WindowsAndMessaging::{GetMessageW, PeekMessageW, MSG, PM_NOREMOVE, WM_HOTKEY},
            },
        };
        let (mods, code) = shortcut_parts(name)?;
        let (ready, result) = mpsc::sync_channel(1);
        let running = Arc::new(AtomicBool::new(true));
        let worker_running = running.clone();
        let worker = std::thread::Builder::new()
            .name("tideterm-hotkey".into())
            .spawn(move || unsafe {
                let mut msg = MSG::default();
                let hwnd = std::ptr::null_mut();
                // Create the thread message queue before publishing its id.
                PeekMessageW(&mut msg, hwnd, 0, 0, PM_NOREMOVE);
                if RegisterHotKey(hwnd, 1, mods | MOD_NOREPEAT, code) == 0 {
                    let _ = ready.send(None);
                    return;
                }
                if ready.send(Some(GetCurrentThreadId())).is_ok() {
                    while worker_running.load(Ordering::Acquire)
                        && GetMessageW(&mut msg, hwnd, 0, 0) > 0
                    {
                        if msg.message == WM_HOTKEY && msg.wParam == 1 {
                            let handle = app.clone();
                            let active = worker_running.clone();
                            let _ = app.run_on_main_thread(move || {
                                if active.load(Ordering::Acquire) {
                                    show(&handle);
                                }
                            });
                        }
                    }
                }
                UnregisterHotKey(hwnd, 1);
            })
            .ok()?;
        match result.recv().ok().flatten() {
            Some(thread_id) => Some(Self {
                name: name.to_owned(),
                thread_id,
                running,
                worker: Some(worker),
            }),
            None => {
                let _ = worker.join();
                None
            }
        }
    }

    fn active(&self) -> bool {
        self.worker
            .as_ref()
            .is_some_and(|worker| !worker.is_finished())
    }
}

#[cfg(windows)]
impl Drop for Hotkey {
    fn drop(&mut self) {
        use std::sync::atomic::Ordering;
        use windows_sys::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
        self.running.store(false, Ordering::Release);
        unsafe {
            PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0);
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[cfg(not(windows))]
struct Hotkey {
    name: String,
}

#[cfg(not(windows))]
impl Hotkey {
    fn register(_: AppHandle, _: &str) -> Option<Self> {
        None
    }

    fn active(&self) -> bool {
        false
    }
}

#[cfg(all(windows, debug_assertions))]
#[tauri::command]
pub fn desktop_fixture(
    app: AppHandle,
    state: State<'_, DesktopIntegration>,
    action: String,
) -> Result<bool> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_HOTKEY};
    if std::env::var_os("TIDETERM_TEST_DIR").is_none() {
        return Err("desktop".into());
    }
    match action.as_str() {
        "visible" => app
            .get_webview_window("main")
            .ok_or("desktop")?
            .is_visible()
            .map_err(|_| "desktop".into()),
        "hotkey" => {
            let guard = state.0.lock().map_err(|_| "desktop")?;
            let key = guard.shortcut.as_ref().ok_or("desktop")?;
            Ok(unsafe { PostThreadMessageW(key.thread_id, WM_HOTKEY, 1, 0) != 0 })
        }
        SHOW | HIDE | EXIT => {
            tray_action(&app, &action);
            Ok(true)
        }
        _ => Err("invalid".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::shortcut_parts;

    #[test]
    fn accepts_only_supported_global_shortcuts() {
        assert_eq!(shortcut_parts("Ctrl+Alt+T"), Some((3, 84)));
        assert_eq!(shortcut_parts("Ctrl+Shift+F11"), Some((6, 0x7a)));
        assert_eq!(shortcut_parts("Alt+Shift+Space"), Some((5, 0x20)));
        for invalid in [
            "A",
            "Ctrl+D",
            "Ctrl+Alt+Delete",
            "Ctrl+Alt+F12",
            "Ctrl+Alt+F01",
            "Ctrl+Alt+é",
        ] {
            assert!(shortcut_parts(invalid).is_none());
        }
    }
}
