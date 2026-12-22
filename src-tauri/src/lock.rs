//! A local application lock. The persisted verifier is salted; each process
//! remembers its unlocked revision and observes shared lock revisions.
use crate::{audit, hello, protection, secure, session::Result, storage::Storage};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tauri::{Emitter, Manager, State};

#[derive(Clone)]
struct Policy {
    revision: i64,
    idle: u16,
    verifier: Option<([u8; secure::SALT_BYTES], [u8; 32])>,
    hello_binding: Option<Vec<u8>>,
}
const HELLO_SCOPE: &str = "application-hello";

fn fingerprint(salt: &[u8], verifier: &[u8]) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(salt);
    hash.update(verifier);
    hash.finalize().into()
}

impl Policy {
    fn enabled(&self) -> bool {
        self.verifier.is_some()
    }

    fn hello_bound(&self) -> bool {
        let (Some((salt, verifier)), Some(binding)) = (self.verifier, &self.hello_binding) else {
            return false;
        };
        let expected = fingerprint(&salt, &verifier);
        protection::open(HELLO_SCOPE, binding)
            .is_ok_and(|actual| bool::from(actual.as_slice().ct_eq(&expected[..])))
    }
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    locked: bool,
    idle_minutes: u16,
    revision: i64,
    retry_seconds: u64,
    hello_enabled: bool,
}

struct Inner {
    policy: Policy,
    unlocked: Option<i64>,
    failures: u32,
    retry: Option<Instant>,
}
impl Inner {
    fn locked(&self) -> bool {
        self.policy.enabled() && self.unlocked != Some(self.policy.revision)
    }
    fn retry_seconds(&self) -> u64 {
        self.retry.map_or(0, |until| {
            until
                .saturating_duration_since(Instant::now())
                .as_secs_f64()
                .ceil() as u64
        })
    }
    fn status(&self) -> Status {
        Status {
            enabled: self.policy.enabled(),
            locked: self.locked(),
            idle_minutes: self.policy.idle,
            revision: self.policy.revision,
            retry_seconds: self.retry_seconds(),
            hello_enabled: self.policy.hello_binding.is_some(),
        }
    }
}

pub struct Security {
    inner: Mutex<Inner>,
    auth: tokio::sync::Mutex<()>,
}

pub async fn init(db: &sqlx::SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS application_lock(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, idle INTEGER NOT NULL, salt BLOB, verifier BLOB)").execute(db).await?;
    sqlx::query("INSERT OR IGNORE INTO application_lock VALUES(1,0,15,NULL,NULL)")
        .execute(db)
        .await?;
    // Separate table keeps the application_lock schema readable by 1.0.2.
    sqlx::query("CREATE TABLE IF NOT EXISTS application_hello(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint BLOB NOT NULL,binding BLOB NOT NULL)")
        .execute(db).await?;
    Ok(())
}

async fn read(store: &Storage) -> Result<Policy> {
    type LockRecord = (
        i64,
        u16,
        Option<Vec<u8>>,
        Option<Vec<u8>>,
        Option<Vec<u8>>,
        Option<Vec<u8>>,
    );
    let (revision, idle, salt, verifier, hello_fingerprint, hello_binding): LockRecord =
        sqlx::query_as("SELECT l.revision,l.idle,l.salt,l.verifier,h.fingerprint,h.binding FROM application_lock l LEFT JOIN application_hello h ON h.id=l.id WHERE l.id=1")
            .fetch_one(&store.db)
            .await
            .map_err(|_| "storage")?;
    let verifier: Option<([u8; secure::SALT_BYTES], [u8; 32])> = match (salt, verifier) {
        (None, None) => None,
        (Some(salt), Some(hash)) => Some((
            salt.try_into().map_err(|_| "storage")?,
            hash.try_into().map_err(|_| "storage")?,
        )),
        _ => return Err("storage".into()),
    };
    if idle > 240 || revision < 0 {
        return Err("storage".into());
    }
    let hello_binding = verifier.and_then(|(salt, hash)| {
        let expected = fingerprint(&salt, &hash);
        hello_binding.filter(|binding| {
            !binding.is_empty()
                && binding.len() <= 4096
                && hello_fingerprint.as_deref() == Some(&expected[..])
        })
    });
    Ok(Policy {
        revision,
        idle,
        verifier,
        hello_binding,
    })
}

