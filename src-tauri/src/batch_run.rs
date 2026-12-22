//! One batch dispatcher per window. A preview is a single-use capability;
//! every queued row retains the exact authenticated connection and identity.
use crate::{
    batch_catalog::TaskTemplate,
    batch_plan::{
        self, Identity, Plan, Prepared, Request, Retry, Review, Schedule, TargetInfo, TemplateRef,
    },
    lock::Security,
    session::{Result, Sessions},
    storage::Storage,
};
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::State;
use tokio::{sync::Notify, task::JoinSet, time::timeout};
use tokio_util::sync::CancellationToken;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Pending,
    Running,
    Succeeded,
    Failed,
    NotStarted,
    Unknown,
    Cancelled,
    Skipped,
}
impl Phase {
    fn finished(self) -> bool {
        !matches!(self, Self::Pending | Self::Running)
    }
    fn failure(self) -> bool {
        matches!(self, Self::Failed | Self::NotStarted | Self::Unknown)
    }
    fn retryable(self, checked_unknown: bool) -> bool {
        matches!(
            self,
            Self::Failed | Self::NotStarted | Self::Cancelled | Self::Skipped
        ) || (self == Self::Unknown && checked_unknown)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub target: TargetInfo,
    pub phase: Phase,
    pub started_at: Option<u64>,
    pub finished_at: Option<u64>,
    pub elapsed_ms: u64,
    pub exit_code: Option<u32>,
    pub reason: String,
    pub truncated: bool,
    pub has_secret: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub run: String,
    pub name: String,
    pub template: TaskTemplate,
    pub source: Option<TemplateRef>,
    pub schedule: Schedule,
    pub started_at: u64,
    pub ended_at: Option<u64>,
    pub paused: bool,
    pub stop_reason: String,
    #[serde(default)]
    pub history_error: bool,
    #[serde(default)]
    pub keep_output: bool,
    pub rows: Vec<Row>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Output {
    pub stdout: String,
    pub stderr: String,
}

pub(crate) struct Finished {
    pub(crate) phase: Phase,
    pub(crate) reason: String,
    pub(crate) exit_code: Option<u32>,
    pub(crate) output: Output,
    pub(crate) truncated: bool,
}
impl Finished {
    fn error(phase: Phase, reason: impl Into<String>) -> Self {
        Self {
            phase,
            reason: reason.into(),
            exit_code: None,
            output: Output::default(),
            truncated: false,
        }
    }
}

struct RunData {
    snapshot: Snapshot,
    outputs: Vec<Option<Output>>,
    identities: Vec<Identity>,
    revision: u64,
}
struct Run {
    data: Mutex<RunData>,
    cancel: CancellationToken,
    wake: Notify,
    done: Notify,
    finalized: AtomicBool,
    persisted: AtomicU64,
}
impl Run {
    fn new(plan: &Plan) -> Arc<Self> {
        let rows = plan
            .review
            .targets
            .iter()
            .zip(&plan.prepared)
            .map(|(preview, target)| Row {
                target: preview.target.clone(),
                phase: Phase::Pending,
                started_at: None,
                finished_at: None,
                elapsed_ms: 0,
                exit_code: None,
                reason: String::new(),
                truncated: false,
                has_secret: !target.secrets.is_empty(),
            })
            .collect::<Vec<_>>();
        Arc::new(Self {
            data: Mutex::new(RunData {
                outputs: vec![None; rows.len()],
                identities: plan.prepared.iter().map(|p| p.identity.clone()).collect(),
                revision: 1,
                snapshot: Snapshot {
                    run: plan.review.token.clone(),
                    name: plan.review.name.clone(),
                    template: plan.template.clone(),
                    source: plan.source.clone(),
                    schedule: plan.review.schedule,
                    started_at: now(),
                    ended_at: None,
                    paused: false,
                    stop_reason: String::new(),
                    history_error: false,
                    keep_output: plan.keep_output,
                    rows,
                },
            }),
            cancel: CancellationToken::new(),
            wake: Notify::new(),
            done: Notify::new(),
            finalized: AtomicBool::new(false),
            persisted: AtomicU64::new(0),
        })
    }
    async fn persist(&self, store: &Storage) -> Result {
        let (record, revision) = {
            let data = self.data.lock().map_err(|_| "busy")?;
            if self.persisted.load(Ordering::Relaxed) == data.revision {
                return Ok(());
            }
            (
                crate::batch_history::Record {
                    snapshot: data.snapshot.clone(),
                    stamps: data.identities.iter().map(Identity::stamp).collect(),
                    outputs: data
                        .outputs
                        .iter()
                        .zip(&data.snapshot.rows)
                        .map(|(out, row)| {
                            out.as_ref().and_then(|o| {
                                crate::batch_history::retained(
                                    o,
                                    row.has_secret,
                                    data.snapshot.keep_output,
                                )
                            })
                        })
                        .collect(),
                    owner: std::process::id(),
                    updated: now(),
                    keep_output: data.snapshot.keep_output,
                },
                data.revision,
            )
        };
        crate::batch_history::write(store, record).await?;
        self.persisted.store(revision, Ordering::Relaxed);
        Ok(())
    }
    fn history_failed(&self) {
        if let Ok(mut data) = self.data.lock() {
            if !data.snapshot.history_error {
                data.revision += 1;
            }
            data.snapshot.history_error = true;
            if data.snapshot.ended_at.is_none() {
                Self::pending(&mut data.snapshot, "storage", Phase::Skipped);
            }
        }
    }
    fn snapshot(&self) -> Result<Snapshot> {
        Ok(self.data.lock().map_err(|_| "busy")?.snapshot.clone())
    }
    fn pending(snapshot: &mut Snapshot, reason: &str, phase: Phase) {
        snapshot.paused = false;
        snapshot.stop_reason = reason.into();
        let at = now();
        for row in &mut snapshot.rows {
            if row.phase == Phase::Pending {
                row.phase = phase;
                row.finished_at = Some(at);
                row.reason = reason.into();
            }
        }
    }
    fn cancel(&self, reason: &str) {
        if let Ok(mut data) = self.data.lock() {
            if data.snapshot.ended_at.is_none() {
                Self::pending(&mut data.snapshot, reason, Phase::Cancelled);
                data.revision += 1;
                self.cancel.cancel();
                self.wake.notify_one();
            }
        }
    }
    fn control(&self, action: &str) -> Result {
        let mut data = self.data.lock().map_err(|_| "busy")?;
        let snap = &mut data.snapshot;
        if snap.ended_at.is_some() {
            return Err("stale".into());
        }
        match action {
            "pause" if snap.stop_reason.is_empty() => snap.paused = true,
            "resume" if snap.stop_reason.is_empty() => snap.paused = false,
            "cancelPending" => Self::pending(snap, "cancelledPending", Phase::Cancelled),
            "cancelAll" => {
                Self::pending(snap, "cancelled", Phase::Cancelled);
                self.cancel.cancel();
            }
            _ => return Err("invalid".into()),
        }
        self.wake.notify_one();
        data.revision += 1;
        Ok(())
    }
    fn start_row(&self, index: usize) -> bool {
        let Ok(mut data) = self.data.lock() else {
            return false;
        };
        if data.snapshot.paused
            || !data.snapshot.stop_reason.is_empty()
            || self.cancel.is_cancelled()
        {
            return false;
        }
        let row = &mut data.snapshot.rows[index];
        if row.phase != Phase::Pending {
            return false;
        }
        row.phase = Phase::Running;
        row.started_at = Some(now());
        data.revision += 1;
        true
    }
    fn finish_row(&self, index: usize, result: Finished, elapsed: u64) {
        if let Ok(mut data) = self.data.lock() {
            let row = &mut data.snapshot.rows[index];
            row.phase = result.phase;
            row.reason = result.reason;
            row.exit_code = result.exit_code;
            row.truncated = result.truncated;
            row.elapsed_ms = elapsed;
            row.finished_at = Some(now());
            data.outputs[index] = Some(result.output);
            data.revision += 1;
            if result.phase.failure()
                && data.snapshot.schedule.stop_on_failure
                && data.snapshot.stop_reason.is_empty()
            {
                Self::pending(&mut data.snapshot, "failureStop", Phase::Skipped);
            }
        }
    }
    fn end(&self) {
        if let Ok(mut data) = self.data.lock() {
            if data.snapshot.rows.iter().any(|row| !row.phase.finished()) {
                Self::pending(&mut data.snapshot, "worker", Phase::Skipped);
                let at = now();
                for row in &mut data.snapshot.rows {
                    if row.phase == Phase::Running {
                        row.phase = Phase::Unknown;
                        row.reason = "worker".into();
                        row.finished_at = Some(at);
                    }
                }
            }
            data.snapshot.ended_at = Some(now());
            data.snapshot.paused = false;
            data.revision += 1;
        }
    }
    fn finalized(&self) {
        self.finalized.store(true, Ordering::Release);
        self.done.notify_one();
    }
}

#[derive(Default)]
struct Inner {
    generation: u64,
    preview: Option<Plan>,
    run: Option<Arc<Run>>,
}
#[derive(Clone, Default)]
pub struct BatchState(Arc<Mutex<Inner>>);
impl BatchState {
    fn active(inner: &Inner) -> bool {
        inner
            .run
            .as_ref()
            .is_some_and(|run| !run.finalized.load(Ordering::Acquire))
    }
    fn current(&self) -> Result<Option<Arc<Run>>> {
        Ok(self.0.lock().map_err(|_| "busy")?.run.clone())
    }
    pub fn cancel_all(&self, reason: &str) {
        if let Ok(mut inner) = self.0.lock() {
            inner.generation += 1;
            inner.preview = None;
            if let Some(run) = &inner.run {
                run.cancel(reason);
            }
        }
    }
    pub async fn stop(&self) {
        self.cancel_all("windowClosed");
        if let Ok(Some(run)) = self.current() {
            let _ = timeout(Duration::from_secs(3), async {
                loop {
                    let done = run.done.notified();
                    if run.finalized.load(Ordering::Acquire) {
                        break;
                    }
                    done.await;
                }
            })
            .await;
        }
    }
    async fn check_retry(&self, store: &Storage, retry: &Retry, plan: &Plan) -> Result {
        let (snapshot, stamps) = if let Some(run) = self
            .current()?
            .filter(|run| run.snapshot().is_ok_and(|s| s.run == retry.run))
        {
            let data = run.data.lock().map_err(|_| "busy")?;
            (
                data.snapshot.clone(),
                data.identities
                    .iter()
                    .map(Identity::stamp)
                    .collect::<Vec<_>>(),
            )
        } else {
            let record = crate::batch_history::read(store, &retry.run).await?;
            (record.snapshot, record.stamps)
        };
        if snapshot.ended_at.is_none()
            || snapshot.template != plan.template
            || (plan.source.is_some() && snapshot.source != plan.source)
        {
            return Err("stale".into());
        }
        for p in &plan.prepared {
            let index = snapshot
                .rows
                .iter()
                .position(|row| row.target.profile_id == p.binding.profile_id)
                .ok_or("stale")?;
            if !snapshot.rows[index].phase.retryable(retry.checked_unknown)
                || stamps.get(index) != Some(&p.identity.stamp())
            {
                return Err("retry".into());
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn batch_preview(
    state: State<'_, BatchState>,
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    security: State<'_, Security>,
    request: Request,
) -> Result<Review> {
    let generation = {
        let mut inner = state.0.lock().map_err(|_| "busy")?;
        if BatchState::active(&inner) {
            return Err("busy".into());
        }
        inner.generation += 1;
        inner.preview = None;
        inner.generation
    };
    let retry = request.retry.as_ref().map(|r| Retry {
        run: r.run.clone(),
        checked_unknown: r.checked_unknown,
    });
    let plan = batch_plan::prepare(&db, &s, request).await?;
    if let Some(retry) = retry.as_ref() {
        state.check_retry(&db, retry, &plan).await?;
    }
    let review = plan.review.clone();
    let mut inner = state.0.lock().map_err(|_| "busy")?;
    if security.locked() || inner.generation != generation || BatchState::active(&inner) {
        return Err("stale".into());
    }
    inner.preview = Some(plan);
    Ok(review)
}

#[tauri::command]
pub fn batch_discard_preview(state: State<'_, BatchState>, token: String) -> Result {
    let mut inner = state.0.lock().map_err(|_| "busy")?;
    if inner
        .preview
        .as_ref()
        .is_some_and(|p| p.review.token == token)
    {
        inner.preview = None;
        inner.generation += 1;
    }
    Ok(())
}

#[tauri::command]
pub async fn batch_start(
    state: State<'_, BatchState>,
    db: State<'_, Storage>,
    security: State<'_, Security>,
    token: String,
) -> Result<String> {
    let (plan, generation) = {
        let mut inner = state.0.lock().map_err(|_| "busy")?;
        if BatchState::active(&inner) {
            return Err("busy".into());
        }
        if !inner
            .preview
            .as_ref()
            .is_some_and(|p| p.review.token == token && p.expires > Instant::now())
        {
            return Err("stale".into());
        }
        (inner.preview.take().ok_or("stale")?, inner.generation)
    };
    batch_plan::verify_template(&db, &plan.template, plan.source.as_ref()).await?;
    for p in &plan.prepared {
        if batch_plan::identity(&db, &p.files, &p.binding.profile_id).await? != p.identity {
            return Err("stale".into());
        }
    }
    let run = Run::new(&plan);
    {
        let mut inner = state.0.lock().map_err(|_| "busy")?;
        if security.locked() || inner.generation != generation || BatchState::active(&inner) {
            return Err("stale".into());
        }
        inner.run = Some(run.clone());
    }
    if run.persist(&db).await.is_err() {
        run.history_failed();
        run.end();
        run.finalized();
        return Err("storage".into());
    }
    let store = db.inner().clone();
    tokio::spawn(dispatch(store, run, plan));
    Ok(token)
}

#[tauri::command]
pub fn batch_status(state: State<'_, BatchState>) -> Result<Option<Snapshot>> {
    state.current()?.map(|run| run.snapshot()).transpose()
}
#[tauri::command]
pub fn batch_output(
    state: State<'_, BatchState>,
    run: String,
    profile_id: String,
) -> Result<Option<Output>> {
    let active = state.current()?.ok_or("stale")?;
    let data = active.data.lock().map_err(|_| "busy")?;
    if data.snapshot.run != run {
        return Err("stale".into());
    }
    let index = data
        .snapshot
        .rows
        .iter()
        .position(|row| row.target.profile_id == profile_id)
        .ok_or("stale")?;
    Ok(data.outputs[index].clone())
}
#[tauri::command]
pub fn batch_control(state: State<'_, BatchState>, run: String, action: String) -> Result {
    let active = state.current()?.ok_or("stale")?;
    if active.snapshot()?.run != run {
        return Err("stale".into());
    }
    active.control(&action)
}

pub(crate) fn redact(mut value: String, secrets: &[zeroize::Zeroizing<String>]) -> String {
    // Longer matches first prevents a short secret from making the remainder visible.
    let mut secrets = secrets.iter().filter(|v| !v.is_empty()).collect::<Vec<_>>();
    secrets.sort_by_key(|v| std::cmp::Reverse(v.len()));
    for secret in secrets {
        value = value.replace(secret.as_str(), "[hidden]");
    }
    value
}

async fn execute(
    store: &Storage,
    prepared: Prepared,
    run: CancellationToken,
    seconds: u64,
) -> Finished {
    let files = &prepared.files;
    if run.is_cancelled() {
        return Finished::error(Phase::NotStarted, "cancelled");
    }
    match batch_plan::identity(store, files, &prepared.binding.profile_id).await {
        Ok(identity) if identity == prepared.identity => {}
        Ok(_) => return Finished::error(Phase::NotStarted, "stale"),
        Err(e) => return Finished::error(Phase::NotStarted, e),
    }
    let token = run.child_token();
    let attempt = uuid::Uuid::new_v4().to_string();
    {
        let mut slot = files.job.lock().await;
        if slot.is_some() {
            return Finished::error(Phase::NotStarted, "busy");
        }
        if run.is_cancelled() || files.stop.is_cancelled() {
            return Finished::error(Phase::NotStarted, "cancelled");
        }
        *slot = Some((attempt.clone(), token.clone()));
    }
    let mut result = execute_channel(store, &prepared, &token, seconds).await;
    result.output.stdout = redact(result.output.stdout, &prepared.secrets);
    result.output.stderr = redact(result.output.stderr, &prepared.secrets);
    let mut slot = files.job.lock().await;
    if slot.as_ref().is_some_and(|(id, _)| id == &attempt) {
        slot.take();
    }
    result
}

pub(crate) async fn execute_channel(
    store: &Storage,
    prepared: &Prepared,
    token: &CancellationToken,
    seconds: u64,
) -> Finished {
    let files = &prepared.files;
    let handle = match files.transport() {
        Ok(h) => h,
        Err(e) => return Finished::error(Phase::NotStarted, e),
    };
    let channel = tokio::select! {biased;_=token.cancelled()=>return Finished::error(Phase::NotStarted,"cancelled"),_=files.stop.cancelled()=>return Finished::error(Phase::NotStarted,"closed"),v=timeout(Duration::from_secs(12),handle.channel_open_session())=>v};
    let mut channel = match channel {
        Ok(Ok(ch)) => ch,
        Ok(Err(_)) => return Finished::error(Phase::NotStarted, "exec"),
        Err(_) => return Finished::error(Phase::NotStarted, "timeout"),
    };
    // Opening a channel cannot execute a command. Check identity once more before
    // issuing the request and classify every ambiguous post-send failure as unknown.
    match batch_plan::identity(store, files, &prepared.binding.profile_id).await {
        Ok(now) if now == prepared.identity => {}
        _ => {
            let _ = timeout(Duration::from_secs(1), channel.close()).await;
            return Finished::error(Phase::NotStarted, "stale");
        }
    }
    if files.stop.is_cancelled() || token.is_cancelled() {
        let _ = timeout(Duration::from_secs(1), channel.close()).await;
        return Finished::error(Phase::NotStarted, "cancelled");
    }
    crate::audit::record(
        store,
        crate::audit::Event::JobChange,
        Some(&prepared.binding.profile_id),
    )
    .await;
    let mut issued = false;
    let mut refused = false;
    let mut status = None;
    let mut out = Vec::new();
    let mut err = Vec::new();
    let mut truncated = false;
    let transfer = async {
        if token.is_cancelled() || files.stop.is_cancelled() {
            return Err("cancelled");
        }
        issued = true;
        channel
            .exec(true, b"sh -se".to_vec())
            .await
            .map_err(|_| "exec")?;
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => break,
                Some(ChannelMsg::Failure) => {
                    refused = true;
                    return Err("execRefused");
                }
                Some(ChannelMsg::Close) | None => return Err("closed"),
                Some(_) => {}
            }
        }
        channel
            .data_bytes(prepared.script.as_bytes().to_vec())
            .await
            .map_err(|_| "exec")?;
        channel.eof().await.map_err(|_| "exec")?;
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => crate::jobs::push(&mut out, &data, &mut truncated),
                ChannelMsg::ExtendedData { data, .. } => {
                    crate::jobs::push(&mut err, &data, &mut truncated)
                }
                ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                ChannelMsg::Close => break,
                ChannelMsg::Failure => return Err("exec"),
                _ => {}
            }
        }
        Ok(())
    };
    let result = tokio::select! {biased;_=token.cancelled()=>Err("cancelled"),_=files.stop.cancelled()=>Err("closed"),v=timeout(Duration::from_secs(seconds),transfer)=>v.map_err(|_|"timeout").and_then(|v|v)};
    let _ = timeout(Duration::from_secs(1), channel.close()).await;
    let (phase, reason) = match (status, result) {
        (Some(0), _) => (Phase::Succeeded, ""),
        (Some(_), _) => (Phase::Failed, "exit"),
        (None, Err(e)) if !issued || refused => (Phase::NotStarted, e),
        (None, Err(e)) => (Phase::Unknown, e),
        (None, Ok(())) => (Phase::Unknown, "noExitStatus"),
    };
    Finished {
        phase,
        reason: reason.into(),
        exit_code: status,
        output: Output {
            stdout: String::from_utf8_lossy(&out).into_owned(),
            stderr: String::from_utf8_lossy(&err).into_owned(),
        },
        truncated,
    }
}

async fn dispatch(store: Storage, run: Arc<Run>, plan: Plan) {
    let schedule = plan.review.schedule;
    let mut prepared: Vec<_> = plan.prepared.into_iter().map(Some).collect();
    let count = prepared.len();
    let mut cursor = 0;
    let mut wave_end = schedule.batch_size.min(count);
    let mut tasks = JoinSet::new();
    let mut indexes = HashMap::new();
    loop {
        if run.persist(&store).await.is_err() {
            run.history_failed();
        }
        let snap = match run.snapshot() {
            Ok(s) => s,
            Err(_) => break,
        };
        if tasks.is_empty() && snap.rows.iter().all(|r| r.phase.finished()) {
            break;
        }
        if tasks.is_empty() && cursor >= wave_end {
            wave_end = (wave_end + schedule.batch_size).min(count);
        }
        while cursor < wave_end && tasks.len() < schedule.concurrency {
            let snap = match run.snapshot() {
                Ok(s) => s,
                Err(_) => break,
            };
            if snap.rows[cursor].phase != Phase::Pending {
                prepared[cursor].take();
                cursor += 1;
                continue;
            }
            if !run.start_row(cursor) {
                break;
            }
            let index = cursor;
            cursor += 1;
            let Some(task) = prepared[index].take() else {
                run.finish_row(index, Finished::error(Phase::NotStarted, "worker"), 0);
                continue;
            };
            if run.persist(&store).await.is_err() {
                run.finish_row(index, Finished::error(Phase::NotStarted, "storage"), 0);
                run.history_failed();
                continue;
            }
            let context = store.clone();
            let cancel = run.cancel.clone();
            let start = Instant::now();
            let handle = tasks.spawn(async move {
                let result = execute(&context, task, cancel, schedule.timeout_seconds).await;
                (index, result, start.elapsed().as_millis() as u64)
            });
            indexes.insert(handle.id(), index);
        }
        let snap = match run.snapshot() {
            Ok(s) => s,
            Err(_) => break,
        };
        if tasks.is_empty() && snap.rows.iter().all(|r| r.phase.finished()) {
            break;
        }
        if tasks.is_empty() && cursor >= wave_end && wave_end < count {
            continue;
        }
        tokio::select! {
            _=run.wake.notified()=>{},
            result=tasks.join_next_with_id(),if !tasks.is_empty()=>{
                match result{
                    Some(Ok((id,(index,result,elapsed))))=>{indexes.remove(&id);run.finish_row(index,result,elapsed);},
                    Some(Err(e))=>{if let Some(index)=indexes.remove(&e.id()){run.finish_row(index,Finished::error(Phase::Unknown,"worker"),0);}},None=>{},
                }
            }
        }
    }
    run.end();
    if run.persist(&store).await.is_err() {
        run.history_failed();
    }
    run.finalized();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn result_and_retry_semantics() {
        assert!(!Phase::Succeeded.retryable(true));
        assert!(!Phase::Unknown.retryable(false));
        assert!(Phase::Unknown.retryable(true));
        assert!(Phase::Failed.retryable(false));
        assert!(Schedule {
            concurrency: 2,
            batch_size: 3,
            timeout_seconds: 20,
            stop_on_failure: true
        }
        .valid());
        assert!(!Schedule {
            concurrency: 3,
            batch_size: 2,
            timeout_seconds: 20,
            stop_on_failure: true
        }
        .valid());
        let secrets = vec![zeroize::Zeroizing::new("fixture-secret".to_owned())];
        assert_eq!(
            redact("a fixture-secret b".into(), &secrets),
            "a [hidden] b"
        );
    }
}
