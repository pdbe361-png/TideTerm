//! Multi-host monitoring over explicitly selected, already authenticated SSH
//! generations. One bounded scheduler owns all sampling for this window.
use crate::{
    monitor_data::{self, Base, Details},
    session::{Id, Result, Sessions},
    sftp::Files,
    storage::Profile,
};
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tokio::{
    sync::{watch, Semaphore},
    task::JoinSet,
    time::{sleep, timeout, Instant},
};
use tokio_util::sync::CancellationToken;

const BASE: &str = include_str!("monitor_base.sh");
const DETAILS: &str = include_str!("monitor_details.sh");
const MAX_TARGETS: usize = 50;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Sampling {
    interval: u64,
    detail_interval: u64,
    concurrency: usize,
}

impl Sampling {
    fn valid(&self) -> bool {
        matches!(self.interval, 5 | 10 | 15 | 30 | 60)
            && matches!(self.detail_interval, 15 | 30 | 60 | 120)
            && (1..=4).contains(&self.concurrency)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    at_ms: u64,
    tick_ms: u64,
    elapsed_ms: u64,
    data: Base,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    at_ms: u64,
    data: Details,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Sample {
        run: String,
        id: Id,
        sample: Snapshot,
    },
    Details {
        run: String,
        id: Id,
        inventory: Inventory,
    },
    Error {
        run: String,
        id: Id,
        part: &'static str,
        reason: String,
    },
    Offline {
        run: String,
        id: Id,
    },
    Ended {
        run: String,
        reason: &'static str,
    },
}

#[derive(Default)]
struct Counts {
    active: AtomicUsize,
    peak: AtomicUsize,
}

struct SampleGuard(Arc<Counts>);

impl SampleGuard {
    fn new(counts: &Arc<Counts>) -> Self {
        let active = counts.active.fetch_add(1, Ordering::AcqRel) + 1;
        counts.peak.fetch_max(active, Ordering::Relaxed);
        Self(counts.clone())
    }
}

impl Drop for SampleGuard {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::AcqRel);
    }
}

struct Active {
    run: String,
    cancel: CancellationToken,
    done: watch::Receiver<bool>,
    targets: usize,
    counts: Arc<Counts>,
}

#[derive(Clone, Default)]
pub struct MonitorState(
    Arc<Mutex<Option<Active>>>,
    Arc<Mutex<Option<ArchiveAccess>>>,
);

struct ArchiveAccess {
    run: String,
    targets: Vec<(Id, Profile)>,
}

struct RunGuard {
    state: MonitorState,
    run: String,
    done: watch::Sender<bool>,
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.state.0.lock() {
            if slot.as_ref().is_some_and(|active| active.run == self.run) {
                *slot = None;
            }
        }
        self.done.send_replace(true);
    }
}

impl MonitorState {
    fn reserve(
        &self,
        run: String,
        targets: usize,
    ) -> Result<(RunGuard, CancellationToken, Arc<Counts>)> {
        let mut slot = self.0.lock().map_err(|_| "busy")?;
        if slot.is_some() {
            return Err("busy".into());
        }
        let cancel = CancellationToken::new();
        let counts = Arc::new(Counts::default());
        let (done, receiver) = watch::channel(false);
        *slot = Some(Active {
            run: run.clone(),
            cancel: cancel.clone(),
            done: receiver,
            targets,
            counts: counts.clone(),
        });
        Ok((
            RunGuard {
                state: self.clone(),
                run,
                done,
            },
            cancel,
            counts,
        ))
    }

    pub fn cancel_all(&self) {
        if let Ok(slot) = self.0.lock() {
            if let Some(active) = slot.as_ref() {
                active.cancel.cancel();
            }
        }
        if let Ok(mut archive) = self.1.lock() {
            *archive = None;
        }
    }

    pub(crate) fn archive_profile(&self, run: &str, id: &Id) -> Result<Profile> {
        let archive = self.1.lock().map_err(|_| "stale")?;
        archive
            .as_ref()
            .filter(|access| access.run == run)
            .and_then(|access| access.targets.iter().find(|(target, _)| target == id))
            .map(|(_, profile)| profile.clone())
            .ok_or_else(|| "stale".into())
    }