impl Security {
    pub async fn load(store: &Storage) -> Result<Self> {
        let policy = read(store).await?;
        Ok(Self {
            inner: Mutex::new(Inner {
                policy,
                unlocked: None,
                failures: 0,
                retry: None,
            }),
            auth: tokio::sync::Mutex::new(()),
        })
    }
    pub fn locked(&self) -> bool {
        self.inner.lock().map_or(true, |v| v.locked())
    }
    fn status(&self) -> Result<Status> {
        self.inner
            .lock()
            .map(|v| v.status())
            .map_err(|_| "locked".into())
    }
    fn sync(&self, policy: Policy) -> Result<bool> {
        let mut state = self.inner.lock().map_err(|_| "locked")?;
        if state.policy.revision == policy.revision {
            return Ok(false);
        }
        state.policy = policy;
        state.unlocked = None;
        state.failures = 0;
        state.retry = None;
        Ok(true)
    }
    async fn verify(&self, policy: &Policy, password: String) -> Result {
        {
            let state = self.inner.lock().map_err(|_| "locked")?;
            if state.retry_seconds() > 0 {
                return Err("retry".into());
            }
        }
        let (salt, expected) = policy.verifier.ok_or("invalid")?;
        let derived = secure::derive(password, salt).await;
        let accepted = derived.is_ok_and(|key| bool::from(key[..].ct_eq(&expected[..])));
        let mut state = self.inner.lock().map_err(|_| "locked")?;
        if state.policy.revision != policy.revision {
            return Err("stale".into());
        }
        if accepted {
            state.failures = 0;
            state.retry = None;
            return Ok(());
        }
        state.failures = state.failures.saturating_add(1);
        if state.failures >= 3 {
            state.retry = Some(
                Instant::now() + Duration::from_secs((1u64 << (state.failures - 3).min(5)).min(30)),
            );
        }
        Err("password".into())
    }
    fn unlock_revision(&self, revision: i64) -> Result<Status> {
        let mut state = self.inner.lock().map_err(|_| "locked")?;
        if state.policy.revision != revision {
            return Err("stale".into());
        }
        state.unlocked = Some(revision);
        Ok(state.status())
    }
}

pub(crate) async fn authorize_migration(
    app: &tauri::AppHandle,
    store: &Storage,
    state: &Security,
    master: Option<String>,
) -> Result {
    let _auth = state.auth.lock().await;
    let policy = read(store).await?;
    state.sync(policy.clone())?;
    if state.locked() {
        return Err("locked".into());
    }
    if let Some(password) = master {
        if !policy.enabled() {
            return Err("authRequired".into());
        }
        state.verify(&policy, password).await?;
    } else {
        hello::verify_migration(app).await?;
    }
    let updated = read(store).await?;
    state.sync(updated.clone())?;
    if updated.revision != policy.revision || state.locked() {
        return Err("stale".into());
    }
    Ok(())
}

fn publish(app: &tauri::AppHandle, status: Status) {
    if status.locked {
        if let Some(logs) = app.try_state::<crate::log_center::LogCenter>() {
            logs.cancel_all();
        }
        if let Some(ai) = app.try_state::<crate::assistant::AiState>() {
            ai.cancel_all();
        }
        if let Some(monitor) = app.try_state::<crate::monitor::MonitorState>() {
            monitor.cancel_all();
        }
        if let Some(batch) = app.try_state::<crate::batch_run::BatchState>() {
            batch.cancel_all("locked");
        }
        if let Some(deploy) = app.try_state::<crate::deploy_run::DeployState>() {
            deploy.cancel_all("locked");
        }
    }
    let _ = app.emit("application-lock", status);
}

