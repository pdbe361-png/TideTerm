//! Restore a window's normal bounds against the currently available monitor
//! work areas. Disk writes are coalesced by the background flush loop.
use crate::session::Result;
use serde::{Deserialize, Serialize};
use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewWindow};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Display {
    name: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
}

impl From<&Monitor> for Display {
    fn from(monitor: &Monitor) -> Self {
        let work = monitor.work_area();
        Self {
            name: monitor.name().cloned(),
            x: work.position.x,
            y: work.position.y,
            width: work.size.width,
            height: work.size.height,
            scale: monitor.scale_factor(),
        }
    }
}

impl Display {
    fn valid(&self) -> bool {
        (0.5..=8.0).contains(&self.scale)
            && (100..=40_000).contains(&self.width)
            && (100..=40_000).contains(&self.height)
            && self.x.unsigned_abs() <= 200_000
            && self.y.unsigned_abs() <= 200_000
    }
    fn same_location(&self, other: &Self) -> bool {
        self.x == other.x && self.y == other.y && self.name == other.name
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bounds {
    display: Display,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    inner_width: u32,
    inner_height: u32,
    maximized: bool,
}

impl Bounds {
    fn valid(&self) -> bool {
        self.display.valid()
            && self.x.unsigned_abs() <= 200_000
            && self.y.unsigned_abs() <= 200_000
            && (100..=40_000).contains(&self.width)
            && (100..=40_000).contains(&self.height)
            && (100..=self.width).contains(&self.inner_width)
            && (100..=self.height).contains(&self.inner_height)
    }
    fn intersects(&self, display: &Display) -> bool {
        i64::from(self.x) < i64::from(display.x) + i64::from(display.width)
            && i64::from(display.x) < i64::from(self.x) + i64::from(self.width)
            && i64::from(self.y) < i64::from(display.y) + i64::from(display.height)
            && i64::from(display.y) < i64::from(self.y) + i64::from(self.height)
    }
    fn fit(&self, display: &Display) -> Self {
        let ratio = display.scale / self.display.scale;
        let physical = |value: u32| (f64::from(value) * ratio).round() as u32;
        let frame_x = physical(self.width - self.inner_width);
        let frame_y = physical(self.height - self.inner_height);
        let width = physical(self.width).clamp(100, display.width);
        let height = physical(self.height).clamp(100, display.height);
        let offset_x = (f64::from(self.x - self.display.x) * ratio).round() as i32;
        let offset_y = (f64::from(self.y - self.display.y) * ratio).round() as i32;
        Self {
            display: display.clone(),
            x: display.x + offset_x.clamp(0, (display.width - width) as i32),
            y: display.y + offset_y.clamp(0, (display.height - height) as i32),
            width,
            height,
            inner_width: width.saturating_sub(frame_x).max(100),
            inner_height: height.saturating_sub(frame_y).max(100),
            maximized: self.maximized,
        }
    }
}

fn choose_display<'a>(
    saved: &Display,
    displays: &'a [Display],
    primary: &'a Display,
) -> &'a Display {
    displays
        .iter()
        .find(|display| display.same_location(saved))
        .or_else(|| {
            let matching: Vec<_> = displays.iter().filter(|d| d.name == saved.name).collect();
            (matching.len() == 1 && saved.name.is_some()).then(|| matching[0])
        })
        .unwrap_or(primary)
}

fn default_bounds(display: &Display) -> Bounds {
    let width = ((1220.0 * display.scale) as u32).min(display.width);
    let height = ((780.0 * display.scale) as u32).min(display.height);
    Bounds {
        display: display.clone(),
        x: display.x + ((display.width - width) / 2) as i32,
        y: display.y + ((display.height - height) / 2) as i32,
        width,
        height,
        inner_width: width.saturating_sub(16).max(100),
        inner_height: height.saturating_sub(40).max(100),
        maximized: false,
    }
}

fn set_bounds(window: &WebviewWindow, bounds: &Bounds) -> Result<()> {
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize().map_err(|_| "window")?;
    }
    window
        .set_position(PhysicalPosition::new(bounds.x, bounds.y))
        .map_err(|_| "window")?;
    window
        .set_size(PhysicalSize::new(bounds.inner_width, bounds.inner_height))
        .map_err(|_| "window")?;
    if bounds.maximized {
        window.maximize().map_err(|_| "window")?;
    }
    Ok(())
}

fn monitors(window: &WebviewWindow) -> Vec<Display> {
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(Display::from)
        .filter(Display::valid)
        .collect()
}

