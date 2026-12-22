//! Windows desktop user-consent verification. The native dialog is owned by
//! the application window, and only Verified is accepted as authentication.
use crate::session::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Availability {
    Available,
    Unsupported,
    NoDevice,
    NotConfigured,
    PolicyDisabled,
    Busy,
    Unavailable,
}

#[cfg(debug_assertions)]
#[derive(Deserialize)]
struct Fixture {
    availability: Availability,
    result: Option<String>,
    delay_ms: Option<u64>,
}

#[cfg(debug_assertions)]
fn fixture() -> Option<Fixture> {
    let root = std::env::var_os("TIDETERM_TEST_DIR")?;
    let json = std::fs::read(std::path::PathBuf::from(root).join("hello-fixture.json")).ok()?;
    serde_json::from_slice(&json).ok()
}

pub async fn availability() -> Availability {
    #[cfg(debug_assertions)]
    if let Some(fixture) = fixture() {
        return fixture.availability;
    }
    #[cfg(windows)]
    return tokio::task::spawn_blocking(native::availability)
        .await
        .unwrap_or(Availability::Unavailable);
    #[cfg(not(windows))]
    Availability::Unsupported
}

#[tauri::command]
pub async fn security_hello_availability() -> Availability {
    availability().await
}

pub async fn verify(app: &tauri::AppHandle, english: bool, enrolling: bool) -> Result<()> {
    let message = match (english, enrolling) {
        (true, true) => "Enable Windows Hello unlock for TideTerm",
        (true, false) => "Unlock TideTerm",
        (false, true) => "为 TideTerm 启用 Windows Hello 解锁",
        (false, false) => "解锁 TideTerm",
    };
    verify_message(app, message).await
}

pub async fn verify_migration(app: &tauri::AppHandle) -> Result<()> {
    verify_message(
        app,
        crate::locale::text(
            "验证身份以授权 TideTerm 凭据迁移",
            "Verify identity to authorize TideTerm credential migration",
        ),
    )
    .await
}

async fn verify_message(app: &tauri::AppHandle, message: &'static str) -> Result<()> {
    #[cfg(debug_assertions)]
    if let Some(fixture) = fixture() {
        if fixture.availability != Availability::Available {
            return Err("hello_unavailable".into());
        }
        tokio::time::sleep(std::time::Duration::from_millis(
            fixture.delay_ms.unwrap_or(0).min(4000),
        ))
        .await;
        return match fixture.result.as_deref() {
            Some("verified") => Ok(()),
            Some("canceled") => Err("hello_canceled".into()),
            Some("busy") => Err("hello_busy".into()),
            _ => Err("hello_denied".into()),
        };
    }
    #[cfg(windows)]
    {
        use tauri::Manager;
        let window = app.get_webview_window("main").ok_or("hello_unavailable")?;
        let hwnd = window.hwnd().map_err(|_| "hello_unavailable")?.0 as usize;
        tokio::task::spawn_blocking(move || native::verify(hwnd, message))
            .await
            .map_err(|_| "hello_unavailable")?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, message);
        Err("hello_unavailable".into())
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::time::{Duration, Instant};
    use windows::{
        core::{factory, RuntimeType, HSTRING},
        Security::Credentials::UI::{
            UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
        },
        Win32::{
            Foundation::HWND,
            System::WinRT::{
                IUserConsentVerifierInterop, RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED,
            },
        },
    };
    use windows_future::{AsyncStatus, IAsyncOperation};

    struct Apartment;
    impl Apartment {
        fn initialize() -> Result<Self> {
            unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| "hello_unavailable")?;
            Ok(Self)
        }
    }
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() };
        }
    }

    // Bound the lifetime of a Windows request, including unavailable or
    // unresponsive providers. Only the blocking worker polls the operation.
    fn wait<T: RuntimeType>(operation: IAsyncOperation<T>, timeout: Duration) -> Result<T> {
        let deadline = Instant::now() + timeout;
        loop {
            let status = operation.Status().map_err(|_| "hello_unavailable")?;
            if status == AsyncStatus::Canceled {
                return Err("hello_canceled".into());
            }
            if status != AsyncStatus::Started {
                return operation.GetResults().map_err(|_| "hello_denied".into());
            }
            if Instant::now() >= deadline {
                let _ = operation.Cancel();
                return Err("hello_canceled".into());
            }
            std::thread::sleep(Duration::from_millis(80));
        }
    }

    fn available() -> Availability {
        // The window-owned desktop interop is supported on Windows 11.
        // Its interface query is the authoritative runtime capability check.
        if factory::<UserConsentVerifier, IUserConsentVerifierInterop>().is_err() {
            return Availability::Unsupported;
        }
        let Ok(operation) = UserConsentVerifier::CheckAvailabilityAsync() else {
            return Availability::Unavailable;
        };
        match wait(operation, Duration::from_secs(5)) {
            Ok(UserConsentVerifierAvailability::Available) => Availability::Available,
            Ok(UserConsentVerifierAvailability::DeviceNotPresent) => Availability::NoDevice,
            Ok(UserConsentVerifierAvailability::NotConfiguredForUser) => {
                Availability::NotConfigured
            }
            Ok(UserConsentVerifierAvailability::DisabledByPolicy) => Availability::PolicyDisabled,
            Ok(UserConsentVerifierAvailability::DeviceBusy) => Availability::Busy,
            _ => Availability::Unavailable,
        }
    }

    pub(super) fn availability() -> Availability {
        let Ok(_apartment) = Apartment::initialize() else {
            return Availability::Unavailable;
        };
        available()
    }

    pub(super) fn verify(hwnd: usize, message: &str) -> Result<()> {
        let _apartment = Apartment::initialize()?;
        if available() != Availability::Available {
            return Err("hello_unavailable".into());
        }
        let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()
            .map_err(|_| "hello_unavailable")?;
        let operation: IAsyncOperation<UserConsentVerificationResult> = unsafe {
            interop.RequestVerificationForWindowAsync(
                HWND(hwnd as *mut std::ffi::c_void),
                &HSTRING::from(message),
            )
        }
        .map_err(|_| "hello_unavailable")?;
        match wait(operation, Duration::from_secs(60))? {
            UserConsentVerificationResult::Verified => Ok(()),
            UserConsentVerificationResult::Canceled => Err("hello_canceled".into()),
            UserConsentVerificationResult::DeviceBusy => Err("hello_busy".into()),
            _ => Err("hello_denied".into()),
        }
    }
}
