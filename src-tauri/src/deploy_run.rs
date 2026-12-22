//! Native deployment dispatcher. A reviewed capability can be consumed once.
//! Each target step is committed to the encrypted journal before dispatch.
use crate::{
    batch_run::Phase,
    deploy_history::{self as history, Gate, Snapshot},
    deploy_plan::{self, Kind, Plan, Request, Review},
    deploy_remote::{self, StepResult},
    lock::Security,
    session::{Result, Sessions},
    storage::Storage,
};
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::State;
use tokio::{sync::Notify, task::JoinSet, time::timeout};
use tokio_util::sync::CancellationToken;

struct Run {
    data: Mutex<Snapshot>,
    cancel: CancellationToken,
    wake: Notify,
    done: Notify,
    finalized: AtomicBool,
}
impl Run {
    fn new(plan: &Plan) -> Arc<Self> {
        Arc::new(Self {
            data: Mutex::new(Snapshot::new(plan, plan.review.parent.clone())),
            cancel: CancellationToken::new(),
            wake: Notify::new(),
            done: Notify::new(),
            finalized: AtomicBool::new(false),
        })
    }
    fn snapshot(&self) -> Snapshot {
        self.data.lock().expect("deployment state").clone()
    }
    fn stop_reason(&self, reason: &str, cancel: bool) {
        {
            let mut data = self.data.lock().expect("deployment state");
            if data.header.ended_at.is_some() {
                return;
            }
            if data.header.stop_reason.is_empty() || cancel {
                data.header.stop_reason = reason.into();
            }
            data.header.paused = false;
            data.header.gate = None;
            data.refresh();
        }
        if cancel {
            self.cancel.cancel();
        }
        self.wake.notify_one();
    }
    fn complete(&self) {
        self.finalized.store(true, Ordering::Release);
        self.done.notify_one();
    }
    fn control(&self, action: &str, gate: Option<&str>) -> Result {
        let mut data = self.data.lock().map_err(|_| "busy")?;
        if data.header.ended_at.is_some() {
            return Err("stale".into());
        }
        if action == "cancelAll" {
            drop(data);
            self.stop_reason("cancelled", true);
            return Ok(());
        }
        if !data.header.stop_reason.is_empty() || self.cancel.is_cancelled() {
            return Err("stale".into());
        }
        match action {
            "pause" => data.header.paused = true,
            "resume" => data.header.paused = false,
            "cancelPending" => {
                drop(data);
                self.stop_reason("cancelledPending", false);
                return Ok(());
            }
            "approve" => {
                if data.header.gate.as_ref().map(|g| g.id.as_str()) != gate || gate.is_none() {
                    return Err("stale".into());
                }
                data.header.gate = None;
            }
            _ => return Err("invalid".into()),
        }
        data.refresh();
        drop(data);
        self.wake.notify_one();
        Ok(())
    }
}
#[derive(Default)]
struct Inner {
    preview: Option<Plan>,
    generation: u64,
    run: Option<Arc<Run>>,
}
#[derive(Clone, Default)]
pub struct DeployState(Arc<Mutex<Inner>>);
impl DeployState {
    fn active(inner: &Inner) -> bool {
        inner
            .run
            .as_ref()
            .is_some_and(|r| !r.finalized.load(Ordering::Acquire))
    }
    fn current(&self) -> Result<Option<Arc<Run>>> {
        Ok(self.0.lock().map_err(|_| "busy")?.run.clone())
    }
    fn begin_preview(&self) -> Result<u64> {
        let mut inner = self.0.lock().map_err(|_| "busy")?;
        if Self::active(&inner) {
            return Err("busy".into());
        }
        inner.preview = None;
        inner.generation += 1;
        Ok(inner.generation)
    }
    fn reviewed(&self, security: &Security, plan: Plan, generation: u64) -> Result<Review> {
        let mut inner = self.0.lock().map_err(|_| "busy")?;
        if security.locked() || inner.generation != generation || Self::active(&inner) {
            return Err("stale".into());
        }
        let review = plan.review.clone();
        inner.preview = Some(plan);
        Ok(review)
    }
    pub fn cancel_all(&self, reason: &str) {
        if let Ok(mut inner) = self.0.lock() {
            inner.preview = None;
            inner.generation += 1;
            if let Some(run) = &inner.run {
                run.stop_reason(reason, true);
            }
        }
    }
    pub async fn stop(&self) {
        self.cancel_all("windowClosed");
        if let Ok(Some(run)) = self.current() {
            let _ = timeout(Duration::from_secs(5), async {
                while !run.finalized.load(Ordering::Acquire) {
                    run.done.notified().await;
                }
            })
            .await;
        }
    }
}
#[tauri::command]
pub async fn deploy_preview(
    state: State<'_, DeployState>,
    db: State<'_, Storage>,
    sessions: State<'_, Sessions>,
    security: State<'_, Security>,
    request: Request,
) -> Result<Review> {
    if security.locked() {
        return Err("locked".into());
    }
    let generation = state.begin_preview()?;
    let plan = deploy_plan::prepare(&db, &sessions, request).await?;
    state.reviewed(&security, plan, generation)
}
#[tauri::command]
pub async fn deploy_rollback_preview(
    state: State<'_, DeployState>,
    db: State<'_, Storage>,
    sessions: State<'_, Sessions>,
    security: State<'_, Security>,
    request: crate::deploy_rollback::Request,
) -> Result<Review> {
    if security.locked() {
        return Err("locked".into());
    }
    let generation = state.begin_preview()?;
    let plan = crate::deploy_rollback::prepare(&db, &sessions, request).await?;
    state.reviewed(&security, plan, generation)
}
#[tauri::command]
pub fn deploy_discard_preview(state: State<'_, DeployState>, token: String) -> Result {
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

async fn reserve(plan: &Plan, run: &Run) -> Result {
    // Hold each connection's existing job slot for the complete workflow so
    // another batch/remote service operation cannot run between its steps.
    for target in &plan.prepared {
        let mut slot = target.files.job.lock().await;
        if slot.is_some() || run.cancel.is_cancelled() || target.files.stop.is_cancelled() {
            return Err("busy".into());
        }
        *slot = Some((plan.review.token.clone(), run.cancel.clone()));
    }
    Ok(())
}
async fn release(plan: &Plan) {
    for target in &plan.prepared {
        let mut slot = target.files.job.lock().await;
        if slot
            .as_ref()
            .is_some_and(|(owner, _)| owner == &plan.review.token)
        {
            slot.take();
        }
    }
}

#[tauri::command]
pub async fn deploy_start(
    state: State<'_, DeployState>,
    db: State<'_, Storage>,
    security: State<'_, Security>,
    token: String,
) -> Result<String> {
    let (plan, generation) = {
        let mut inner = state.0.lock().map_err(|_| "busy")?;
        if DeployState::active(&inner) {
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
    deploy_plan::recheck(&db, &plan).await?;
    let run = Run::new(&plan);
    {
        let mut inner = state.0.lock().map_err(|_| "busy")?;
        if security.locked() || inner.generation != generation || DeployState::active(&inner) {
            return Err("stale".into());
        }
        inner.run = Some(run.clone());
    }
    let reserved = reserve(&plan, &run).await;
    let started = if reserved.is_ok() {
        history::begin(&db, &run.snapshot()).await
    } else {
        reserved
    };
    if let Err(error) = started {
        release(&plan).await;
        run.stop_reason(&error, true);
        finish_rows(&run);
        run.complete();
        return Err(error);
    }
    let store = db.inner().clone();
    tokio::spawn(dispatch(store, run, Arc::new(plan)));
    Ok(token)
}
#[tauri::command]
pub fn deploy_status(
    state: State<'_, DeployState>,
    security: State<'_, Security>,
    known: Option<StatusCursor>,
) -> Result<Option<Snapshot>> {
    if security.locked() {
        return Err("locked".into());
    }
    let Some(run) = state.current()? else {
        return Ok(None);
    };
    let data = run.data.lock().map_err(|_| "busy")?;
    if known.as_ref().is_some_and(|cursor| {
        cursor.run == data.header.run && cursor.sequence == data.header.sequence
    }) {
        return Ok(None);
    }
    Ok(Some(data.clone()))
}
#[derive(serde::Deserialize)]
pub struct StatusCursor {
    run: String,
    sequence: u64,
}
#[tauri::command]
pub fn deploy_control(
    state: State<'_, DeployState>,
    security: State<'_, Security>,
    run: String,
    action: String,
    gate: Option<String>,
) -> Result {
    if security.locked() {
        return Err("locked".into());
    }
    let active = state.current()?.ok_or("stale")?;
    if active.data.lock().map_err(|_| "busy")?.header.run != run {
        return Err("stale".into());
    }
    active.control(&action, gate.as_deref())
}

async fn persist_header(store: &Storage, run: &Run) {
    let header = run.data.lock().expect("deployment state").header.clone();
    if history::header(store, &header).await.is_err() {
        run.stop_reason("storage", true);
    }
}
async fn persist_row(store: &Storage, run: &Run, index: usize) -> bool {
    let (id, row) = {
        let data = run.data.lock().expect("deployment state");
        (data.header.run.clone(), data.rows[index].clone())
    };
    if history::row(store, &id, index, &row).await.is_err() {
        run.stop_reason("storage", true);
        false
    } else {
        true
    }
}

fn pending(run: &Run, first: usize, end: usize, stage: usize) -> VecDeque<usize> {
    let data = run.data.lock().expect("deployment state");
    (first..end)
        .filter(|&i| {
            let row = &data.rows[i];
            matches!(row.phase, Phase::Pending | Phase::Running)
                && row.steps[stage].phase == Phase::Pending
        })
        .collect()
}

async fn approval(
    store: &Storage,
    run: &Run,
    plan: &Plan,
    targets: VecDeque<usize>,
    stage: usize,
    wave: usize,
) {
    let definition = &plan.review.stages[stage];
    let required = definition.every_batch
        || wave == 1
        || targets
            .iter()
            .any(|&i| plan.review.targets[i].target.environment == "生产");
    if required {
        {
            let mut data = run.data.lock().expect("deployment state");
            if !data.header.stop_reason.is_empty() || run.cancel.is_cancelled() {
                return;
            }
            data.header.gate = Some(Gate {
                id: uuid::Uuid::new_v4().to_string(),
                wave,
                stage,
                targets: targets
                    .iter()
                    .map(|&i| data.rows[i].target.profile_id.clone())
                    .collect(),
            });
            data.refresh();
        }
        persist_header(store, run).await;
    }
    loop {
        let waiting = run.wake.notified();
        {
            let data = run.data.lock().expect("deployment state");
            if !data.header.stop_reason.is_empty() || run.cancel.is_cancelled() {
                return;
            }
            if data.header.gate.is_none() && !data.header.paused {
                break;
            }
        }
        tokio::select! { _=waiting=>{}, _=run.cancel.cancelled()=>return }
    }
    for i in targets {
        {
            let mut data = run.data.lock().expect("deployment state");
            if !data.header.stop_reason.is_empty() || run.cancel.is_cancelled() {
                return;
            }
            let row = &mut data.rows[i];
            row.begin(stage);
            let mut result = StepResult::new(Phase::Succeeded, "", row.facts.clone());
            result.detail = if required { "approved" } else { "automatic" }.into();
            row.finish(stage, result);
            data.refresh();
        }
        if !persist_row(store, run, i).await {
            return;
        }
    }
    persist_header(store, run).await;
}

// Stage barriers keep upload, verification, backup and publish ordered across
// each wave. Different targets run concurrently within the configured bound.
async fn execute_stage(
    store: &Storage,
    run: &Arc<Run>,
    plan: &Arc<Plan>,
    mut queue: VecDeque<usize>,
    stage: usize,
) {
    let mut tasks = JoinSet::new();
    let mut workers = HashMap::new();
    loop {
        while tasks.len() < plan.template.schedule.concurrency {
            let next = {
                let mut data = run.data.lock().expect("deployment state");
                if !data.header.stop_reason.is_empty()
                    || data.header.paused
                    || run.cancel.is_cancelled()
                {
                    None
                } else {
                    queue.pop_front().map(|index| {
                        data.rows[index].begin(stage);
                        let facts = data.rows[index].facts.clone();
                        data.refresh();
                        (index, facts)
                    })
                }
            };
            let Some((index, facts)) = next else { break };
            if !persist_row(store, run, index).await {
                let mut data = run.data.lock().expect("deployment state");
                data.rows[index]
                    .finish(stage, StepResult::new(Phase::NotStarted, "storage", facts));
                data.refresh();
                break;
            }
            let (plan, store, token) = (plan.clone(), store.clone(), run.cancel.clone());
            let task = tasks.spawn(async move {
                deploy_remote::execute(
                    &store,
                    &plan.prepared[index],
                    &plan.template,
                    plan.artifact.as_ref(),
                    &plan.review.stages[stage],
                    stage,
                    facts,
                    &token,
                    plan.keep_output,
                )
                .await
            });
            workers.insert(task.id(), index);
        }
        let waiting = run.wake.notified();
        let (stopped, paused) = {
            let data = run.data.lock().expect("deployment state");
            (
                !data.header.stop_reason.is_empty() || run.cancel.is_cancelled(),
                data.header.paused,
            )
        };
        if tasks.is_empty() {
            if queue.is_empty() || stopped {
                break;
            }
            if !paused {
                continue;
            }
            tokio::select! { _=waiting=>{}, _=run.cancel.cancelled()=>{} }
            continue;
        }
        // Completion is preferred so a continuously generated wake cannot
        // starve a finished worker or leave its checkpoint uncommitted.
        let finished = tokio::select! { biased; result=tasks.join_next_with_id()=>result, _=waiting=>continue };
        let Some(finished) = finished else {
            break;
        };
        let (index, result) = match finished {
            Ok((id, result)) => (workers.remove(&id).expect("deployment worker"), result),
            Err(error) => {
                let index = workers.remove(&error.id()).expect("deployment worker");
                let facts = run.data.lock().expect("deployment state").rows[index]
                    .facts
                    .clone();
                (index, StepResult::new(Phase::Unknown, "worker", facts))
            }
        };
        let failure = result.phase != Phase::Succeeded;
        {
            let mut data = run.data.lock().expect("deployment state");
            data.rows[index].finish(stage, result);
            data.refresh();
        }
        persist_row(store, run, index).await;
        if failure && plan.template.schedule.stop_on_failure {
            run.stop_reason("failureStop", false);
        }
        persist_header(store, run).await;
    }
}

fn finish_rows(run: &Run) {
    let mut data = run.data.lock().expect("deployment state");
    if run.cancel.is_cancelled() && data.header.stop_reason.is_empty() {
        data.header.stop_reason = "cancelled".into();
    }
    let reason = data.header.stop_reason.clone();
    for row in &mut data.rows {
        if matches!(row.phase, Phase::Running | Phase::Pending) {
            if let Some(step) = row
                .steps
                .iter_mut()
                .find(|step| step.phase == Phase::Running)
            {
                step.phase = Phase::Unknown;
                step.reason = reason.clone();
                step.finished_at = Some(crate::deploy_catalog::now());
                row.stop(&reason, Phase::Unknown);
            } else {
                row.stop(
                    &reason,
                    if reason.starts_with("cancel")
                        || matches!(reason.as_str(), "locked" | "windowClosed" | "reload")
                    {
                        Phase::Cancelled
                    } else {
                        Phase::Skipped
                    },
                );
            }
        }
    }
    data.header.ended_at = Some(crate::deploy_catalog::now());
    data.header.paused = false;
    data.header.gate = None;
    data.refresh();
}
async fn dispatch(store: Storage, run: Arc<Run>, plan: Arc<Plan>) {
    let size = plan.template.schedule.batch_size;
    let total = plan.prepared.len();
    'waves: for first in (0..total).step_by(size) {
        let wave = first / size + 1;
        let end = (first + size).min(total);
        {
            let mut data = run.data.lock().expect("deployment state");
            data.header.wave = wave;
            data.refresh();
        }
        persist_header(&store, &run).await;
        for stage in 0..plan.review.stages.len() {
            if !run
                .data
                .lock()
                .expect("deployment state")
                .header
                .stop_reason
                .is_empty()
                || run.cancel.is_cancelled()
            {
                break 'waves;
            }
            let targets = pending(&run, first, end, stage);
            if targets.is_empty() {
                break;
            }
            if plan.review.stages[stage].kind == Kind::Approval {
                approval(&store, &run, &plan, targets, stage, wave).await;
            } else {
                execute_stage(&store, &run, &plan, targets, stage).await;
            }
        }
    }
    finish_rows(&run);
    if history::finish(&store, &run.snapshot()).await.is_err() {
        let mut data = run.data.lock().expect("deployment state");
        data.header.stop_reason = "storage".into();
        data.refresh();
    }
    release(&plan).await;
    run.complete();
}