fn primary(window: &WebviewWindow) -> Option<Display> {
    window
        .primary_monitor()
        .ok()
        .flatten()
        .as_ref()
        .map(Display::from)
        .filter(Display::valid)
}

fn current_bounds(window: &WebviewWindow, previous: Option<&Bounds>) -> Option<Bounds> {
    if window.is_minimized().unwrap_or(true) || window.is_fullscreen().unwrap_or(true) {
        return None;
    }
    let display = Display::from(&window.current_monitor().ok().flatten()?);
    if !display.valid() {
        return None;
    }
    if window.is_maximized().unwrap_or(false) {
        let mut bounds = previous.map_or_else(|| default_bounds(&display), |b| b.fit(&display));
        bounds.maximized = true;
        return Some(bounds);
    }
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let inner = window.inner_size().ok()?;
    let bounds = Bounds {
        display: display.clone(),
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        inner_width: inner.width,
        inner_height: inner.height,
        maximized: false,
    };
    (bounds.valid() && bounds.intersects(&display)).then_some(bounds)
}

fn read(path: &Path) -> Option<Bounds> {
    if std::fs::metadata(path).ok()?.len() > 4096 {
        return None;
    }
    serde_json::from_slice::<Bounds>(&std::fs::read(path).ok()?)
        .ok()
        .filter(Bounds::valid)
}

