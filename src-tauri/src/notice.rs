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
    static BUSY: AtomicBool = AtomicBool::new(false);
    fn fill(dst: &mut [u16], text: &str) {
        let limit = dst.len() - 1;
        for (a, b) in dst.iter_mut().take(limit).zip(text.encode_utf16()) {
            *a = b
        }
    }
    fn icon(hwnd: isize, exit_code: Option<u16>) -> NOTIFYICONDATAW {
        let mut data = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: hwnd as _,
            uID: 71,
            uFlags: NIF_ICON | NIF_TIP | NIF_INFO,
            dwInfoFlags: NIIF_INFO | NIIF_NOSOUND | NIIF_RESPECT_QUIET_TIME,
            ..Default::default()
        };
        fill(&mut data.szTip, "TideTerm");
        fill(&mut data.szInfoTitle, crate::locale::text("TideTerm · 命令已结束", "TideTerm · Command finished"));
        fill(
            &mut data.szInfo,
            &exit_code
                .map(|n| format!("{}{n}", crate::locale::text("退出码 ", "Exit code ")))
                .unwrap_or_else(|| crate::locale::text("请在终端查看结果", "Check the result in the terminal").to_owned()),
        );
        data
    }
    pub async fn show(hwnd: isize, exit_code: Option<u16>) -> bool {
        // Coalesce bursts. Each completion still has its own in-app indication.
        if BUSY.swap(true, Ordering::AcqRel) {
            return true;
        }
        let ok = tokio::task::spawn_blocking(move || {
            let mut data = icon(hwnd, exit_code);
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
                    let data = icon(hwnd, None);
                    // SAFETY: use only this window's dedicated numeric icon id.
                    unsafe {
                        Shell_NotifyIconW(NIM_DELETE, &data);
                    }
                })
                .await;
                BUSY.store(false, Ordering::Release);
            });
        } else {
            BUSY.store(false, Ordering::Release)
        }
        ok
    }
    #[test]
    fn t97_native_payload() {
        fn unpack(s: &[u16]) -> String {
            String::from_utf16(&s[..s.iter().position(|v| *v == 0).unwrap()]).unwrap()
        }
        let data = icon(0, Some(7));
        assert_eq!(unpack(&data.szInfoTitle), "TideTerm · 命令已结束");
        assert_eq!(unpack(&data.szInfo), "退出码 7");
        assert_eq!(unpack(&icon(0, None).szInfo), "请在终端查看结果");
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
        return desktop::show(handle, exit_code).await;
    }
    false
}
