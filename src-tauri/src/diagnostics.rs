//! Only predefined codes and numerical counters are accepted here. No free-form fields.
use std::{
    fs::OpenOptions,
    io::Write,
    path::Path,
    sync::{mpsc, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Copy, Debug)]
pub enum Record {
    Started,
    Open,
    Online,
    Close,
    Network,
    Authentication,
    FingerprintChanged,
    Error,
    TransferComplete,
    TransferStopped,
    Shutdown,
    UiDelay(u32, u32),
}
static LOG: OnceLock<mpsc::SyncSender<Record>> = OnceLock::new();
pub fn init(dir: &Path) {
    let path = dir.join("diagnostics.log");
    let (tx, rx) = mpsc::sync_channel::<Record>(128);
    if LOG.set(tx).is_err() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("diagnostics".into())
        .spawn(move || {
            while let Ok(record) = rx.recv() {
                if path.metadata().is_ok_and(|m| m.len() > 512 * 1024) {
                    let _ = std::fs::rename(&path, path.with_extension("log.old"));
                }
                let stamp = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
                    match record {
                        Record::UiDelay(ms, count) => {
                            let _ = writeln!(
                                file,
                                "{} {} UiDelay {}ms {}tabs",
                                stamp,
                                env!("CARGO_PKG_VERSION"),
                                ms,
                                count
                            );
                        }
                        _ => {
                            let _ = writeln!(
                                file,
                                "{} {} {:?}",
                                stamp,
                                env!("CARGO_PKG_VERSION"),
                                record
                            );
                        }
                    }
                }
            }
        });
    record(Record::Started);
}

pub fn record(event: Record) {
    tracing::info!(target:"tideterm",?event);
    if let Some(writer) = LOG.get() {
        let _ = writer.try_send(event);
    }
}
#[derive(Default, Clone, Copy, serde::Serialize)]
pub struct Resources {
    memory: u64,
    private_memory: u64,
    handles: u32,
    gdi: u32,
    user: u32,
    tasks: usize,
    registered: usize,
    inputs: usize,
    pending: u64,
    peak: u64,
    webview_memory: u64,
    webview_private: u64,
    webview_handles: u64,
    webview_processes: usize,
    webview_sampled: usize,
    webview_available: bool,
}

#[tauri::command]
pub async fn resources(
    s: tauri::State<'_, crate::session::Sessions>,
) -> crate::session::Result<Resources> {
    let (inputs, pending) = s.backlog();
    let stats = Resources {
        tasks: s.count(),
        registered: s.registered(),
        inputs,
        pending,
        peak: crate::session::output_peak(),
        ..Default::default()
    };
    #[cfg(windows)]
    {
        Ok(tokio::task::spawn_blocking(move || windows::sample(stats))
            .await
            .unwrap_or(stats))
    }
    #[cfg(not(windows))]
    {
        Ok(stats)
    }
}

#[cfg(windows)]
mod windows {
    use super::Resources;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX},
            Threading::{
                GetCurrentProcess, GetCurrentProcessId, GetGuiResources, GetProcessHandleCount,
                OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
            },
        },
    };
    fn memory(process: HANDLE) -> Option<(u64, u64)> {
        let mut mem = PROCESS_MEMORY_COUNTERS_EX {
            cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
            ..Default::default()
        };
        // SAFETY: the EX buffer begins with PROCESS_MEMORY_COUNTERS, and cb is its exact size.
        if unsafe {
            K32GetProcessMemoryInfo(
                process,
                (&mut mem as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
                mem.cb,
            )
        } == 0
        {
            return None;
        }
        Some((mem.WorkingSetSize as u64, mem.PrivateUsage as u64))
    }
    pub fn sample(mut stats: Resources) -> Resources {
        // SAFETY: all handles and structures are obtained from the Windows APIs, and opened
        // handles are closed on the same path. The root pseudo-handle is never closed.
        unsafe {
            let root = GetCurrentProcess();
            if let Some((working, private)) = memory(root) {
                stats.memory = working;
                stats.private_memory = private;
            }
            GetProcessHandleCount(root, &mut stats.handles);
            stats.gdi = GetGuiResources(root, 0);
            stats.user = GetGuiResources(root, 1);
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE {
                return stats;
            }
            let mut row = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut children = Vec::new();
            let mut found = Process32FirstW(snap, &mut row) != 0;
            stats.webview_available = found;
            while found {
                let name = String::from_utf16_lossy(
                    &row.szExeFile[..row
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(row.szExeFile.len())],
                );
                if name.eq_ignore_ascii_case("msedgewebview2.exe") {
                    children.push((row.th32ParentProcessID, row.th32ProcessID));
                }
                found = Process32NextW(snap, &mut row) != 0;
            }
            CloseHandle(snap);
            // Descend through WebView2 processes only. Other TideTerm windows, even if
            // launched by this process, have separate resource samples.
            let mut parents = vec![GetCurrentProcessId()];
            while let Some(parent) = parents.pop() {
                let mut i = 0;
                while i < children.len() {
                    if children[i].0 != parent {
                        i += 1;
                        continue;
                    }
                    let (_, pid) = children.swap_remove(i);
                    parents.push(pid);
                    stats.webview_processes += 1;
                    let process =
                        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
                    if process.is_null() {
                        continue;
                    }
                    if let Some((working, private)) = memory(process) {
                        stats.webview_sampled += 1;
                        stats.webview_memory += working;
                        stats.webview_private += private;
                        let mut handles = 0;
                        GetProcessHandleCount(process, &mut handles);
                        stats.webview_handles += u64::from(handles);
                    }
                    CloseHandle(process);
                }
            }
        }
        stats
    }
}
#[tauri::command]
pub fn report_lag(ms: u32, tabs: u32) {
    if (250..=15000).contains(&ms) {
        record(Record::UiDelay(ms, tabs.min(10000)));
    }
}
