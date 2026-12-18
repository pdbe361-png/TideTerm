//! Local, interactive installation maintenance. An installer is selected and
//! verified before it can be used, and a configuration snapshot precedes launch.
use crate::{
    backup::{self, Safety},
    release::{self, Signature},
    session::Result,
    storage::Storage,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Install,
    Upgrade,
    Rollback,
    Reinstall,
    Uninstall,
}

#[derive(Clone, PartialEq, Eq)]
struct Installation {
    version: String,
    directory: PathBuf,
    executable: PathBuf,
    uninstaller: Option<PathBuf>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Archive {
    edition: String,
    directory: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallationStatus {
    current_version: &'static str,
    program_directory: PathBuf,
    current_installed: bool,
    installed_version: Option<String>,
    installed_directory: Option<PathBuf>,
    can_uninstall: bool,
    portable_data: bool,
    archives: Vec<Archive>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupPreview {
    token: String,
    name: String,
    version: String,
    action: Action,
    expected_hash: Option<String>,
    hash_source: &'static str,
    sha256: String,
    matched: bool,
    signature: Signature,
    can_launch: bool,
}

struct PreparedSetup {
    path: PathBuf,
    preview: SetupPreview,
    registration: Option<Installation>,
    temporary: Option<tempfile::TempDir>,
}

enum Prepared {
    Setup(PreparedSetup),
    Uninstall {
        token: String,
        installation: Installation,
    },
}
impl Prepared {
    fn token(&self) -> &str {
        match self {
            Self::Setup(plan) => &plan.preview.token,
            Self::Uninstall { token, .. } => token,
        }
    }
}

#[derive(Default)]
pub struct Maintenance(Mutex<Option<Prepared>>);

impl Maintenance {
    /// Only the native updater supplies bytes here, after checking the signed release version.
    pub(crate) async fn stage_online(
        &self,
        bytes: Vec<u8>,
        version: String,
        rollback: bool,
        cancel: &CancellationToken,
    ) -> Result<SetupPreview> {
        let plan = tokio::task::spawn_blocking(move || {
            let expected = format!("{:x}", Sha256::digest(&bytes));
            let temporary = tempfile::Builder::new()
                .prefix("tideterm-update-")
                .tempdir()
                .map_err(|_| "file")?;
            let path = temporary
                .path()
                .join(format!("TideTerm_{version}_x64-setup.exe"));
            fs::write(&path, bytes).map_err(|_| "file")?;
            let mut plan = prepare_setup(path, Some(expected))?;
            let action = if rollback {
                Action::Rollback
            } else {
                Action::Upgrade
            };
            if plan.preview.version != version || plan.preview.action != action {
                return Err("stale".into());
            }
            if !plan.preview.can_launch {
                return Err("changed".into());
            }
            plan.preview.hash_source = "onlineSignature";
            plan.temporary = Some(temporary);
            Ok::<_, String>(plan)
        })
        .await
        .map_err(|_| "file")??;
        let mut guard = self.0.lock().map_err(|_| "maintenance")?;
        if cancel.is_cancelled() {
            return Err("cancelled".into());
        }
        let preview = plan.preview.clone();
        *guard = Some(Prepared::Setup(plan));
        Ok(preview)
    }
}

fn edition(value: &str) -> Option<[u32; 3]> {
    let base = if let Some((base, revision)) = value.split_once("-r") {
        if revision.is_empty()
            || revision.len() > 3
            || !revision.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        base
    } else {
        value
    };
    let number = release::version(base)?;
    let canonical = format!("{}.{}.{}", number[0], number[1], number[2]);
    (base == canonical && number.iter().all(|n| *n <= u16::MAX as u32)).then_some(number)
}

fn setup_edition(path: &Path) -> Option<(String, [u32; 3])> {
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    let value = name
        .strip_prefix("tideterm_")?
        .strip_suffix("_x64-setup.exe")?;
    Some((value.to_owned(), edition(value)?))
}

fn direction(target: [u32; 3], installed: Option<&Installation>) -> Action {
    let baseline = installed
        .and_then(|entry| edition(&entry.version))
        .or_else(|| release::version(env!("CARGO_PKG_VERSION")))
        .unwrap_or_default();
    match target.cmp(&baseline) {
        std::cmp::Ordering::Greater => Action::Upgrade,
        std::cmp::Ordering::Less => Action::Rollback,
        std::cmp::Ordering::Equal if installed.is_some() => Action::Reinstall,
        std::cmp::Ordering::Equal => Action::Install,
    }
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn manifest_hash(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let manifest = path.parent()?.join("SHA256SUMS.txt");
    if fs::metadata(&manifest).ok()?.len() > 65_536 {
        return None;
    }
    let text = fs::read_to_string(manifest).ok()?;
    let mut hash = None;
    for line in text.lines() {
        let mut fields = line.split_whitespace();
        let Some(value) = fields.next() else { continue };
        let Some(file) = fields.next() else { continue };
        if fields.next().is_none()
            && file.trim_start_matches('*').eq_ignore_ascii_case(name)
            && valid_hash(value)
        {
            let value = value.to_ascii_lowercase();
            if hash.as_ref().is_some_and(|old| old != &value) {
                return None;
            }
            hash = Some(value);
        }
    }
    hash
}

fn archive_root() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        return fs::canonicalize(PathBuf::from(dir).join("local-archives")).ok();
    }
    let executable = std::env::current_exe().ok()?;
    let program = executable.parent()?;
    let release = program.parent()?;
    let root = release.parent()?;
    if !program.file_name()?.eq_ignore_ascii_case("TideTerm")
        || !root.file_name()?.eq_ignore_ascii_case("artifacts")
        || edition(release.file_name()?.to_str()?).is_none()
    {
        return None;
    }
    fs::canonicalize(root).ok()
}

fn archive_file(root: &Path, directory: &str) -> Option<PathBuf> {
    let requested = edition(directory)?;
    let dir = fs::canonicalize(root.join(directory)).ok()?;
    if dir.parent()? != root {
        return None;
    }
    let mut candidates: Vec<PathBuf> = fs::read_dir(&dir)
        .ok()?
        .take(32)
        .filter_map(|item| {
            let item = item.ok()?;
            if !item.file_type().ok()?.is_file() {
                return None;
            }
            let path = item.path();
            let (_, version) = setup_edition(&path)?;
            (version == requested && manifest_hash(&path).is_some()).then_some(path)
        })
        .collect();
    candidates.sort();
    let preferred_name = format!("TideTerm_{directory}_x64-setup.exe");
    candidates
        .iter()
        .find(|p| {
            p.file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case(&preferred_name))
        })
        .cloned()
        .or_else(|| candidates.into_iter().next())
}

fn archives() -> Vec<Archive> {
    let Some(root) = archive_root() else {
        return vec![];
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return vec![];
    };
    let mut archives: Vec<_> = entries
        .take(128)
        .filter_map(|entry| {
            let entry = entry.ok()?;
            if !entry.file_type().ok()?.is_dir() {
                return None;
            }
            let directory = entry.file_name().into_string().ok()?;
            let path = archive_file(&root, &directory)?;
            let (edition, version) = setup_edition(&path)?;
            Some((version, Archive { edition, directory }))
        })
        .collect();
    archives.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.edition.cmp(&a.1.edition)));
    archives.into_iter().map(|(_, entry)| entry).collect()
}