    async fn stop(&self, run: &str) -> Result<()> {
        let mut done = {
            let slot = self.0.lock().map_err(|_| "busy")?;
            let Some(active) = slot.as_ref() else {
                return Ok(());
            };
            if active.run != run {
                return Err("stale".into());
            }
            active.cancel.cancel();
            active.done.clone()
        };
        timeout(Duration::from_secs(5), async {
            while !*done.borrow_and_update() {
                if done.changed().await.is_err() {
                    break;
                }
            }
        })
        .await
        .map_err(|_| "busy".into())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    run: Option<String>,
    targets: usize,
    sampling: usize,
    peak: usize,
}

#[tauri::command]
pub fn monitor_status(state: State<'_, MonitorState>) -> Result<Status> {
    let slot = state.0.lock().map_err(|_| "busy")?;
    Ok(if let Some(active) = slot.as_ref() {
        Status {
            run: Some(active.run.clone()),
            targets: active.targets,
            sampling: active.counts.active.load(Ordering::Acquire),
            peak: active.counts.peak.load(Ordering::Relaxed),
        }
    } else {
        Status {
            run: None,
            targets: 0,
            sampling: 0,
            peak: 0,
        }
    })
}

#[tauri::command]
pub async fn monitor_stop(state: State<'_, MonitorState>, run: String) -> Result<()> {
    state.stop(&run).await
}

struct Target {
    id: Id,
    files: Arc<Files>,
}

fn resolve_targets(sessions: &Sessions, ids: Vec<Id>) -> Result<Vec<Target>> {
    if ids.is_empty() || ids.len() > MAX_TARGETS {
        return Err("targets".into());
    }
    let mut tabs = HashSet::new();
    let mut connections = HashSet::new();
    let mut targets = Vec::with_capacity(ids.len());
    for id in ids {
        if uuid::Uuid::parse_str(&id.tab_id).is_err()
            || uuid::Uuid::parse_str(&id.connection_id).is_err()
            || !tabs.insert(id.tab_id.clone())
            || !connections.insert(id.connection_id.clone())
        {
            return Err("targets".into());
        }
        let files = sessions.files(&id)?;
        if files.profile.get().is_none() || files.stop.is_cancelled() || files.transport().is_err()
        {
            return Err("stale".into());
        }
        targets.push(Target { id, files });
    }
    Ok(targets)
}

#[tauri::command]
pub fn monitor_start(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    state: State<'_, MonitorState>,
    run: String,
    targets: Vec<Id>,
    sampling: Sampling,
    channel: Channel<Event>,
) -> Result<()> {
    if uuid::Uuid::parse_str(&run).is_err() || !sampling.valid() {
        return Err("invalid".into());
    }
    if app.state::<crate::lock::Security>().locked() {
        return Err("locked".into());
    }
    let targets = resolve_targets(&sessions, targets)?;
    let (guard, cancel, counts) = state.reserve(run.clone(), targets.len())?;
    *state.1.lock().map_err(|_| "busy")? = Some(ArchiveAccess {
        run: run.clone(),
        targets: targets
            .iter()
            .map(|target| {
                Ok((
                    target.id.clone(),
                    target.files.profile.get().ok_or("stale")?.clone(),
                ))
            })
            .collect::<Result<Vec<_>>>()?,
    });
    if app.state::<crate::lock::Security>().locked() {
        cancel.cancel();
        if let Ok(mut archive) = state.1.lock() {
            *archive = None;
        }
        return Err("locked".into());
    }
    let semaphore = Arc::new(Semaphore::new(sampling.concurrency));
    tauri::async_runtime::spawn(async move {
        let origin = Instant::now();
        let mut workers = JoinSet::new();
        for target in targets {
            let runner = Runner {
                run: run.clone(),
                sampling,
                channel: channel.clone(),
                cancel: cancel.clone(),
                semaphore: semaphore.clone(),
                counts: counts.clone(),
                origin,
            };
            workers.spawn(async move { runner.monitor(target).await });
        }
        while let Some(result) = workers.join_next().await {
            if result.is_err() {
                cancel.cancel();
                crate::diagnostics::record(crate::diagnostics::Record::Error);
            }
        }
        let reason = if cancel.is_cancelled() {
            "stopped"
        } else {
            "offline"
        };
        drop(guard);
        let _ = channel.send(Event::Ended { run, reason });
    });
    Ok(())
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Copy)]
enum Part {
    Base,
    Details,
}

