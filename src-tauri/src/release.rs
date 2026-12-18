//! Explicit, read-only release lookup and local package verification.
use crate::session::Result;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const RELEASES_API: &str = "https://api.github.com/repos/pdbe361-png/TideTerm/releases/latest";

#[derive(Serialize)]
pub struct Update {
    available: bool,
    version: Option<String>,
}

pub(crate) fn version(value: &str) -> Option<[u32; 3]> {
    let pieces = value
        .trim_start_matches('v')
        .split('.')
        .map(str::parse::<u32>)
        .collect::<std::result::Result<Vec<_>, _>>()
        .ok()?;
    pieces.try_into().ok()
}

fn parse_update(body: &str, status: &str) -> Result<Update> {
    if status == "404" {
        return Ok(Update {
            available: false,
            version: None,
        });
    }
    if status != "200" {
        return Err("network".into());
    }
    let raw: serde_json::Value = serde_json::from_str(body).map_err(|_| "format")?;
    let tag = raw["tag_name"].as_str().ok_or("format")?;
    if tag.len() > 32 {
        return Err("format".into());
    }
    let candidate = version(tag).ok_or("format")?;
    let current = version(env!("CARGO_PKG_VERSION")).ok_or("format")?;
    Ok(Update {
        available: candidate > current,
        version: Some(tag.trim_start_matches('v').to_owned()),
    })
}

#[tauri::command]
pub async fn check_release() -> Result<Update> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        let body = std::fs::read_to_string(PathBuf::from(dir).join("release-fixture.json"))
            .map_err(|_| "network")?;
        return parse_update(&body, "200");
    }
    tokio::task::spawn_blocking(|| {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let system = std::env::var_os("SystemRoot")
                .map(PathBuf::from)
                .ok_or("network")?;
            let output = std::process::Command::new(system.join("System32").join("curl.exe"))
                .args([
                    "--disable",
                    "--silent",
                    "--show-error",
                    "--proto",
                    "=https",
                    "--connect-timeout",
                    "4",
                    "--max-time",
                    "9",
                    "--max-filesize",
                    "262144",
                    "--header",
                    "Accept: application/vnd.github+json",
                    "--user-agent",
                    concat!("TideTerm/", env!("CARGO_PKG_VERSION")),
                    "--write-out",
                    "\n%{http_code}",
                    RELEASES_API,
                ])
                .creation_flags(0x08000000)
                .output()
                .map_err(|_| "network")?;
            if !output.status.success() || output.stdout.len() > 262149 {
                return Err("network".into());
            }
            let text = String::from_utf8(output.stdout).map_err(|_| "format")?;
            let (body, status) = text.rsplit_once('\n').ok_or("format")?;
            parse_update(body, status.trim())
        }
        #[cfg(not(windows))]
        Err("unavailable".into())
    })
    .await
    .map_err(|_| "network")?
}

#[derive(Serialize)]
pub struct Verification {
    pub(crate) name: String,
    pub(crate) sha256: String,
    pub(crate) matched: bool,
    pub(crate) signature: Signature,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Signature {
    pub(crate) state: &'static str,
    pub(crate) publisher: Option<String>,
}

impl Signature {
    fn state(state: &'static str) -> Self {
        Self {
            state,
            publisher: None,
        }
    }
}

#[cfg(windows)]
fn authenticode(path: &Path, file: &File) -> Signature {
    use std::{
        mem::size_of,
        os::windows::{ffi::OsStrExt, io::AsRawHandle},
    };
    use windows_sys::Win32::{
        Foundation::{
            CERT_E_REVOCATION_FAILURE, CRYPT_E_NO_REVOCATION_CHECK, CRYPT_E_REVOCATION_OFFLINE,
            INVALID_HANDLE_VALUE, TRUST_E_BAD_DIGEST, TRUST_E_NOSIGNATURE,
        },
        Security::WinTrust::*,
    };
    let mut name: Vec<u16> = path.as_os_str().encode_wide().collect();
    name.push(0);
    let mut info = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: name.as_ptr(),
        hFile: file.as_raw_handle(),
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let mut data = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_WHOLECHAIN,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT
            | WTD_CACHE_ONLY_URL_RETRIEVAL
            | WTD_DISABLE_MD2_MD4,
        ..Default::default()
    };
    // Both the path and the read-only handle remain alive through the provider call.
    let status = unsafe {
        WinVerifyTrust(
            INVALID_HANDLE_VALUE,
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        )
    };
    let state = match status {
        0 => "trusted",
        TRUST_E_NOSIGNATURE => "unsigned",
        TRUST_E_BAD_DIGEST => "invalid",
        CERT_E_REVOCATION_FAILURE | CRYPT_E_NO_REVOCATION_CHECK | CRYPT_E_REVOCATION_OFFLINE => {
            "revocationUnknown"
        }
        _ => "untrusted",
    };
    let publisher = if status == 0 {
        // Read the leaf of the signer actually accepted by Windows before closing its state.
        unsafe { signer_name(data.hWVTStateData) }
    } else {
        None
    };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    unsafe {
        WinVerifyTrust(
            INVALID_HANDLE_VALUE,
            &mut action,
            (&mut data as *mut WINTRUST_DATA).cast(),
        );
    }
    Signature { state, publisher }
}

