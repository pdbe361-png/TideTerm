//! Durable encrypted deployment checkpoints. Each target row is journaled
//! before its remote step is issued, and independently committed afterwards.
use crate::{
    batch_plan::TargetInfo,
    batch_run::{Output, Phase},
    deploy_catalog::{self, Template},
    deploy_plan::{ArtifactInfo, Paths, Plan, Stage},
    deploy_remote::{Facts, StepResult},
    protection,
    session::Result,
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use tauri::State;

const MAX_RUNS: usize = 100;
const MAX_BYTES: i64 = 64 * 1024 * 1024;
const RETENTION: u64 = 30 * 86_400_000;

#[cfg(windows)]
fn process_birth(pid: u32) -> Option<u64> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME},
        System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let zero = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exit, mut kernel, mut user) = (zero, zero, zero, zero);
        let ok = GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user);
        CloseHandle(handle);
        (ok != 0)
            .then_some((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }
}
#[cfg(not(windows))]
fn process_birth(_pid: u32) -> Option<u64> {
    None
}

fn owner_running(pid: u32, birth: u64) -> bool {
    crate::batch_history::owner_running(pid)
        && (birth == 0 || process_birth(pid).is_none_or(|actual| actual == birth))
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gate {
    pub id: String,
    pub wave: usize,
    pub stage: usize,
    pub targets: Vec<String>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub succeeded: usize,
    pub failed: usize,
    pub unknown: usize,
    pub incomplete: usize,
    pub running: usize,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub run: String,
    pub parent: Option<String>,
    pub template: Template,
    pub release: String,
    pub artifact: Option<ArtifactInfo>,
    pub stages: Vec<Stage>,
    pub target_count: usize,
    #[serde(default)]
    pub targets: Vec<TargetInfo>,
    pub started_at: u64,
    pub updated_at: u64,
    pub ended_at: Option<u64>,
    pub owner: u32,
    #[serde(default)]
    pub owner_birth: u64,
    #[serde(default)]
    pub sequence: u64,
    pub wave: usize,
    pub total_waves: usize,
    pub paused: bool,
    pub gate: Option<Gate>,
    pub stop_reason: String,
    pub keep_output: bool,
    pub counts: Counts,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub phase: Phase,
    pub reason: String,
    pub detail: String,
    pub started_at: Option<u64>,
    pub finished_at: Option<u64>,
    pub exit_code: Option<u32>,
    pub output: Option<Output>,
    pub attempts: u8,
    #[serde(default)]
    pub truncated: bool,
}
impl Default for Step {
    fn default() -> Self {
        Self {
            phase: Phase::Pending,
            reason: String::new(),
            detail: String::new(),
            started_at: None,
            finished_at: None,
            exit_code: None,
            output: None,
            attempts: 0,
            truncated: false,
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub target: TargetInfo,
    pub stamp: String,
    pub paths: Paths,
    pub phase: Phase,
    #[serde(default)]
    pub wave: usize,
    pub reason: String,
    pub steps: Vec<Step>,
    pub facts: Facts,
    #[serde(default)]
    pub recovery: Option<crate::deploy_rollback::Evidence>,
}
impl Row {
    pub fn stop(&mut self, reason: &str, phase: Phase) {
        if matches!(self.phase, Phase::Pending | Phase::Running) {
            self.phase = phase;
            self.reason = reason.into();
        }
        let now = deploy_catalog::now();
        for step in &mut self.steps {
            if step.phase == Phase::Pending {
                step.phase = Phase::Skipped;
                step.reason = reason.into();
                step.finished_at = Some(now);
            }
        }
    }
    pub fn begin(&mut self, index: usize) {
        let step = &mut self.steps[index];
        step.phase = Phase::Running;
        step.started_at = Some(deploy_catalog::now());
        self.phase = Phase::Running;
    }
    pub fn finish(&mut self, index: usize, result: StepResult) {
        let phase = result.phase;
        let reason = result.reason.clone();
        let step = &mut self.steps[index];
        step.phase = phase;
        step.reason = result.reason;
        step.detail = result.detail;
        step.exit_code = result.exit_code;
        step.output = result.output;
        step.attempts = result.attempts;
        step.truncated = result.truncated;
        step.finished_at = Some(deploy_catalog::now());
        self.facts = result.facts;
        if phase != Phase::Succeeded {
            self.phase = phase;
            self.reason = reason.clone();
            self.stop(&reason, phase);
        } else if self.steps.iter().all(|s| s.phase == Phase::Succeeded) {
            self.phase = Phase::Succeeded;
        }
    }
    fn interrupted(&mut self, at: u64) {
        let running = self.steps.iter().any(|s| s.phase == Phase::Running);
        for step in &mut self.steps {
            match step.phase {
                Phase::Running => {
                    step.phase = Phase::Unknown;
                    step.reason = "interrupted".into();
                    step.finished_at = Some(at);
                }
                Phase::Pending => {
                    step.phase = Phase::Skipped;
                    step.reason = "interrupted".into();
                    step.finished_at = Some(at);
                }
                _ => {}
            }
        }
        if matches!(self.phase, Phase::Running | Phase::Pending) {
            self.phase = if running {
                Phase::Unknown
            } else if self.steps.iter().all(|s| s.started_at.is_none()) {
                Phase::NotStarted
            } else {
                Phase::Skipped
            };
            self.reason = "interrupted".into();
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub header: Header,
    pub rows: Vec<Row>,
}
impl Snapshot {
    pub fn new(plan: &Plan, parent: Option<String>) -> Self {
        let count = plan.prepared.len();
        let at = deploy_catalog::now();
        let rows = plan
            .prepared
            .iter()
            .zip(&plan.review.targets)
            .enumerate()
            .map(|(index, (prepared, target))| Row {
                target: target.target.clone(),
                stamp: prepared.identity.stamp(),
                paths: target.paths.clone(),
                phase: Phase::Pending,
                wave: index / plan.template.schedule.batch_size + 1,
                reason: String::new(),
                steps: vec![Step::default(); plan.review.stages.len()],
                facts: Facts::default(),
                recovery: prepared.recovery.clone(),
            })
            .collect();
        Self {
            header: Header {
                run: plan.review.token.clone(),
                parent,
                template: plan.template.clone(),
                release: plan.review.release.clone(),
                artifact: plan.review.artifact.clone(),
                stages: plan.review.stages.clone(),
                target_count: count,
                targets: plan
                    .review
                    .targets
                    .iter()
                    .map(|t| t.target.clone())
                    .collect(),
                started_at: at,
                updated_at: at,
                ended_at: None,
                owner: std::process::id(),
                owner_birth: process_birth(std::process::id()).unwrap_or(0),
                sequence: 1,
                wave: 0,
                total_waves: count.div_ceil(plan.template.schedule.batch_size),
                paused: false,
                gate: None,
                stop_reason: String::new(),
                keep_output: plan.keep_output,
                counts: Counts {
                    incomplete: count,
                    ..Default::default()
                },
            },
            rows,
        }
    }
    fn refresh_counts(&mut self) {
        let mut counts = Counts::default();
        for row in &self.rows {
            match row.phase {
                Phase::Succeeded => counts.succeeded += 1,
                Phase::Failed => counts.failed += 1,
                Phase::Unknown => counts.unknown += 1,
                Phase::Running => counts.running += 1,
                _ => counts.incomplete += 1,
            }
        }
        self.header.counts = counts;
    }
    pub fn refresh(&mut self) {
        self.refresh_counts();
        self.header.updated_at = deploy_catalog::now();
        self.header.sequence = self.header.sequence.saturating_add(1);
    }
    fn normalize(&mut self) {
        if self.header.ended_at.is_none()
            && !owner_running(self.header.owner, self.header.owner_birth)
        {
            let at = self.header.updated_at;
            for row in &mut self.rows {
                row.interrupted(at);
            }
            self.header.ended_at = Some(at);
            self.header.stop_reason = "interrupted".into();
            self.header.paused = false;
            self.header.gate = None;
        }
        self.refresh_counts();
    }
}

pub async fn init(db: &sqlx::SqlitePool) -> std::result::Result<(), sqlx::Error> {
    for sql in [
        "CREATE TABLE IF NOT EXISTS deploy_runs(run TEXT PRIMARY KEY,created INTEGER NOT NULL,updated INTEGER NOT NULL,ended INTEGER,owner INTEGER NOT NULL,owner_birth INTEGER NOT NULL DEFAULT 0,bytes INTEGER NOT NULL,body BLOB NOT NULL)",
        "CREATE TABLE IF NOT EXISTS deploy_rows(run TEXT NOT NULL,ordinal INTEGER NOT NULL,bytes INTEGER NOT NULL,body BLOB NOT NULL,PRIMARY KEY(run,ordinal))",
        "CREATE TABLE IF NOT EXISTS deploy_lease(id INTEGER PRIMARY KEY CHECK(id=1),run TEXT NOT NULL,owner INTEGER NOT NULL,owner_birth INTEGER NOT NULL DEFAULT 0)",
    ]{sqlx::query(sql).execute(db).await?;}
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    for (table, migration) in [
        (
            "deploy_runs",
            "ALTER TABLE deploy_runs ADD COLUMN owner_birth INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "deploy_lease",
            "ALTER TABLE deploy_lease ADD COLUMN owner_birth INTEGER NOT NULL DEFAULT 0",
        ),
    ] {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?) WHERE name='owner_birth')",
        )
        .bind(table)
        .fetch_one(&mut *tx)
        .await?;
        if !exists {
            sqlx::query(migration).execute(&mut *tx).await?;
        }
    }
    prune(&mut tx).await?;
    tx.commit().await?;
    Ok(())
}
fn header_domain(run: &str) -> String {
    format!("deployment-run:{run}")
}
fn row_domain(run: &str, index: usize) -> String {
    format!("deployment-row:{run}:{index}")
}
fn encode<T: Serialize>(domain: &str, value: &T) -> Result<Vec<u8>> {
    let raw = serde_json::to_vec(value).map_err(|_| "storage")?;
    protection::seal(domain, &raw).map_err(|_| "storage".into())
}
fn decode<T: serde::de::DeserializeOwned>(domain: &str, body: &[u8]) -> Result<T> {
    let raw = protection::open(domain, body).map_err(|_| "storage")?;
    serde_json::from_slice(&raw).map_err(|_| "storage".into())
}
async fn prune(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
) -> std::result::Result<(), sqlx::Error> {
    let incomplete: Vec<(String, i64, i64)> =
        sqlx::query_as("SELECT run,owner,owner_birth FROM deploy_runs WHERE ended IS NULL")
            .fetch_all(&mut **tx)
            .await?;
    for (run, owner, birth) in incomplete {
        if !owner_running(owner as u32, birth as u64) {
            sqlx::query("UPDATE deploy_runs SET ended=updated WHERE run=? AND ended IS NULL")
                .bind(run)
                .execute(&mut **tx)
                .await?;
        }
    }
    sqlx::query("DELETE FROM deploy_runs WHERE ended IS NOT NULL AND updated<?")
        .bind(deploy_catalog::now().saturating_sub(RETENTION) as i64)
        .execute(&mut **tx)
        .await?;
    // Retain active checkpoints. Evict oldest finished runs when either cap is reached.
    let rows:Vec<(String,i64)>=sqlx::query_as("SELECT r.run,r.bytes+coalesce((SELECT sum(bytes) FROM deploy_rows x WHERE x.run=r.run),0) FROM deploy_runs r WHERE ended IS NOT NULL ORDER BY updated DESC,run").fetch_all(&mut **tx).await?;
    let mut budget = 0i64;
    for (i, (run, bytes)) in rows.into_iter().enumerate() {
        budget = budget.saturating_add(bytes);
        if i >= MAX_RUNS || budget > MAX_BYTES {
            sqlx::query("DELETE FROM deploy_runs WHERE run=?")
                .bind(run)
                .execute(&mut **tx)
                .await?;
        }
    }
    sqlx::query("DELETE FROM deploy_rows WHERE run NOT IN (SELECT run FROM deploy_runs)")
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn begin(store: &Storage, snapshot: &Snapshot) -> Result {
    let header = &snapshot.header;
    let body = encode(&header_domain(&header.run), header)?;
    let rows = snapshot
        .rows
        .iter()
        .enumerate()
        .map(|(i, row)| encode(&row_domain(&header.run, i), row))
        .collect::<Result<Vec<_>>>()?;
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let lease: Option<(String, i64, i64)> =
        sqlx::query_as("SELECT run,owner,owner_birth FROM deploy_lease WHERE id=1")
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    if let Some((_, pid, birth)) = lease {
        if owner_running(pid as u32, birth as u64) {
            return Err("busy".into());
        }
        sqlx::query("DELETE FROM deploy_lease WHERE id=1")
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    }
    prune(&mut tx).await.map_err(|_| "storage")?;
    sqlx::query("INSERT INTO deploy_lease(id,run,owner,owner_birth) VALUES(1,?,?,?)")
        .bind(&header.run)
        .bind(i64::from(header.owner))
        .bind(header.owner_birth as i64)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    sqlx::query(
        "INSERT INTO deploy_runs(run,created,updated,owner,owner_birth,bytes,body) VALUES(?,?,?,?,?,?,?)",
    )
    .bind(&header.run)
    .bind(header.started_at as i64)
    .bind(header.updated_at as i64)
    .bind(i64::from(header.owner))
    .bind(header.owner_birth as i64)
    .bind(body.len() as i64)
    .bind(body)
    .execute(&mut *tx)
    .await
    .map_err(|_| "storage")?;
    for (i, row) in rows.into_iter().enumerate() {
        sqlx::query("INSERT INTO deploy_rows(run,ordinal,bytes,body) VALUES(?,?,?,?)")
            .bind(&header.run)
            .bind(i as i64)
            .bind(row.len() as i64)
            .bind(row)
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    }
    tx.commit().await.map_err(|_| "storage")?;
    Ok(())
}
pub async fn row(store: &Storage, run: &str, index: usize, value: &Row) -> Result {
    let body = encode(&row_domain(run, index), value)?;
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    if sqlx::query("UPDATE deploy_rows SET bytes=?,body=? WHERE run=? AND ordinal=?")
        .bind(body.len() as i64)
        .bind(body)
        .bind(run)
        .bind(index as i64)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?
        .rows_affected()
        != 1
    {
        return Err("storage".into());
    }
    sqlx::query("UPDATE deploy_runs SET updated=? WHERE run=? AND ended IS NULL")
        .bind(deploy_catalog::now() as i64)
        .bind(run)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(())
}
pub async fn header(store: &Storage, header: &Header) -> Result {
    let body = encode(&header_domain(&header.run), header)?;
    if sqlx::query("UPDATE deploy_runs SET updated=?,bytes=?,body=? WHERE run=? AND ended IS NULL")
        .bind(header.updated_at as i64)
        .bind(body.len() as i64)
        .bind(body)
        .bind(&header.run)
        .execute(&store.db)
        .await
        .map_err(|_| "storage")?
        .rows_affected()
        != 1
    {
        return Err("storage".into());
    }
    Ok(())
}
pub async fn finish(store: &Storage, snapshot: &Snapshot) -> Result {
    let header = &snapshot.header;
    let body = encode(&header_domain(&header.run), header)?;
    let rows = snapshot
        .rows
        .iter()
        .enumerate()
        .map(|(i, row)| encode(&row_domain(&header.run, i), row))
        .collect::<Result<Vec<_>>>()?;
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    for (i, row) in rows.into_iter().enumerate() {
        if sqlx::query("UPDATE deploy_rows SET bytes=?,body=? WHERE run=? AND ordinal=?")
            .bind(row.len() as i64)
            .bind(row)
            .bind(&header.run)
            .bind(i as i64)
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?
            .rows_affected()
            != 1
        {
            return Err("storage".into());
        }
    }
    if sqlx::query("UPDATE deploy_runs SET updated=?,ended=?,bytes=?,body=? WHERE run=?")
        .bind(header.updated_at as i64)
        .bind(header.ended_at.map(|v| v as i64))
        .bind(body.len() as i64)
        .bind(body)
        .bind(&header.run)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?
        .rows_affected()
        != 1
    {
        return Err("storage".into());
    }
    sqlx::query("DELETE FROM deploy_lease WHERE id=1 AND run=?")
        .bind(&header.run)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    prune(&mut tx).await.map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(())
}
pub async fn read(store: &Storage, run: &str) -> Result<Snapshot> {
    let mut tx = store.db.begin().await.map_err(|_| "storage")?;
    let (body, updated, ended): (Vec<u8>, i64, Option<i64>) =
        sqlx::query_as("SELECT body,updated,ended FROM deploy_runs WHERE run=?")
            .bind(run)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| "storage")?
            .ok_or("stale")?;
    let mut header: Header = decode(&header_domain(run), &body)?;
    header.updated_at = header.updated_at.max(updated as u64);
    let rows: Vec<(i64, Vec<u8>)> =
        sqlx::query_as("SELECT ordinal,body FROM deploy_rows WHERE run=? ORDER BY ordinal")
            .bind(run)
            .fetch_all(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    if header.run != run
        || header.target_count != rows.len()
        || rows.len() > crate::batch_catalog::MAX_TARGETS
    {
        return Err("storage".into());
    }
    let rows = rows
        .into_iter()
        .enumerate()
        .map(|(i, (ordinal, body))| {
            if ordinal != i as i64 {
                return Err("storage".into());
            }
            let mut row: Row = decode(&row_domain(run, i), &body)?;
            if row.steps.len() != header.stages.len() {
                return Err("storage".into());
            }
            if row.wave == 0 {
                row.wave = i / header.template.schedule.batch_size.max(1) + 1;
            }
            Ok(row)
        })
        .collect::<Result<Vec<_>>>()?;
    let mut snapshot = Snapshot { header, rows };
    if snapshot.header.targets.is_empty() {
        snapshot.header.targets = snapshot.rows.iter().map(|r| r.target.clone()).collect();
    }
    // The index marks the previous process dead at startup even if its PID
    // has since been recycled. Preserve that interruption on every read.
    if snapshot.header.ended_at.is_none() && ended.is_some() {
        let at = snapshot.header.updated_at;
        for row in &mut snapshot.rows {
            row.interrupted(at);
        }
        snapshot.header.ended_at = Some(at);
        snapshot.header.stop_reason = "interrupted".into();
        snapshot.header.paused = false;
        snapshot.header.gate = None;
    }
    snapshot.normalize();
    Ok(snapshot)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub run: String,
    pub parent: Option<String>,
    pub name: String,
    pub rev: i64,
    pub release: String,
    pub started_at: u64,
    pub ended_at: Option<u64>,
    pub target_count: usize,
    pub targets: Vec<TargetInfo>,
    pub counts: Counts,
    pub stop_reason: String,
}
impl From<Header> for Summary {
    fn from(h: Header) -> Self {
        Self {
            run: h.run,
            parent: h.parent,
            name: h.template.name,
            rev: h.template.rev,
            release: h.release,
            started_at: h.started_at,
            ended_at: h.ended_at,
            target_count: h.target_count,
            targets: h.targets,
            counts: h.counts,
            stop_reason: h.stop_reason,
        }
    }
}
#[tauri::command]
pub async fn deploy_history_list(db: State<'_, Storage>) -> Result<Vec<Summary>> {
    let records: Vec<(String, Vec<u8>)> =
        sqlx::query_as("SELECT run,body FROM deploy_runs WHERE ended IS NULL OR updated>=? ORDER BY created DESC LIMIT 100")
            .bind(deploy_catalog::now().saturating_sub(RETENTION) as i64)
            .fetch_all(&db.db)
            .await
            .map_err(|_| "storage")?;
    let mut rows = Vec::new();
    for (run, body) in records {
        let header: Header = decode(&header_domain(&run), &body)?;
        let header = if header.ended_at.is_none() || header.targets.is_empty() {
            read(&db, &run).await?.header
        } else {
            header
        };
        rows.push(Summary::from(header));
    }
    Ok(rows)
}
#[tauri::command]
pub async fn deploy_history_read(db: State<'_, Storage>, run: String) -> Result<Snapshot> {
    read(&db, &run).await
}

#[tauri::command]
pub async fn deploy_history_export(
    db: State<'_, Storage>,
    security: State<'_, crate::lock::Security>,
    run: String,
    format: String,
    include_output: bool,
) -> Result<bool> {
    if security.locked() || !matches!(format.as_str(), "csv" | "json") {
        return Err("invalid".into());
    }
    let snapshot = read(&db, &run).await?;
    let header = snapshot.header;
    let bytes = if format == "json" {
        let mut rows = snapshot.rows;
        for row in &mut rows {
            if !include_output {
                for step in &mut row.steps {
                    step.output = None;
                }
            }
        }
        serde_json::to_vec_pretty(&serde_json::json!({"run":header.run,"parent":header.parent,"template":header.template.name,"revision":header.template.rev,"release":header.release,"artifact":header.artifact,"startedAt":header.started_at,"endedAt":header.ended_at,"stopReason":header.stop_reason,"counts":header.counts,"totalWaves":header.total_waves,"stages":header.stages,"rows":rows})).map_err(|_|"storage")?
    } else {
        let q = crate::batch_history::csv;
        let mut csv=String::from("run,parentRun,template,revision,release,wave,target,endpoint,destination,staging,backup,rollbackAction,removed,packageSha256,previousSha256,publishedSha256,step,status,reason,detail,startedAt,finishedAt,exitCode,attempts,outputTruncated");
        if include_output {
            csv.push_str(",stdout,stderr");
        }
        csv.push('\n');
        for row in snapshot.rows {
            for (index, step) in row.steps.iter().enumerate() {
                let phase = serde_json::to_value(step.phase).map_err(|_| "invalid")?;
                let action = serde_json::to_value(row.recovery.as_ref().map(|r| r.action))
                    .map_err(|_| "invalid")?;
                let mut cells = vec![
                    q(&header.run),
                    q(header.parent.as_deref().unwrap_or("")),
                    q(&header.template.name),
                    header.template.rev.to_string(),
                    q(&header.release),
                    row.wave.to_string(),
                    q(&row.target.name),
                    q(&row.target.endpoint),
                    q(row
                        .paths
                        .destination
                        .as_deref()
                        .unwrap_or(&row.paths.directory)),
                    q(row.paths.upload.as_deref().unwrap_or("")),
                    q(row.paths.backup.as_deref().unwrap_or("")),
                    q(action.as_str().unwrap_or("")),
                    row.facts.removed.to_string(),
                    q(header.artifact.as_ref().map_or("", |a| a.sha256.as_str())),
                    q(row
                        .facts
                        .original
                        .as_ref()
                        .map_or("", |p| p.sha256.as_str())),
                    q(row
                        .facts
                        .published
                        .as_ref()
                        .map_or("", |p| p.sha256.as_str())),
                    q(&header.stages[index].name),
                    q(phase.as_str().unwrap_or("")),
                    q(&step.reason),
                    q(&step.detail),
                    step.started_at.map_or(String::new(), |n| n.to_string()),
                    step.finished_at.map_or(String::new(), |n| n.to_string()),
                    step.exit_code.map_or(String::new(), |n| n.to_string()),
                    step.attempts.to_string(),
                    step.truncated.to_string(),
                ];
                if include_output {
                    cells.push(q(step.output.as_ref().map_or("", |o| &o.stdout)));
                    cells.push(q(step.output.as_ref().map_or("", |o| &o.stderr)));
                }
                csv.push_str(&cells.join(","));
                csv.push('\n');
            }
        }
        csv.into_bytes()
    };
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("limit".into());
    }
    let Some(path) = crate::batch_history::destination("deployment-report", &format).await else {
        return Ok(false);
    };
    if security.locked() {
        return Err("locked".into());
    }
    tokio::task::spawn_blocking(move || crate::commands::publish_terminal_output(&path, &bytes))
        .await
        .map_err(|_| "write")??;
    Ok(true)
}