fn write(path: &Path, bounds: &Bounds) -> std::io::Result<()> {
    let parent = path
        .parent()
        .ok_or(std::io::Error::other("window placement"))?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(&serde_json::to_vec(bounds)?)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

fn preference(raw: Option<&str>) -> bool {
    raw.and_then(|body| serde_json::from_str::<serde_json::Value>(body).ok())
        .and_then(|prefs| prefs["rememberWindowPlacement"].as_bool())
        .unwrap_or(true)
}

#[cfg(debug_assertions)]
fn test_mode() -> bool {
    std::env::var_os("TIDETERM_TEST_DIR").is_some()
        && std::env::var_os("TIDETERM_TEST_PLACEMENT").is_some()
}

#[cfg(not(debug_assertions))]
fn test_mode() -> bool {
    false
}

struct Stored {
    enabled: bool,
    last: Option<Bounds>,
    saved: Option<Bounds>,
}

pub struct Placement {
    path: PathBuf,
    eligible: bool,
    stored: Mutex<Stored>,
}

impl Placement {
    pub fn initialize(
        app: &AppHandle,
        directory: &Path,
        raw: Option<&str>,
        detached: bool,
    ) -> Self {
        let path = directory.join("window-placement.json");
        let eligible = !detached;
        #[cfg(debug_assertions)]
        let eligible = eligible && (std::env::var_os("TIDETERM_TEST_DIR").is_none() || test_mode());
        let enabled = eligible && preference(raw);
        let saved = if enabled { read(&path) } else { None };
        let mut last = saved.clone();
        if let (Some(saved), Some(window)) = (&saved, app.get_webview_window("main")) {
            if let Some(primary) = primary(&window) {
                let displays = monitors(&window);
                let bounds = saved.fit(choose_display(&saved.display, &displays, &primary));
                if set_bounds(&window, &bounds).is_ok() {
                    last = Some(bounds);
                }
            }
        }
        let state = Self {
            path,
            eligible,
            stored: Mutex::new(Stored {
                enabled,
                last,
                saved,
            }),
        };
        if let Some(window) = app.get_webview_window("main") {
            state.capture(&window);
        }
        state
    }

    pub fn preferences(&self, app: &AppHandle, raw: &str) {
        let enabled = self.eligible && preference(Some(raw));
        if let Ok(mut stored) = self.stored.lock() {
            if stored.enabled == enabled {
                return;
            }
            stored.enabled = enabled;
        }
        if enabled {
            if let Some(window) = app.get_webview_window("main") {
                self.capture(&window);
            }
        }
    }

    pub fn capture(&self, window: &WebviewWindow) {
        let previous = {
            let Ok(state) = self.stored.lock() else {
                return;
            };
            if !state.enabled {
                return;
            }
            state.last.clone()
        };
        if !test_mode() && !window.is_visible().unwrap_or(false) {
            return;
        }
        if let Some(bounds) = current_bounds(window, previous.as_ref()) {
            if let Ok(mut state) = self.stored.lock() {
                if state.enabled {
                    state.last = Some(bounds);
                }
            }
        }
    }

    pub fn flush(&self) {
        let Ok(mut stored) = self.stored.lock() else {
            return;
        };
        if !stored.enabled || stored.last == stored.saved {
            return;
        }
        let Some(last) = &stored.last else { return };
        if write(&self.path, last).is_ok() {
            stored.saved = Some(last.clone());
        }
    }
}

pub async fn flush_periodically(app: AppHandle) {
    loop {
        tokio::time::sleep(Duration::from_millis(800)).await;
        let app = app.clone();
        let _ = tokio::task::spawn_blocking(move || {
            app.state::<Placement>().flush();
        })
        .await;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    current: Option<Display>,
    primary: Option<Display>,
    displays: Vec<Display>,
    maximized: bool,
}

#[tauri::command]
pub fn window_display_info(app: AppHandle) -> Result<DisplayInfo> {
    let window = app.get_webview_window("main").ok_or("window")?;
    Ok(DisplayInfo {
        current: window
            .current_monitor()
            .ok()
            .flatten()
            .as_ref()
            .map(Display::from),
        primary: primary(&window),
        displays: monitors(&window),
        maximized: window.is_maximized().unwrap_or(false),
    })
}

#[tauri::command]
pub fn window_move_primary(app: AppHandle, state: State<'_, Placement>) -> Result<()> {
    let window = app.get_webview_window("main").ok_or("window")?;
    let display = primary(&window).ok_or("window")?;
    move_to(&window, &state, &display)
}

#[tauri::command]
pub fn window_move_display(
    app: AppHandle,
    state: State<'_, Placement>,
    display: Display,
) -> Result<()> {
    let window = app.get_webview_window("main").ok_or("window")?;
    let target = monitors(&window)
        .into_iter()
        .find(|v| v == &display)
        .ok_or("stale")?;
    move_to(&window, &state, &target)
}
fn move_to(window: &WebviewWindow, state: &Placement, display: &Display) -> Result<()> {
    let previous = {
        let guard = state.stored.lock().map_err(|_| "window")?;
        guard.last.clone()
    };
    let bounds = current_bounds(window, previous.as_ref())
        .map_or_else(|| default_bounds(display), |b| b.fit(display));
    set_bounds(window, &bounds)?;
    state.capture(window);
    Ok(())
}

#[cfg(debug_assertions)]
#[tauri::command]
pub fn window_placement_fixture(
    app: AppHandle,
    state: State<'_, Placement>,
    index: usize,
    maximized: Option<bool>,
) -> Result<DisplayInfo> {
    if !test_mode() {
        return Err("window".into());
    }
    let window = app.get_webview_window("main").ok_or("window")?;
    let displays = monitors(&window);
    let display = displays.get(index).ok_or("window")?;
    window.hide().map_err(|_| "window")?;
    let mut bounds = default_bounds(display);
    set_bounds(&window, &bounds)?;
    state.capture(&window);
    if maximized == Some(true) {
        bounds.maximized = true;
        set_bounds(&window, &bounds)?;
        state.capture(&window);
    }
    state.flush();
    window_display_info(app)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn display(name: &str, x: i32, width: u32, height: u32, scale: f64) -> Display {
        Display {
            name: Some(name.into()),
            x,
            y: 0,
            width,
            height,
            scale,
        }
    }
    #[test]
    fn restore_across_dpi_and_disconnected_displays() {
        let original = display("Left", -1920, 1920, 1080, 1.0);
        let primary = display("Main", 0, 1920, 1040, 1.5);
        let mut saved = default_bounds(&original);
        saved.x = -1750;
        saved.maximized = true;
        let available = [primary.clone()];
        let target = choose_display(&original, &available, &primary);
        let fitted = saved.fit(target);
        assert!(fitted.valid());
        assert!(fitted.maximized);
        assert_eq!(fitted.x, 90);
        assert_eq!(fitted.width, 1830);
        assert!(fitted.y >= 0 && fitted.y + fitted.height as i32 <= primary.height as i32);
        assert_eq!(fitted.inner_width, (saved.inner_width as f64 * 1.5) as u32);
        let displays = [original.clone(), primary.clone()];
        assert_eq!(
            choose_display(&original, &displays, &primary).name,
            original.name
        );
    }
    #[test]
    fn corrupt_saved_geometry_is_not_restored() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("window-placement.json");
        std::fs::write(&path, b"invalid").unwrap();
        assert!(read(&path).is_none());
        let bounds = default_bounds(&display("Test", 0, 1920, 1080, 1.0));
        write(&path, &bounds).unwrap();
        assert_eq!(read(&path), Some(bounds));
    }
}