fn unquoted(value: &str) -> &str {
    value
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(value)
}

fn installation(version: String, location: &str, uninstall: Option<&str>) -> Option<Installation> {
    edition(&version)?;
    let directory = PathBuf::from(unquoted(location));
    if !directory.is_absolute() {
        return None;
    }
    let directory = fs::canonicalize(directory).ok()?;
    let executable = fs::canonicalize(directory.join("tideterm.exe")).ok()?;
    if executable.parent()? != directory || !executable.is_file() {
        return None;
    }
    let uninstaller = uninstall
        .and_then(|path| fs::canonicalize(unquoted(path)).ok())
        .filter(|path| {
            path.parent().is_some_and(|parent| parent == directory)
                && path
                    .file_name()
                    .is_some_and(|name| name.eq_ignore_ascii_case("uninstall.exe"))
                && path.is_file()
        });
    Some(Installation {
        version,
        directory,
        executable,
        uninstaller,
    })
}

fn registered_installation() -> Option<Installation> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        let content = fs::read(PathBuf::from(dir).join("maintenance-installation.json")).ok()?;
        let raw: serde_json::Value = serde_json::from_slice(&content).ok()?;
        return installation(
            raw["version"].as_str()?.to_owned(),
            raw["directory"].as_str()?,
            raw["uninstaller"].as_str(),
        );
    }
    #[cfg(windows)]
    {
        native::registered_installation()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Ordinary updates may not downgrade either the running program or an installed copy.
pub(crate) fn online_baseline(rollback: bool) -> [u32; 3] {
    let current = release::version(env!("CARGO_PKG_VERSION")).unwrap_or_default();
    let installed = registered_installation().and_then(|entry| edition(&entry.version));
    match (rollback, installed) {
        (true, Some(installed)) => installed,
        (false, Some(installed)) => current.max(installed),
        (_, None) => current,
    }
}

#[tauri::command]
pub fn maintenance_status(scope: State<'_, crate::scope::Scope>) -> Result<InstallationStatus> {
    let exe = fs::canonicalize(std::env::current_exe().map_err(|_| "file")?).map_err(|_| "file")?;
    let installed = registered_installation();
    Ok(InstallationStatus {
        current_version: env!("CARGO_PKG_VERSION"),
        program_directory: exe.parent().ok_or("file")?.to_owned(),
        current_installed: installed
            .as_ref()
            .is_some_and(|entry| entry.executable == exe),
        installed_version: installed.as_ref().map(|entry| entry.version.clone()),
        installed_directory: installed.as_ref().map(|entry| entry.directory.clone()),
        can_uninstall: installed
            .as_ref()
            .is_some_and(|entry| entry.uninstaller.is_some()),
        portable_data: scope.options.portable,
        archives: archives(),
    })
}

fn inspect_setup(
    path: &Path,
    expected: Option<&str>,
) -> Result<(File, release::Verification, String)> {
    let (label, declared) = setup_edition(path).ok_or("installer")?;
    let (mut file, verification) = release::verify_locked_file(path, expected.unwrap_or(""))?;
    check_nsis_header(&mut file, false)?;
    #[cfg(windows)]
    if native::image_version(path)? != declared {
        return Err("installer".into());
    }
    #[cfg(not(windows))]
    {
        let _ = declared;
        return Err("unsupported".into());
    }
    Ok((file, verification, label))
}

fn check_nsis_header(file: &mut File, uninstall: bool) -> Result<()> {
    // NSIS installers put the first header after their PE stub, on a
    // 512-byte boundary. This format check complements the trusted hash.
    let size = file.metadata().map_err(|_| "file")?.len();
    file.seek(SeekFrom::Start(0)).map_err(|_| "file")?;
    let mut prefix = Vec::new();
    file.take(8 * 1024 * 1024)
        .read_to_end(&mut prefix)
        .map_err(|_| "file")?;
    let matches = prefix.starts_with(b"MZ")
        && prefix.chunks(512).enumerate().any(|(index, part)| {
            if part.len() < 28 || &part[4..20] != b"\xef\xbe\xad\xdeNullsoftInst" {
                return false;
            }
            let flags = u32::from_le_bytes(part[..4].try_into().unwrap());
            let header = u32::from_le_bytes(part[20..24].try_into().unwrap()) as u64;
            let total = u32::from_le_bytes(part[24..28].try_into().unwrap()) as u64;
            (flags & 1 != 0) == uninstall
                && header > 0
                && total >= 28
                && index as u64 * 512 + total <= size
        });
    if matches {
        Ok(())
    } else {
        Err("installer".into())
    }
}

fn acceptable_signature(signature: &Signature) -> bool {
    matches!(
        signature.state,
        "trusted" | "unsigned" | "revocationUnknown"
    )
}

fn prepare_setup(path: PathBuf, expected: Option<String>) -> Result<PreparedSetup> {
    let path = fs::canonicalize(path).map_err(|_| "file")?;
    let (expected, hash_source) = match expected.filter(|s| !s.trim().is_empty()) {
        Some(hash) => {
            let hash = hash.trim().to_ascii_lowercase();
            if !valid_hash(&hash) {
                return Err("hash".into());
            }
            (Some(hash), "provided")
        }
        None => match manifest_hash(&path) {
            Some(hash) => (Some(hash), "manifest"),
            None => (None, "missing"),
        },
    };
    let (_, verified, version) = inspect_setup(&path, expected.as_deref())?;
    let registration = registered_installation();
    let action = direction(edition(&version).ok_or("installer")?, registration.as_ref());
    let preview = SetupPreview {
        token: Uuid::new_v4().to_string(),
        name: verified.name,
        version,
        action,
        expected_hash: expected,
        hash_source,
        sha256: verified.sha256,
        matched: verified.matched,
        can_launch: verified.matched && acceptable_signature(&verified.signature),
        signature: verified.signature,
    };
    Ok(PreparedSetup {
        path,
        preview,
        registration,
        temporary: None,
    })
}

#[tauri::command]
pub async fn maintenance_select_setup(
    state: State<'_, Maintenance>,
    token: Option<String>,
    archive: Option<String>,
    expected: Option<String>,
    test_path: Option<String>,
) -> Result<Option<SetupPreview>> {
    let path = if let Some(current) = &token {
        let guard = state.0.lock().map_err(|_| "maintenance")?;
        match guard.as_ref() {
            Some(Prepared::Setup(plan))
                if plan.preview.token == *current && plan.temporary.is_none() =>
            {
                plan.path.clone()
            }
            _ => return Err("stale".into()),
        }
    } else if let Some(directory) = archive {
        let root = archive_root().ok_or("installer")?;
        archive_file(&root, &directory).ok_or("installer")?
    } else {
        #[cfg(debug_assertions)]
        let test = if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
            test_path.map(PathBuf::from)
        } else {
            None
        };
        #[cfg(not(debug_assertions))]
        let test: Option<PathBuf> = {
            let _ = test_path;
            None
        };
        match test {
            Some(path) => path,
            None => {
                let mut dialog = rfd::AsyncFileDialog::new().add_filter(
                    crate::locale::text("TideTerm 安装程序", "TideTerm installer"),
                    &["exe"],
                );
                if let Some(root) = archive_root() {
                    dialog = dialog.set_directory(root);
                }
                match dialog.pick_file().await {
                    Some(file) => file.path().to_owned(),
                    None => return Ok(None),
                }
            }
        }
    };
    let plan = tokio::task::spawn_blocking(move || prepare_setup(path, expected))
        .await
        .map_err(|_| "file")??;
    let preview = plan.preview.clone();
    let mut guard = state.0.lock().map_err(|_| "maintenance")?;
    if let Some(token) = token {
        if !guard.as_ref().is_some_and(|plan| plan.token() == token) {
            return Err("stale".into());
        }
    }
    *guard = Some(Prepared::Setup(plan));
    Ok(Some(preview))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallPreview {
    token: String,
    action: Action,
    version: String,
}

#[tauri::command]
pub fn maintenance_prepare_uninstall(state: State<'_, Maintenance>) -> Result<UninstallPreview> {
    let installed = registered_installation().ok_or("not_installed")?;
    if installed.uninstaller.is_none() {
        return Err("not_installed".into());
    }
    let token = Uuid::new_v4().to_string();
    let preview = UninstallPreview {
        token: token.clone(),
        action: Action::Uninstall,
        version: installed.version.clone(),
    };
    *state.0.lock().map_err(|_| "maintenance")? = Some(Prepared::Uninstall {
        token,
        installation: installed,
    });
    Ok(preview)
}

struct Launch {
    path: PathBuf,
    // Hold the read handle until the executable is handed to Windows.
    _file: File,
    action: Action,
    version: String,
    registration: Option<Installation>,
    temporary: Option<tempfile::TempDir>,
}

impl Launch {
    fn check_registration(&self) -> Result<()> {
        if registered_installation() != self.registration {
            return Err("stale".into());
        }
        Ok(())
    }
    fn run(self, snapshot: String) -> Result<()> {
        self.check_registration()?;
        #[cfg(debug_assertions)]
        if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
            let body = serde_json::json!({
                "action": self.action, "version": self.version, "snapshot": snapshot,
                "name": self.path.file_name().and_then(|v| v.to_str()),
            });
            fs::write(
                PathBuf::from(dir).join("maintenance-result.json"),
                serde_json::to_vec(&body).map_err(|_| "maintenance")?,
            )
            .map_err(|_| "maintenance")?;
            return Ok(());
        }
        let _ = (self.action, self.version, snapshot);
        // Run the selected native installer without silent options or a shell.
        // The WebView invokes this only after the existing close guard is accepted.
        std::process::Command::new(&self.path)
            .current_dir(self.path.parent().ok_or("file")?)
            .spawn()
            .map_err(|_| "launch")?;
        // The NSIS process still needs its executable after this application exits.
        // Keep the verified file in the Windows temporary directory for that handoff.
        if let Some(temporary) = self.temporary {
            let _ = temporary.keep();
        }
        Ok(())
    }
}

