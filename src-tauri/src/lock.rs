//! A local application lock. The persisted verifier is salted; each process
//! remembers its unlocked revision and observes shared lock revisions.
use crate::{audit, secure, session::Result, storage::Storage};
use serde::Serialize;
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
}
impl Policy {
    fn enabled(&self) -> bool {
        self.verifier.is_some()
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
    Ok(())
}

async fn read(store: &Storage) -> Result<Policy> {
    let (revision, idle, salt, verifier): (i64, u16, Option<Vec<u8>>, Option<Vec<u8>>) =
        sqlx::query_as("SELECT revision,idle,salt,verifier FROM application_lock WHERE id=1")
            .fetch_one(&store.db)
            .await
            .map_err(|_| "storage")?;
    let verifier = match (salt, verifier) {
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
    Ok(Policy {
        revision,
        idle,
        verifier,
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

fn publish(app: &tauri::AppHandle, status: Status) {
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
pub async fn security_configure(
    app: tauri::AppHandle,
    s: State<'_, Storage>,
    state: State<'_, Security>,
    current: Option<String>,
    password: Option<String>,
    enabled: bool,
    idle_minutes: u16,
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
    let (salt, hash) = verifier.map_or((None, None), |(salt, hash)| {
        (Some(salt.to_vec()), Some(hash.to_vec()))
    });
    let changed=sqlx::query("UPDATE application_lock SET revision=revision+1,idle=?,salt=?,verifier=? WHERE id=1 AND revision=?")
        .bind(idle_minutes).bind(salt).bind(hash).bind(policy.revision).execute(&s.db).await.map_err(|_|"storage")?.rows_affected();
    if changed != 1 {
        return Err("stale".into());
    }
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
            | "security_lock"
            | "ack"
            | "active_tasks"
            | "resize_pty"
            | "report_lag"
            | "probe_connections"
            | "close_session"
            | "shutdown_sessions"
            | "checkpoint_window"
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