impl Part {
    fn script(self) -> &'static str {
        match self {
            Self::Base => BASE,
            Self::Details => DETAILS,
        }
    }
    fn limit(self) -> usize {
        match self {
            Self::Base => monitor_data::BASE_LIMIT,
            Self::Details => monitor_data::DETAIL_LIMIT,
        }
    }
    fn deadline(self) -> Duration {
        Duration::from_secs(match self {
            Self::Base => 9,
            Self::Details => 25,
        })
    }
}

struct Runner {
    run: String,
    sampling: Sampling,
    channel: Channel<Event>,
    cancel: CancellationToken,
    semaphore: Arc<Semaphore>,
    counts: Arc<Counts>,
    origin: Instant,
}

impl Runner {
    fn send(&self, event: Event) -> bool {
        if self.cancel.is_cancelled() {
            return false;
        }
        if self.channel.send(event).is_err() {
            // An abandoned IPC listener cannot leave a sampler behind.
            self.cancel.cancel();
            return false;
        }
        true
    }

    fn offline(&self, id: Id) {
        let _ = self.send(Event::Offline {
            run: self.run.clone(),
            id,
        });
    }

    fn error(&self, id: &Id, part: &'static str, reason: String) -> bool {
        self.send(Event::Error {
            run: self.run.clone(),
            id: id.clone(),
            part,
            reason,
        })
    }

    async fn monitor(&self, target: Target) {
        let mut detail_due = Instant::now();
        loop {
            let started = Instant::now();
            let base = self
                .collect(&target.files, Part::Base)
                .await
                .and_then(|raw| monitor_data::parse_base(&raw));
            if target.files.stop.is_cancelled() {
                self.offline(target.id);
                return;
            }
            let sampled = match base {
                Ok(data) => {
                    let sample = Snapshot {
                        at_ms: unix_ms(),
                        tick_ms: self.origin.elapsed().as_millis() as u64,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        data,
                    };
                    if !self.send(Event::Sample {
                        run: self.run.clone(),
                        id: target.id.clone(),
                        sample,
                    }) {
                        return;
                    }
                    true
                }
                Err(reason) => {
                    if reason == "cancelled" {
                        return;
                    }
                    if reason == "closed" || target.files.stop.is_cancelled() {
                        self.offline(target.id);
                        return;
                    }
                    if !self.error(&target.id, "base", reason) {
                        return;
                    }
                    false
                }
            };
            if sampled && Instant::now() >= detail_due {
                let details = self
                    .collect(&target.files, Part::Details)
                    .await
                    .and_then(|raw| monitor_data::parse_details(&raw));
                if target.files.stop.is_cancelled() {
                    self.offline(target.id);
                    return;
                }
                detail_due = Instant::now() + Duration::from_secs(self.sampling.detail_interval);
                match details {
                    Ok(data) => {
                        if !self.send(Event::Details {
                            run: self.run.clone(),
                            id: target.id.clone(),
                            inventory: Inventory {
                                at_ms: unix_ms(),
                                data,
                            },
                        }) {
                            return;
                        }
                    }
                    Err(reason) => {
                        if reason == "cancelled" {
                            return;
                        }
                        if reason == "closed" || target.files.stop.is_cancelled() {
                            self.offline(target.id);
                            return;
                        }
                        if !self.error(&target.id, "details", reason) {
                            return;
                        }
                    }
                }
            }
            // Delay from completion instead of catching up missed ticks. Slow
            // hosts and a large selection cannot generate bursts of commands.
            tokio::select! {
                biased;
                _ = self.cancel.cancelled() => return,
                _ = target.files.stop.cancelled() => { self.offline(target.id); return; }
                _ = sleep(Duration::from_secs(self.sampling.interval)) => {}
            }
        }
    }

