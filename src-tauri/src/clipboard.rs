//! Copy and clear an owned Windows clipboard generation. A later clipboard
//! update by any process must never be cleared by an earlier timer.
use crate::session::Result;
use std::{sync::Mutex, time::Duration};
use tauri::{Manager, State, WebviewWindow};

#[derive(Default)]
pub struct Clipboard {
    pending: Mutex<Option<u32>>,
    #[cfg(debug_assertions)]
    fixture: Mutex<(u32, bool)>,
}

#[cfg(windows)]
fn copy(hwnd: usize, text: &str) -> Result<u32> {
    use windows_sys::Win32::{
        Foundation::GlobalFree,
        System::{DataExchange::*, Memory::*, Ole::CF_UNICODETEXT},
    };
    let text: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let mem = GlobalAlloc(GMEM_MOVEABLE, text.len() * std::mem::size_of::<u16>());
        if mem.is_null() {
            return Err("clipboard".into());
        }
        let data = GlobalLock(mem).cast::<u16>();
        if data.is_null() {
            GlobalFree(mem);
            return Err("clipboard".into());
        }
        std::ptr::copy_nonoverlapping(text.as_ptr(), data, text.len());
        GlobalUnlock(mem);
        if OpenClipboard(hwnd as _) == 0 {
            GlobalFree(mem);
            return Err("clipboard".into());
        }
        if EmptyClipboard() == 0 || SetClipboardData(u32::from(CF_UNICODETEXT), mem).is_null() {
            CloseClipboard();
            GlobalFree(mem);
            return Err("clipboard".into());
        }
        // The system owns mem after SetClipboardData succeeds.
        let sequence = GetClipboardSequenceNumber();
        CloseClipboard();
        if sequence == 0 {
            return Err("clipboard".into());
        }
        Ok(sequence)
    }
}

#[cfg(windows)]
fn clear(sequence: u32) -> bool {
    use windows_sys::Win32::System::DataExchange::*;
    unsafe {
        if OpenClipboard(std::ptr::null_mut()) == 0 {
            return false;
        }
        let done = GetClipboardSequenceNumber() != sequence || EmptyClipboard() != 0;
        CloseClipboard();
        done
    }
}

impl Clipboard {
    fn clear_owned(&self, sequence: u32) -> bool {
        let Ok(mut pending) = self.pending.lock() else {
            return true;
        };
        if *pending != Some(sequence) {
            return true;
        }
        #[cfg(debug_assertions)]
        if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
            if let Ok(mut value) = self.fixture.lock() {
                if value.0 == sequence {
                    value.0 = value.0.wrapping_add(1);
                    value.1 = false;
                }
            }
            *pending = None;
            return true;
        }
        if clear(sequence) {
            *pending = None;
            true
        } else {
            false
        }
    }
    pub fn cleanup(&self) {
        let sequence = self.pending.lock().ok().and_then(|pending| *pending);
        if let Some(sequence) = sequence {
            let _ = self.clear_owned(sequence);
        }
    }
}

#[tauri::command]
pub async fn copy_text(
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, Clipboard>,
    text: String,
    seconds: u16,
) -> Result {
    if text.len() > 4 * 1024 * 1024
        || text.contains('\0')
        || !matches!(seconds, 0 | 30 | 60 | 120 | 300)
    {
        return Err("invalid".into());
    }
    let sequence = {
        let mut pending = state.pending.lock().map_err(|_| "clipboard")?;
        #[cfg(debug_assertions)]
        let sequence = if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
            let mut value = state.fixture.lock().map_err(|_| "clipboard")?;
            value.0 = value.0.wrapping_add(1);
            value.1 = true;
            value.0
        } else {
            copy(window.hwnd().map_err(|_| "clipboard")?.0 as usize, &text)?
        };
        #[cfg(not(debug_assertions))]
        let sequence = copy(window.hwnd().map_err(|_| "clipboard")?.0 as usize, &text)?;
        *pending = (seconds != 0).then_some(sequence);
        sequence
    };
    if seconds != 0 {
        #[cfg(debug_assertions)]
        let seconds = if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
            1
        } else {
            seconds
        };
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(u64::from(seconds))).await;
            for _ in 0..10 {
                if app.state::<Clipboard>().clear_owned(sequence) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        });
    }
    Ok(())
}

#[cfg(debug_assertions)]
#[tauri::command]
pub fn clipboard_fixture(state: State<'_, Clipboard>, replace: bool) -> Result<bool> {
    if std::env::var_os("TIDETERM_TEST_DIR").is_none() {
        return Err("unavailable".into());
    }
    let mut value = state.fixture.lock().map_err(|_| "clipboard")?;
    if replace {
        value.0 = value.0.wrapping_add(1);
        value.1 = true;
    }
    Ok(value.1)
}