async fn lock_current(store: &Storage, state: &Security) -> Result<Status> {
    let policy = read(store).await?;
    state.sync(policy.clone())?;
    if policy.enabled() && !state.locked() {
        let changed = sqlx::query("UPDATE application_lock SET revision=revision+1 WHERE id=1 AND revision=? AND verifier IS NOT NULL")
            .bind(policy.revision).execute(&store.db).await.map_err(|_| "storage")?.rows_affected();
        state.sync(read(store).await?)?;
        if changed != 0 {
            audit::record(store, audit::Event::Locked, None).await;
        }
    }
    state.status()
}

#[tauri::command]
pub fn security_status(state: State<'_, Security>) -> Result<Status> {
    state.status()
}

#[tauri::command]
pub async fn security_lock(
    app: tauri::AppHandle,
    s: State<'_, Storage>,
    state: State<'_, Security>,
) -> Result<Status> {
    let status = lock_current(&s, &state).await?;
    publish(&app, status);
    Ok(status)
}

#[tauri::command]
pub async fn security_unlock(
    app: tauri::AppHandle,
    s: State<'_, Storage>,
    state: State<'_, Security>,
    password: String,
) -> Result<Status> {
    let _auth = state.auth.lock().await;
    let policy = read(&s).await?;
    state.sync(policy.clone())?;
    if policy.enabled() {
        state.verify(&policy, password).await?;
    }
    state.sync(read(&s).await?)?;
    let status = state.unlock_revision(policy.revision)?;
    if policy.enabled() {
        audit::record(&s, audit::Event::Unlocked, None).await;
    }
    publish(&app, status);
    Ok(status)
}

#[tauri::command]
pub async fn security_unlock_hello(
    app: tauri::AppHandle,
    s: State<'_, Storage>,
    state: State<'_, Security>,
    english: Option<bool>,
) -> Result<Status> {
    let _auth = state.auth.lock().await;
    let policy = read(&s).await?;
    state.sync(policy.clone())?;
    if !policy.enabled() || !state.locked() || policy.hello_binding.is_none() {
        return Err("hello_disabled".into());
    }
    if !policy.hello_bound() {
        return Err("hello_binding".into());
    }
    hello::verify(&app, english.unwrap_or(false), false).await?;
    // A successful native verification belongs only to the checked policy.
    let updated = read(&s).await?;
    state.sync(updated.clone())?;
    if updated.revision != policy.revision || !updated.hello_bound() {
        return Err("stale".into());
    }
    let status = state.unlock_revision(policy.revision)?;
    audit::record(&s, audit::Event::Unlocked, None).await;
    publish(&app, status);
    Ok(status)
}

#[tauri::command]
pub async fn security_configure(
    app: tauri::AppHandle,
    s: State<'_, Storage>,
    state: State<'_, Security>,
    current: Option<String>,
    password: Option<String>,
    enabled: bool,
    idle_minutes: u16,
    hello: Option<bool>,
    english: Option<bool>,
) -> Result<Status> {
    if idle_minutes > 240 {
        return Err("invalid".into());
    }
    let _auth = state.auth.lock().await;
    let policy = read(&s).await?;
    state.sync(policy.clone())?;
    if state.locked() {
        return Err("locked".into());
    }
    if policy.enabled() {
        state.verify(&policy, current.ok_or("password")?).await?;
    }
    let verifier = if !enabled {
        None
    } else if let Some(secret) = password {
        let salt = secure::random()?;
        let key = secure::derive(secret, salt).await?;
        Some((salt, *key))
    } else {
        Some(policy.verifier.ok_or("password")?)
    };
    let mut hello_record = None;
    if let Some((salt, hash)) = verifier {
        let same_verifier = policy.verifier == verifier;
        let requested = hello.unwrap_or(same_verifier && policy.hello_binding.is_some());
        if requested {
            let fingerprint = fingerprint(&salt, &hash);
            let binding = if same_verifier
                && policy.hello_binding.is_some()
                && (hello.is_none() || policy.hello_bound())
            {
                policy.hello_binding.clone().ok_or("hello_binding")?
            } else {
                hello::verify(&app, english.unwrap_or(false), true).await?;
                protection::seal(HELLO_SCOPE, &fingerprint).map_err(|_| "hello_binding")?
            };
            hello_record = Some((fingerprint, binding));
        }
    }
    let (salt, hash) = verifier.map_or((None, None), |(salt, hash)| {
        (Some(salt.to_vec()), Some(hash.to_vec()))
    });
    let mut transaction = s.db.begin().await.map_err(|_| "storage")?;
    let changed=sqlx::query("UPDATE application_lock SET revision=revision+1,idle=?,salt=?,verifier=? WHERE id=1 AND revision=?")
        .bind(idle_minutes).bind(salt).bind(hash).bind(policy.revision).execute(&mut *transaction).await.map_err(|_|"storage")?.rows_affected();
    if changed != 1 {
        return Err("stale".into());
    }
    if let Some((fingerprint, binding)) = hello_record {
        sqlx::query("INSERT INTO application_hello(id,fingerprint,binding) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint,binding=excluded.binding")
            .bind(fingerprint.to_vec()).bind(binding).execute(&mut *transaction).await.map_err(|_|"storage")?;
    } else {
        sqlx::query("DELETE FROM application_hello WHERE id=1")
            .execute(&mut *transaction)
            .await
            .map_err(|_| "storage")?;
    }
    transaction.commit().await.map_err(|_| "storage")?;
    let updated = read(&s).await?;
    let revision = updated.revision;
    state.sync(updated)?;
    // Never unlock a concurrently changed revision.
    if revision != policy.revision + 1 {
        return Err("stale".into());
    }
    let status = state.unlock_revision(revision)?;
    publish(&app, status);
    Ok(status)
}