#[cfg(windows)]
unsafe fn signer_name(handle: windows_sys::Win32::Foundation::HANDLE) -> Option<String> {
    use std::{ffi::c_void, mem::transmute, ptr};
    use windows_sys::{
        core::w,
        Win32::{
            Foundation::HANDLE,
            Security::{
                Cryptography::{CertGetNameStringW, CERT_NAME_SIMPLE_DISPLAY_TYPE},
                WinTrust::CRYPT_PROVIDER_SGNR,
            },
            System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        },
    };
    if handle.is_null() {
        return None;
    }
    // These provider helper APIs are optional exports. The WinVerifyTrust call
    // has already loaded wintrust.dll for the lifetime of this module.
    let module = GetModuleHandleW(w!("wintrust.dll"));
    if module.is_null() {
        return None;
    }
    let data_fn: unsafe extern "system" fn(HANDLE) -> *mut c_void = transmute(GetProcAddress(
        module,
        b"WTHelperProvDataFromStateData\0".as_ptr(),
    )?);
    let signer_fn: unsafe extern "system" fn(
        *mut c_void,
        u32,
        i32,
        u32,
    ) -> *mut CRYPT_PROVIDER_SGNR = transmute(GetProcAddress(
        module,
        b"WTHelperGetProvSignerFromChain\0".as_ptr(),
    )?);
    let provider = data_fn(handle);
    if provider.is_null() {
        return None;
    }
    let signer = signer_fn(provider, 0, 0, 0).as_ref()?;
    if signer.csCertChain == 0 {
        return None;
    }
    let cert = signer.pasCertChain.as_ref()?.pCert;
    if cert.is_null() {
        return None;
    }
    let len = CertGetNameStringW(
        cert,
        CERT_NAME_SIMPLE_DISPLAY_TYPE,
        0,
        ptr::null(),
        ptr::null_mut(),
        0,
    );
    if !(2..=4096).contains(&len) {
        return None;
    }
    let mut buffer = vec![0u16; len as usize];
    let copied = CertGetNameStringW(
        cert,
        CERT_NAME_SIMPLE_DISPLAY_TYPE,
        0,
        ptr::null(),
        buffer.as_mut_ptr(),
        len,
    );
    if copied != len {
        return None;
    }
    Some(String::from_utf16_lossy(&buffer[..len as usize - 1]))
}

fn verify_signature(path: &Path, file: &File) -> Signature {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Signature::state("notApplicable");
    }
    #[cfg(windows)]
    {
        authenticode(path, file)
    }
    #[cfg(not(windows))]
    {
        let _ = file;
        Signature::state("unavailable")
    }
}

#[tauri::command]
pub async fn verify_release(
    expected: String,
    test_path: Option<String>,
) -> Result<Option<Verification>> {
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid".into());
    }
    #[cfg(debug_assertions)]
    let path = if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
        test_path.map(PathBuf::from)
    } else {
        None
    };
    #[cfg(not(debug_assertions))]
    let path: Option<PathBuf> = {
        let _ = test_path;
        None
    };
    let path = match path {
        Some(path) => path,
        None => match rfd::AsyncFileDialog::new()
            .add_filter(
                crate::locale::text("TideTerm 发布包", "TideTerm package"),
                &["exe", "zip"],
            )
            .pick_file()
            .await
        {
            Some(file) => file.path().to_owned(),
            None => return Ok(None),
        },
    };
    tokio::task::spawn_blocking(move || verify_file(&path, &expected))
        .await
        .map_err(|_| "file")?
        .map(Some)
}

pub(crate) fn open_read_locked(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        // Prevent other programs from changing or replacing the file between
        // the SHA-256 calculation and the signature validation.
        options.share_mode(FILE_SHARE_READ);
    }
    options.open(path).map_err(|_| "file".into())
}

pub(crate) fn verify_locked_file(path: &Path, expected: &str) -> Result<(File, Verification)> {
    let mut file = open_read_locked(path)?;
    let metadata = file.metadata().map_err(|_| "file")?;
    const LIMIT: u64 = 1024 * 1024 * 1024;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return Err("file".into());
    }
    let mut digest = Sha256::new();
    let mut total = 0u64;
    let mut buffer = vec![0u8; 128 * 1024];
    loop {
        let size = file.read(&mut buffer).map_err(|_| "file")?;
        if size == 0 {
            break;
        }
        total += size as u64;
        if total > LIMIT {
            return Err("file".into());
        }
        digest.update(&buffer[..size]);
    }
    let sha256 = format!("{:x}", digest.finalize());
    file.seek(SeekFrom::Start(0)).map_err(|_| "file")?;
    let signature = verify_signature(path, &file);
    let result = Verification {
        name: path
            .file_name()
            .and_then(|v| v.to_str())
            .unwrap_or("package")
            .into(),
        matched: sha256.eq_ignore_ascii_case(&expected),
        sha256,
        signature,
    };
    Ok((file, result))
}

fn verify_file(path: &Path, expected: &str) -> Result<Verification> {
    verify_locked_file(path, expected).map(|(_, result)| result)
}