    async fn collect(&self, files: &Files, part: Part) -> Result<String> {
        let _permit = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => return Err("cancelled".into()),
            _ = files.stop.cancelled() => return Err("closed".into()),
            value = self.semaphore.acquire() => value.map_err(|_| "closed")?,
        };
        let _count = SampleGuard::new(&self.counts);
        let transport = files.transport()?;
        let mut ch = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => return Err("cancelled".into()),
            _ = files.stop.cancelled() => return Err("closed".into()),
            value = timeout(Duration::from_secs(6), transport.channel_open_session()) => {
                value.map_err(|_| "timeout")?.map_err(|_| "exec")?
            }
        };
        // Only fixed, bundled scripts form the command. The WebView supplies
        // connection IDs and numeric scheduling settings, never shell text.
        let script = part.script().replace("\r\n", "\n");
        let command = format!("/bin/sh -c '{}'", script.replace('\'', "'\\''"));
        let transfer = async {
            ch.exec(true, command.into_bytes())
                .await
                .map_err(|_| "exec")?;
            ch.eof().await.map_err(|_| "exec")?;
            let mut out = Vec::new();
            let mut stderr = 0;
            let mut status = None;
            while let Some(message) = ch.wait().await {
                match message {
                    ChannelMsg::Data { data } => {
                        if out.len() + stderr + data.len() > part.limit() {
                            return Err("limit".into());
                        }
                        out.extend_from_slice(&data);
                    }
                    ChannelMsg::ExtendedData { data, .. } => {
                        stderr += data.len();
                        if out.len() + stderr > part.limit() {
                            return Err("limit".into());
                        }
                    }
                    ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                    ChannelMsg::Failure => return Err("exec".into()),
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
            if status.is_some_and(|code| code != 0) {
                return Err("exec".into());
            }
            Ok(String::from_utf8_lossy(&out).into_owned())
        };
        let outcome = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => Err("cancelled".into()),
            _ = files.stop.cancelled() => Err("closed".into()),
            value = timeout(part.deadline(), transfer) => value.map_err(|_| "timeout".to_owned()).and_then(|result| result),
        };
        let _ = timeout(Duration::from_secs(1), ch.close()).await;
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn one_generation_is_cancelled_before_another_can_start() {
        let state = MonitorState::default();
        let (guard, token, _) = state.reserve("first".to_owned(), 2).unwrap();
        assert!(state.reserve("second".to_owned(), 1).is_err());
        assert!(state.stop("wrong").await.is_err());
        let stopped = state.clone();
        let task = tokio::spawn(async move { stopped.stop("first").await });
        token.cancelled().await;
        drop(guard);
        assert!(task.await.unwrap().is_ok());
        let (_guard, _, _) = state.reserve("second".to_owned(), 1).unwrap();
        state.cancel_all();
    }

    #[test]
    fn selection_and_sampling_limits() {
        assert!(Sampling {
            interval: 5,
            detail_interval: 15,
            concurrency: 4
        }
        .valid());
        assert!(!Sampling {
            interval: 1,
            detail_interval: 15,
            concurrency: 4
        }
        .valid());
        assert!(!Sampling {
            interval: 5,
            detail_interval: 1,
            concurrency: 4
        }
        .valid());
        assert!(!Sampling {
            interval: 5,
            detail_interval: 15,
            concurrency: 5
        }
        .valid());
        assert!(resolve_targets(&Sessions::default(), vec![]).is_err());
        let ids = (0..=MAX_TARGETS)
            .map(|_| Id {
                tab_id: uuid::Uuid::new_v4().to_string(),
                connection_id: uuid::Uuid::new_v4().to_string(),
            })
            .collect::<Vec<_>>();
        assert_eq!(
            resolve_targets(&Sessions::default(), ids.clone())
                .err()
                .as_deref(),
            Some("targets")
        );
        assert_eq!(
            resolve_targets(&Sessions::default(), ids[..MAX_TARGETS].to_vec())
                .err()
                .as_deref(),
            Some("stale")
        );
    }
}
