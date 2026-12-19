// Only an optional numeric status crosses the IPC boundary. Never send terminal data.
#[cfg(windows)]
mod desktop {
    use std::{
        mem::size_of,
        ptr::null_mut,
        sync::atomic::{AtomicBool, Ordering},
        time::Duration,
    };
    use windows_sys::Win32::UI::{
        Shell::{
            Shell_NotifyIconW, NIF_ICON, NIF_INFO, NIF_TIP, NIIF_INFO, NIIF_NOSOUND,
            NIIF_RESPECT_QUIET_TIME, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW,
        },
        WindowsAndMessaging::{LoadIconW, IDI_APPLICATION},
    };
    static COMMAND_BUSY: AtomicBool = AtomicBool::new(false);
    static MONITOR_BUSY: AtomicBool = AtomicBool::new(false);
    #[derive(Clone, Copy)]
    pub enum Notice {
        Command(Option<u16>),
        Monitor,
    }
    impl Notice {
        fn busy(self) -> &'static AtomicBool {
            match self {
                Self::Command(_) => &COMMAND_BUSY,
                Self::Monitor => &MONITOR_BUSY,
            }
        }
    }
    fn fill(dst: &mut [u16], text: &str) {
        let limit = dst.len() - 1;
        for (a, b) in dst.iter_mut().take(limit).zip(text.encode_utf16()) {
            *a = b
        }
    }
    fn icon(hwnd: isize, notice: Notice) -> NOTIFYICONDATAW {
        let mut data = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: hwnd as _,
            uID: match notice { Notice::Command(_) => 71, Notice::Monitor => 72 },
            uFlags: NIF_ICON | NIF_TIP | NIF_INFO,
            dwInfoFlags: NIIF_INFO | NIIF_NOSOUND | NIIF_RESPECT_QUIET_TIME,
            ..Default::default()
        };
        fill(&mut data.szTip, "TideTerm");
        match notice {
            Notice::Command(exit_code) => {
                fill(&mut data.szInfoTitle, crate::locale::text("TideTerm · 命令已结束", "TideTerm · Command finished"));
                fill(&mut data.szInfo, &exit_code
                    .map(|n| format!("{}{n}", crate::locale::text("退出码 ", "Exit code ")))
                    .unwrap_or_else(|| crate::locale::text("请在终端查看结果", "Check the result in the terminal").to_owned()));
            }
            Notice::Monitor => {
                fill(&mut data.szInfoTitle, crate::locale::text("TideTerm · 监控告警", "TideTerm · Monitoring alert"));
                fill(&mut data.szInfo, crate::locale::text("打开 TideTerm 查看监控告警", "Open TideTerm to view monitoring alerts"));
            }
        }
        data
    }
    pub async fn show(hwnd: isize, notice: Notice) -> bool {
        // Coalesce bursts. Each completion still has its own in-app indication.
        let busy = notice.busy();
        if busy.swap(true, Ordering::AcqRel) {
            return true;
        }
        let ok = tokio::task::spawn_blocking(move || {
            let mut data = icon(hwnd, notice);
            // SAFETY: IDI_APPLICATION is shared and the zero-terminated buffers
            // live until Shell_NotifyIconW returns. The shell copies this data.
            unsafe {
                data.hIcon = LoadIconW(null_mut(), IDI_APPLICATION);
                !data.hIcon.is_null() && Shell_NotifyIconW(NIM_ADD, &data) != 0
            }
        })
        .await
        .unwrap_or(false);
        if ok {
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(12)).await;
                let _ = tokio::task::spawn_blocking(move || {
                    let data = icon(hwnd, notice);
                    // SAFETY: use only this window's dedicated numeric icon id.
                    unsafe {
                        Shell_NotifyIconW(NIM_DELETE, &data);
                    }
                })
                .await;
                busy.store(false, Ordering::Release);
            });
        } else {
            busy.store(false, Ordering::Release)
        }
        ok
    }
    #[test]
    fn t97_native_payload() {
        fn unpack(s: &[u16]) -> String {
            String::from_utf16(&s[..s.iter().position(|v| *v == 0).unwrap()]).unwrap()
        }
        let data = icon(0, Notice::Command(Some(7)));
        assert_eq!(unpack(&data.szInfoTitle), "TideTerm · 命令已结束");
        assert_eq!(unpack(&data.szInfo), "退出码 7");
        assert_eq!(unpack(&icon(0, Notice::Command(None)).szInfo), "请在终端查看结果");
        let monitor = icon(0, Notice::Monitor);
        assert_ne!(monitor.uID, data.uID);
        assert_eq!(unpack(&monitor.szInfoTitle), "TideTerm · 监控告警");
        assert_eq!(unpack(&monitor.szInfo), "打开 TideTerm 查看监控告警");
    }
}
#[tauri::command]
pub async fn command_notice(window: tauri::WebviewWindow, exit_code: Option<u16>) -> bool {
    #[cfg(debug_assertions)]
    if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
        return false;
    }
    #[cfg(windows)]
    if let Ok(handle) = window.hwnd().map(|x| x.0 as isize) {
        return desktop::show(handle, desktop::Notice::Command(exit_code)).await;
    }
    false
}

#[tauri::command]
pub async fn monitor_notice(window: tauri::WebviewWindow) -> bool {
    #[cfg(debug_assertions)]
    if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
        return false;
    }
    #[cfg(windows)]
    if let Ok(handle) = window.hwnd().map(|x| x.0 as isize) {
        return desktop::show(handle, desktop::Notice::Monitor).await;
    }
    false
}