fn validate_launch(prepared: Prepared) -> Result<Launch> {
    match prepared {
        Prepared::Setup(plan) => {
            if !plan.preview.can_launch {
                return Err("hash".into());
            }
            let expected = plan.preview.expected_hash.as_deref().ok_or("hash")?;
            let (file, verified, version) = inspect_setup(&plan.path, Some(expected))?;
            if !verified.matched
                || version != plan.preview.version
                || !acceptable_signature(&verified.signature)
                || verified.signature.state != plan.preview.signature.state
            {
                return Err("changed".into());
            }
            let launch = Launch {
                path: plan.path,
                _file: file,
                action: plan.preview.action,
                version,
                registration: plan.registration,
                temporary: plan.temporary,
            };
            launch.check_registration()?;
            Ok(launch)
        }
        Prepared::Uninstall { installation, .. } => {
            let path = installation.uninstaller.clone().ok_or("not_installed")?;
            let mut file = release::open_read_locked(&path)?;
            check_nsis_header(&mut file, true)?;
            let launch = Launch {
                path,
                _file: file,
                action: Action::Uninstall,
                version: installation.version.clone(),
                registration: Some(installation),
                temporary: None,
            };
            launch.check_registration()?;
            Ok(launch)
        }
    }
}

#[tauri::command]
pub async fn maintenance_run(
    app: AppHandle,
    state: State<'_, Maintenance>,
    store: State<'_, Storage>,
    safety: State<'_, Safety>,
    token: String,
) -> Result<()> {
    let plan = {
        let mut guard = state.0.lock().map_err(|_| "maintenance")?;
        if !guard.as_ref().is_some_and(|plan| plan.token() == token) {
            return Err("stale".into());
        }
        guard.take().ok_or("stale")?
    };
    let launch = tokio::task::spawn_blocking(move || validate_launch(plan))
        .await
        .map_err(|_| "maintenance")??;
    let snapshot = backup::create_manual_snapshot(&store, &safety).await?;
    tokio::task::spawn_blocking(move || {
        if app.state::<crate::lock::Security>().locked() {
            return Err("locked".into());
        }
        launch.run(snapshot)
    })
    .await
    .map_err(|_| "launch")?
}

