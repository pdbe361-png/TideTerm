use crate::{session::Result, storage::Storage};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{sync::Notify, time::Instant};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    pub per_session: usize,
    pub window: usize,
    pub task_rate: u32,
    pub total_rate: u32,
    pub upload_rate: u32,
    pub download_rate: u32,
    pub adaptive: bool,
    pub auto_resume: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            per_session: 3,
            window: 4,
            task_rate: 0,
            total_rate: 0,
            upload_rate: 0,
            download_rate: 0,
            adaptive: false,
            auto_resume: false,
        }
    }
}

impl Preferences {
    fn valid(self) -> bool {
        (1..=8).contains(&self.per_session)
            && (1..=16).contains(&self.window)
            && [
                self.task_rate,
                self.total_rate,
                self.upload_rate,
                self.download_rate,
            ]
            .iter()
            .all(|rate| *rate <= 1_048_576)
    }
}

pub async fn load(db: &sqlx::SqlitePool) -> sqlx::Result<Preferences> {
    sqlx::query("CREATE TABLE IF NOT EXISTS transfer_preferences(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)")
        .execute(db).await?;
    let raw: Option<String> =
        sqlx::query_scalar("SELECT body FROM transfer_preferences WHERE id=1")
            .fetch_optional(db)
            .await?;
    Ok(raw
        .and_then(|v| serde_json::from_str::<Preferences>(&v).ok())
        .filter(|p| p.valid())
        .unwrap_or_default())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Destination {
    namespace: String,
    path: String,
    directory: bool,
}

impl Destination {
    pub fn remote(profile: &crate::storage::Profile, path: &str, directory: bool) -> Self {
        Self {
            namespace: format!(
                "{}:{}:{}",
                profile.host.to_lowercase(),
                profile.port,
                profile.jump_id
            ),
            path: format!(
                "/{}",
                path.split('/')
                    .filter(|value| !value.is_empty())
                    .collect::<Vec<_>>()
                    .join("/")
            ),
            directory,
        }
    }

    pub async fn local(path: &std::path::Path, directory: bool) -> Result<Self> {
        if !path.is_absolute() {
            return Err("path".into());
        }
        let parent = path.parent().ok_or("path")?;
        let name = path.file_name().ok_or("path")?;
        let path = tokio::fs::canonicalize(parent)
            .await
            .unwrap_or_else(|_| parent.to_path_buf())
            .join(name);
        let text = crate::browse::path_text(&path)?
            .replace('\\', "/")
            .to_uppercase();
        let key = if let Some(unc) = text.strip_prefix("//?/UNC/") {
            format!("//{unc}")
        } else {
            text.strip_prefix("//?/").unwrap_or(&text).to_owned()
        };
        Ok(Self {
            namespace: String::new(),
            path: key,
            directory,
        })
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.namespace == other.namespace
            && (self.path == other.path
                || self.directory && child_of(&other.path, &self.path)
                || other.directory && child_of(&self.path, &other.path))
    }
}

fn child_of(path: &str, parent: &str) -> bool {
    path.strip_prefix(parent)
        .is_some_and(|rest| rest.starts_with('/'))
}

struct Task {
    number: u64,
    sessions: Vec<String>,
    destination: Destination,
}

#[derive(Clone, Copy)]
struct Adaptation {
    limit: usize,
    successes: usize,
}

#[derive(Clone, Copy)]
pub enum Direction {
    Upload,
    Download,
    Relay,
}

#[derive(Clone, Copy)]
struct Bandwidth {
    total: Instant,
    upload: Instant,
    download: Instant,
}

impl Bandwidth {
    fn new() -> Self {
        let now = Instant::now();
        Self {
            total: now,
            upload: now,
            download: now,
        }
    }

    fn reserve(next: &mut Instant, rate: u32, bytes: usize, now: Instant) -> Instant {
        if rate == 0 {
            return now;
        }
        *next =
            (*next).max(now) + Duration::from_secs_f64(bytes as f64 / (f64::from(rate) * 1024.0));
        *next
    }

    fn due(&mut self, preferences: Preferences, direction: Direction, bytes: usize) -> Instant {
        let now = Instant::now();
        let total = if matches!(direction, Direction::Relay) {
            bytes * 2
        } else {
            bytes
        };
        let mut due = Self::reserve(&mut self.total, preferences.total_rate, total, now);
        if matches!(direction, Direction::Upload | Direction::Relay) {
            due = due.max(Self::reserve(
                &mut self.upload,
                preferences.upload_rate,
                bytes,
                now,
            ));
        }
        if matches!(direction, Direction::Download | Direction::Relay) {
            due = due.max(Self::reserve(
                &mut self.download,
                preferences.download_rate,
                bytes,
                now,
            ));
        }
        due
    }
}

struct State {
    preferences: Preferences,
    sequence: u64,
    waiting: VecDeque<Task>,
    active: HashMap<u64, Task>,
    peak: usize,
    last: Option<String>,
    adaptation: HashMap<String, Adaptation>,
    bandwidth: Bandwidth,
}

impl State {
    fn limit(&self, session: &str) -> usize {
        self.adaptation
            .get(session)
            .filter(|_| self.preferences.adaptive)
            .map_or(self.preferences.per_session, |a| {
                a.limit.min(self.preferences.per_session)
            })
    }

    fn eligible(&self, index: usize, task: &Task) -> bool {
        if self.active.len() >= self.preferences.window {
            return false;
        }
        if task.sessions.iter().any(|session| {
            self.active
                .values()
                .filter(|entry| entry.sessions.contains(session))
                .count()
                >= self.limit(session)
        }) {
            return false;
        }
        !self
            .active
            .values()
            .any(|entry| entry.destination.overlaps(&task.destination))
            && !self
                .waiting
                .iter()
                .take(index)
                .any(|entry| entry.destination.overlaps(&task.destination))
    }

    fn next(&self) -> Option<usize> {
        // Alternate the last served source session when another session is ready.
        // FIFO order is preserved for any tasks sharing a destination.
        let mut eligible = self
            .waiting
            .iter()
            .enumerate()
            .filter(|(i, task)| self.eligible(*i, task));
        let first = eligible.next()?;
        if first.1.sessions.first() != self.last.as_ref() {
            return Some(first.0);
        }
        eligible
            .find(|(_, task)| task.sessions.first() != self.last.as_ref())
            .map(|(i, _)| i)
            .or(Some(first.0))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub active: usize,
    pub waiting: usize,
    pub window: usize,
    pub per_session: usize,
    pub peak: usize,
    pub uploaded: u64,
    pub downloaded: u64,
    pub idle_channels: usize,
    pub sessions: Vec<SessionLoad>,
}

#[derive(Serialize)]
pub struct SessionLoad {
    pub connection: String,
    pub active: usize,
    pub waiting: usize,
    pub limit: usize,
}

pub struct Scheduler {
    state: Mutex<State>,
    uploaded: AtomicU64,
    downloaded: AtomicU64,
    changed: Notify,
    config_update: tokio::sync::Mutex<()>,
}

impl Scheduler {
    pub fn new(preferences: Preferences) -> Self {
        Self {
            state: Mutex::new(State {
                preferences,
                sequence: 0,
                waiting: VecDeque::new(),
                active: HashMap::new(),
                peak: 0,
                last: None,
                adaptation: HashMap::new(),
                bandwidth: Bandwidth::new(),
            }),
            uploaded: AtomicU64::new(0),
            downloaded: AtomicU64::new(0),
            changed: Notify::new(),
            config_update: tokio::sync::Mutex::new(()),
        }
    }

    pub fn preferences(&self) -> Preferences {
        self.state.lock().map(|s| s.preferences).unwrap_or_default()
    }

    fn configure(&self, preferences: Preferences) -> Result<()> {
        if !preferences.valid() {
            return Err("invalid".into());
        }
        let mut state = self.state.lock().map_err(|_| "busy")?;
        let previous = state.preferences;
        if !preferences.adaptive || preferences.per_session != previous.per_session {
            state.adaptation.clear();
        }
        if preferences.total_rate != previous.total_rate
            || preferences.upload_rate != previous.upload_rate
            || preferences.download_rate != previous.download_rate
        {
            state.bandwidth = Bandwidth::new();
        }
        state.preferences = preferences;
        drop(state);
        self.changed.notify_waiters();
        Ok(())
    }

    pub async fn acquire(
        self: &Arc<Self>,
        sessions: Vec<String>,
        destination: Destination,
        cancel: &CancellationToken,
    ) -> Result<Lease> {
        let number = {
            let mut state = self.state.lock().map_err(|_| "busy")?;
            if state.waiting.len() >= 512 {
                return Err("busy".into());
            }
            state.sequence += 1;
            let number = state.sequence;
            state.waiting.push_back(Task {
                number,
                sessions,
                destination,
            });
            number
        };
        let mut pending = Pending {
            scheduler: Arc::clone(self),
            number,
            granted: false,
        };
        self.changed.notify_waiters();
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if cancel.is_cancelled() {
                return Err("cancel".into());
            }
            {
                let mut state = self.state.lock().map_err(|_| "busy")?;
                if let Some(index) = state.next() {
                    if state.waiting[index].number == number {
                        let task = state.waiting.remove(index).ok_or("busy")?;
                        state.last = task.sessions.first().cloned();
                        state.active.insert(number, task);
                        state.peak = state.peak.max(state.active.len());
                        pending.granted = true;
                        self.changed.notify_waiters();
                        return Ok(Lease {
                            scheduler: Arc::clone(self),
                            number,
                        });
                    }
                }
            }
            tokio::select! { _=cancel.cancelled()=>return Err("cancel".into()), _=changed=>{} }
        }
    }

    pub fn feedback(&self, session: &str, result: &Result<()>) {
        if let Ok(mut state) = self.state.lock() {
            if !state.preferences.adaptive {
                return;
            }
            let limit = state.preferences.per_session;
            let slow = matches!(
                result.as_ref().err().map(String::as_str),
                Some("stalled" | "sftp" | "transfer" | "timeout")
            );
            if !slow && result.is_err() {
                return;
            }
            if !state.adaptation.contains_key(session) && state.adaptation.len() >= 512 {
                state.adaptation.clear();
            }
            let entry = state
                .adaptation
                .entry(session.to_owned())
                .or_insert(Adaptation {
                    limit,
                    successes: 0,
                });
            if slow {
                entry.limit = entry.limit.saturating_sub(1).max(1);
                entry.successes = 0;
            } else if entry.limit < limit {
                entry.successes += 1;
                if entry.successes >= 4 {
                    entry.limit += 1;
                    entry.successes = 0;
                }
            }
        }
        self.changed.notify_waiters();
    }

    pub fn chunk_size(&self, direction: Direction, task_rate: u32) -> usize {
        let config = self.preferences();
        let upload = if matches!(direction, Direction::Upload | Direction::Relay) {
            config.upload_rate
        } else {
            0
        };
        let download = if matches!(direction, Direction::Download | Direction::Relay) {
            config.download_rate
        } else {
            0
        };
        [task_rate, config.total_rate, upload, download]
            .into_iter()
            .filter(|rate| *rate > 0)
            .min()
            .map_or(262_144, |rate| (rate as usize * 128).clamp(128, 65_536))
    }

    pub async fn pace(&self, direction: Direction, bytes: usize) {
        let due = self.state.lock().ok().map(|mut state| {
            let config = state.preferences;
            state.bandwidth.due(config, direction, bytes)
        });
        if let Some(due) = due.filter(|due| *due > Instant::now()) {
            tokio::time::sleep_until(due).await;
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut sessions = HashMap::<String, (usize, usize)>::new();
        for task in state.active.values() {
            for id in &task.sessions {
                sessions.entry(id.clone()).or_default().0 += 1;
            }
        }
        for task in &state.waiting {
            for id in &task.sessions {
                sessions.entry(id.clone()).or_default().1 += 1;
            }
        }
        Snapshot {
            active: state.active.len(),
            waiting: state.waiting.len(),
            window: state.preferences.window,
            per_session: state.preferences.per_session,
            peak: state.peak,
            uploaded: self.uploaded.load(Ordering::Relaxed),
            downloaded: self.downloaded.load(Ordering::Relaxed),
            idle_channels: 0,
            sessions: sessions
                .into_iter()
                .map(|(connection, (active, waiting))| SessionLoad {
                    limit: state.limit(&connection),
                    connection,
                    active,
                    waiting,
                })
                .collect(),
        }
    }

    pub fn record_bytes(&self, direction: Direction, bytes: usize) {
        if matches!(direction, Direction::Upload | Direction::Relay) {
            self.uploaded.fetch_add(bytes as u64, Ordering::Relaxed);
        }
        if matches!(direction, Direction::Download | Direction::Relay) {
            self.downloaded.fetch_add(bytes as u64, Ordering::Relaxed);
        }
    }
}

struct Pending {
    scheduler: Arc<Scheduler>,
    number: u64,
    granted: bool,
}
impl Drop for Pending {
    fn drop(&mut self) {
        if !self.granted {
            if let Ok(mut state) = self.scheduler.state.lock() {
                state.waiting.retain(|task| task.number != self.number);
            }
            self.scheduler.changed.notify_waiters();
        }
    }
}

pub struct Lease {
    scheduler: Arc<Scheduler>,
    number: u64,
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut state) = self.scheduler.state.lock() {
            state.active.remove(&self.number);
        }
        self.scheduler.changed.notify_waiters();
    }
}