pub fn allowed_while_locked(command: &str) -> bool {
    #[cfg(all(windows, debug_assertions))]
    if command == "desktop_fixture" && std::env::var_os("TIDETERM_TEST_DIR").is_some() {
        return true;
    }
    matches!(
        command,
        "security_status"
            | "security_unlock"
            | "security_unlock_hello"
            | "security_hello_availability"
            | "ui_language"
            | "security_lock"
            | "ack"
            | "active_tasks"
            | "resize_pty"
            | "report_lag"
            | "probe_connections"
            | "close_session"
            | "monitor_stop"
            | "shutdown_sessions"
            | "checkpoint_window"
            | "remember_window_layout"
    )
}

#[cfg(windows)]
fn should_lock(idle: u16) -> bool {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        return std::path::PathBuf::from(dir)
            .join("simulate-away")
            .is_file();
    }
    use windows_sys::Win32::{
        System::{
            RemoteDesktop::{
                WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
                WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK,
            },
            SystemInformation::GetTickCount,
        },
        UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
    };
    // Read session and idle state. No desktop or session switching is performed.
    let mut buffer = std::ptr::null_mut();
    let mut bytes = 0;
    let locked = unsafe {
        if WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut buffer,
            &mut bytes,
        ) != 0
            && !buffer.is_null()
        {
            let result = if (bytes as usize) >= std::mem::size_of::<WTSINFOEXW>() {
                let info = std::ptr::read_unaligned(buffer.cast::<WTSINFOEXW>());
                info.Level == 1
                    && info.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK as i32
            } else {
                false
            };
            WTSFreeMemory(buffer.cast());
            result
        } else {
            false
        }
    };
    if locked {
        return true;
    }
    if idle == 0 {
        return false;
    }
    let mut input = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    unsafe {
        GetLastInputInfo(&mut input) != 0
            && GetTickCount().wrapping_sub(input.dwTime) >= u32::from(idle) * 60000
    }
}

#[cfg(not(windows))]
fn should_lock(_: u16) -> bool {
    false
}

pub async fn observe(app: tauri::AppHandle) {
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let store = app.state::<Storage>();
        let state = app.state::<Security>();
        let Ok(before) = state.status() else { continue };
        if let Ok(policy) = read(&store).await {
            let _ = state.sync(policy);
        }
        if let Ok(status) = state.status() {
            if status.enabled && !status.locked && should_lock(status.idle_minutes) {
                let _ = lock_current(&store, &state).await;
            }
        }
        if let Ok(after) = state.status() {
            if before != after {
                publish(&app, after);
            }
        }
    }
}