#[tauri::command]
pub fn maintenance_open_directory() -> Result<()> {
    let executable = std::env::current_exe().map_err(|_| "file")?;
    #[cfg(windows)]
    {
        native::open_directory(executable.parent().ok_or("file")?)
    }
    #[cfg(not(windows))]
    {
        let _ = executable;
        Err("unsupported".into())
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{ffi::c_void, mem::size_of, os::windows::ffi::OsStrExt, ptr, slice};
    use windows_sys::Win32::{
        Storage::FileSystem::{
            GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO,
        },
        System::Registry::{
            RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
            RRF_SUBKEY_WOW6464KEY,
        },
        UI::Shell::ShellExecuteW,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }
    fn wide_path(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn read_value(hive: HKEY, value: &str) -> Option<String> {
        let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\TideTerm");
        let name = wide(value);
        let mut buffer = vec![0u16; 4096];
        let mut bytes = (buffer.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                hive,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY,
                ptr::null_mut(),
                buffer.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        if status != 0 || bytes as usize > buffer.len() * 2 {
            return None;
        }
        let end = buffer.iter().position(|n| *n == 0).unwrap_or(buffer.len());
        String::from_utf16(&buffer[..end]).ok()
    }

    pub fn registered_installation() -> Option<Installation> {
        for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            if read_value(hive, "DisplayName").as_deref() != Some("TideTerm") {
                continue;
            }
            if let (Some(version), Some(directory)) = (
                read_value(hive, "DisplayVersion"),
                read_value(hive, "InstallLocation"),
            ) {
                let uninstall = read_value(hive, "UninstallString");
                if let Some(value) = installation(version, &directory, uninstall.as_deref()) {
                    return Some(value);
                }
            }
        }
        None
    }

    fn resource(data: &[u32], key: &str) -> Option<(*mut c_void, usize)> {
        let key = wide(key);
        let mut value = ptr::null_mut();
        let mut len = 0u32;
        let ok =
            unsafe { VerQueryValueW(data.as_ptr().cast(), key.as_ptr(), &mut value, &mut len) };
        (ok != 0 && !value.is_null() && len > 0).then_some((value, len as usize))
    }

    fn in_buffer(data: &[u32], value: *mut c_void, bytes: usize) -> bool {
        let start = data.as_ptr() as usize;
        let end = start + std::mem::size_of_val(data);
        let at = value as usize;
        at >= start && at.checked_add(bytes).is_some_and(|last| last <= end)
    }

    pub fn image_version(path: &Path) -> Result<[u32; 3]> {
        let filename = wide_path(path);
        let size = unsafe { GetFileVersionInfoSizeW(filename.as_ptr(), ptr::null_mut()) };
        if size == 0 || size > 1_048_576 {
            return Err("installer".into());
        }
        let mut data = vec![0u32; (size as usize).div_ceil(4)];
        if unsafe { GetFileVersionInfoW(filename.as_ptr(), 0, size, data.as_mut_ptr().cast()) } == 0
        {
            return Err("installer".into());
        }
        let (fixed, len) = resource(&data, "\\").ok_or("installer")?;
        if len < size_of::<VS_FIXEDFILEINFO>()
            || !in_buffer(&data, fixed, size_of::<VS_FIXEDFILEINFO>())
        {
            return Err("installer".into());
        }
        let fixed = unsafe { ptr::read_unaligned(fixed.cast::<VS_FIXEDFILEINFO>()) };
        if fixed.dwSignature != 0xfeef04bd {
            return Err("installer".into());
        }
        let (translations, bytes) =
            resource(&data, "\\VarFileInfo\\Translation").ok_or("installer")?;
        if bytes % 4 != 0 || !in_buffer(&data, translations, bytes) {
            return Err("installer".into());
        }
        let translations = unsafe { slice::from_raw_parts(translations.cast::<u8>(), bytes) };
        let mut product_matches = false;
        for pair in translations.chunks_exact(4) {
            let lang = u16::from_le_bytes([pair[0], pair[1]]);
            let code = u16::from_le_bytes([pair[2], pair[3]]);
            let key = format!("\\StringFileInfo\\{lang:04x}{code:04x}\\ProductName");
            if let Some((name, len)) = resource(&data, &key) {
                if len <= 256 && (name as usize) % 2 == 0 && in_buffer(&data, name, len * 2) {
                    let name = unsafe { slice::from_raw_parts(name.cast::<u16>(), len) };
                    let end = name.iter().position(|n| *n == 0).unwrap_or(name.len());
                    if String::from_utf16_lossy(&name[..end]) == "TideTerm" {
                        product_matches = true;
                        break;
                    }
                }
            }
        }
        if !product_matches || fixed.dwProductVersionLS & 0xffff != 0 {
            return Err("installer".into());
        }
        Ok([
            fixed.dwProductVersionMS >> 16,
            fixed.dwProductVersionMS & 0xffff,
            fixed.dwProductVersionLS >> 16,
        ])
    }

    pub fn open_directory(path: &Path) -> Result<()> {
        let path = wide_path(path);
        let result = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                ptr::null(),
                path.as_ptr(),
                ptr::null(),
                ptr::null(),
                1,
            )
        };
        if result as usize > 32 {
            Ok(())
        } else {
            Err("launch".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn determines_the_operation_using_the_registered_version() {
        let installed = Installation {
            version: "1.0.3".into(),
            directory: PathBuf::from("fixture"),
            executable: PathBuf::from("fixture/tideterm.exe"),
            uninstaller: None,
        };
        assert_eq!(
            direction(release::version(env!("CARGO_PKG_VERSION")).unwrap(), None),
            Action::Install
        );
        assert_eq!(direction([1, 0, 4], Some(&installed)), Action::Upgrade);
        assert_eq!(direction([1, 0, 2], Some(&installed)), Action::Rollback);
        assert_eq!(direction([1, 0, 3], Some(&installed)), Action::Reinstall);
    }

    #[test]
    fn accepts_release_names_and_rejects_arbitrary_executables() {
        assert_eq!(
            setup_edition(Path::new("TideTerm_1.0.3_x64-setup.exe"))
                .unwrap()
                .1,
            [1, 0, 3]
        );
        assert_eq!(
            setup_edition(Path::new("TideTerm_0.9.4-r2_x64-setup.exe"))
                .unwrap()
                .0,
            "0.9.4-r2"
        );
        for bad in [
            "TideTerm.exe",
            "TideTerm_1.0.3.zip",
            "TideTerm_1.0.3-rabc_x64-setup.exe",
            "TideTerm_01.0.3_x64-setup.exe",
        ] {
            assert!(setup_edition(Path::new(bad)).is_none());
        }
    }
    #[test]
    fn manifest_requires_exact_filename_and_unambiguous_hash() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("TideTerm_1.0.3_x64-setup.exe");
        let manifest = dir.path().join("SHA256SUMS.txt");
        fs::write(
            &manifest,
            format!(
                "{}  \n{}  {}\n",
                "a".repeat(64),
                "b".repeat(64),
                path.file_name().unwrap().to_str().unwrap()
            ),
        )
        .unwrap();
        assert_eq!(manifest_hash(&path), Some("b".repeat(64)));
        fs::write(
            &manifest,
            format!(
                "{}  {}\n{}  {}\n",
                "a".repeat(64),
                path.file_name().unwrap().to_str().unwrap(),
                "b".repeat(64),
                path.file_name().unwrap().to_str().unwrap()
            ),
        )
        .unwrap();
        assert!(manifest_hash(&path).is_none());
    }
}