#[tauri::command]
pub fn transfer_preferences(db: tauri::State<'_, Storage>) -> Preferences {
    db.transfers.preferences()
}

#[tauri::command]
pub async fn save_transfer_preferences(
    db: tauri::State<'_, Storage>,
    preferences: Preferences,
) -> Result<Preferences> {
    if !preferences.valid() {
        return Err("invalid".into());
    }
    let _guard = db.transfers.config_update.lock().await;
    sqlx::query("INSERT INTO transfer_preferences(id,body) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
        .bind(serde_json::to_string(&preferences).map_err(|_| "invalid")?)
        .execute(&db.db).await.map_err(|_| "storage")?;
    db.transfers.configure(preferences)?;
    Ok(preferences)
}

#[tauri::command]
pub fn transfer_load(
    db: tauri::State<'_, Storage>,
    sessions: tauri::State<'_, crate::session::Sessions>,
) -> Snapshot {
    let mut load = db.transfers.snapshot();
    load.idle_channels = sessions.idle_transfer_channels();
    load
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(path: &str, directory: bool) -> Destination {
        Destination {
            namespace: "fixture".into(),
            path: path.into(),
            directory,
        }
    }
    async fn queued(scheduler: &Scheduler, expected: usize) {
        tokio::time::timeout(Duration::from_secs(2), async {
            while scheduler.snapshot().waiting != expected {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }
    fn request(
        scheduler: &Arc<Scheduler>,
        session: &str,
        destination: Destination,
        cancel: CancellationToken,
    ) -> tokio::task::JoinHandle<Result<Lease>> {
        let scheduler = Arc::clone(scheduler);
        let session = session.to_owned();
        tokio::spawn(async move { scheduler.acquire(vec![session], destination, &cancel).await })
    }

    #[tokio::test]
    async fn same_session_and_window_limits_fair_waiting_and_cancel() {
        let config = Preferences {
            per_session: 2,
            window: 2,
            ..Default::default()
        };
        let scheduler = Arc::new(Scheduler::new(config));
        let token = CancellationToken::new();
        let one = scheduler
            .acquire(vec!["a".into()], path("/one", false), &token)
            .await
            .unwrap();
        let two = scheduler
            .acquire(vec!["a".into()], path("/two", false), &token)
            .await
            .unwrap();
        assert_eq!(scheduler.snapshot().active, 2);
        let cancelled = token.child_token();
        let third = request(&scheduler, "a", path("/three", false), cancelled.clone());
        queued(&scheduler, 1).await;
        let other = request(&scheduler, "b", path("/other", false), token.child_token());
        queued(&scheduler, 2).await;
        drop(one);
        let peer = tokio::time::timeout(Duration::from_secs(2), other)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(scheduler.snapshot().waiting, 1);
        assert_eq!(scheduler.snapshot().active, 2);
        cancelled.cancel();
        assert!(matches!(third.await.unwrap(), Err(code) if code == "cancel"));
        drop(two);
        drop(peer);
        assert_eq!(scheduler.snapshot().active, 0);
        assert_eq!(scheduler.snapshot().waiting, 0);
    }

    #[tokio::test]
    async fn target_locks_relay_limits_and_live_preferences() {
        let config = Preferences {
            per_session: 2,
            window: 4,
            ..Default::default()
        };
        let scheduler = Arc::new(Scheduler::new(config));
        let token = CancellationToken::new();
        let parent = scheduler
            .acquire(vec!["a".into()], path("/dir", true), &token)
            .await
            .unwrap();
        let child = request(
            &scheduler,
            "b",
            path("/dir/file", false),
            token.child_token(),
        );
        queued(&scheduler, 1).await;
        let relay = scheduler
            .acquire(
                vec!["a".into(), "b".into()],
                path("/independent", false),
                &token,
            )
            .await
            .unwrap();
        assert_eq!(scheduler.snapshot().active, 2);
        scheduler
            .configure(Preferences {
                per_session: 1,
                window: 1,
                ..config
            })
            .unwrap();
        assert_eq!(scheduler.snapshot().active, 2);
        drop(parent);
        assert!(!child.is_finished());
        drop(relay);
        let lease = tokio::time::timeout(Duration::from_secs(2), child)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let conflict = request(
            &scheduler,
            "c",
            path("/dir/file", false),
            token.child_token(),
        );
        queued(&scheduler, 1).await;
        drop(lease);
        drop(conflict.await.unwrap().unwrap());
        assert_eq!(scheduler.snapshot().active, 0);
    }

    #[test]
    fn aggregate_direction_rates_and_adaptation() {
        let config = Preferences {
            total_rate: 64,
            upload_rate: 32,
            download_rate: 64,
            adaptive: true,
            ..Default::default()
        };
        let mut bandwidth = Bandwidth::new();
        let start = Instant::now();
        let a = bandwidth.due(config, Direction::Upload, 1024);
        let b = bandwidth.due(config, Direction::Upload, 1024);
        let c = bandwidth.due(config, Direction::Relay, 1024);
        assert!(a >= start + Duration::from_millis(30));
        assert!(b >= a + Duration::from_millis(31));
        assert!(c >= b + Duration::from_millis(31));
        let scheduler = Scheduler::new(config);
        scheduler.feedback("a", &Err("stalled".into()));
        assert_eq!(scheduler.state.lock().unwrap().limit("a"), 2);
        for _ in 0..4 {
            scheduler.feedback("a", &Ok(()));
        }
        assert_eq!(scheduler.state.lock().unwrap().limit("a"), 3);
        assert_eq!(scheduler.chunk_size(Direction::Upload, 0), 4096);
        assert!(!Preferences {
            per_session: 9,
            ..config
        }
        .valid());
    }

    #[tokio::test]
    async fn preferences_legacy_database_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let store = Storage::new(dir.path()).await.unwrap();
        assert_eq!(store.transfers.preferences(), Preferences::default());
        let config = Preferences {
            per_session: 6,
            window: 12,
            total_rate: 256,
            auto_resume: true,
            ..Default::default()
        };
        sqlx::query("INSERT INTO transfer_preferences VALUES(1,?)")
            .bind(serde_json::to_string(&config).unwrap())
            .execute(&store.db)
            .await
            .unwrap();
        store.db.close().await;
        let reopened = Storage::new(dir.path()).await.unwrap();
        assert_eq!(reopened.transfers.preferences(), config);
        reopened.db.close().await;
    }
}
