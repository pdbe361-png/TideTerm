//! Build an explicit rollback from an immutable deployment journal. A rollback
//! is a new reviewed workflow bound to the authenticated route and file proofs.
use crate::{
    batch_plan::{self, Binding, TemplateRef},
    batch_run::Phase,
    deploy_catalog,
    deploy_history::{Header, Row},
    deploy_plan::{self, Kind, Paths, Plan, Prepared, Review, ReviewTarget, ScriptPreview, Stage},
    deploy_remote::{self as remote, Facts, Proof},
    session::{Result, Sessions},
    storage::Storage,
};
use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};
use tokio::io::AsyncWriteExt;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Restore,
    Remove,
    ScriptOnly,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub action: Action,
    pub current: Option<Proof>,
    pub original: Option<Proof>,
    pub backup: Option<Proof>,
    pub unknown_checked: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub run: String,
    pub targets: Vec<Binding>,
    pub values: HashMap<String, String>,
    pub checked_unknown: bool,
    #[serde(default)]
    pub keep_output: bool,
}

fn issued(phase: Phase) -> bool {
    matches!(phase, Phase::Succeeded | Phase::Failed | Phase::Unknown)
}

/// Determine the actual file state from the saved proofs and current remote
/// bytes. This only reads the server; unknown publish results require the user
/// to check the source run before choosing a rollback.
async fn inspect(
    cli: &SftpSession,
    header: &Header,
    row: &Row,
    token: &str,
    checked_unknown: bool,
) -> Result<(Paths, Evidence)> {
    let template = &header.template;
    let unknown =
        row.phase == Phase::Unknown || row.steps.iter().any(|s| s.phase == Phase::Unknown);
    if unknown && !checked_unknown {
        return Err("checkUnknown".into());
    }
    if row.paths != Paths::new(template, &header.run) || !row.facts.preflight {
        return Err("noRollback".into());
    }
    remote::check_root(cli, &row.paths.directory).await?;
    let script_issued = header
        .stages
        .iter()
        .zip(&row.steps)
        .any(|(stage, step)| stage.kind == Kind::Script && issued(step.phase));
    let mut paths = row.paths.clone();
    paths.upload = None;
    let mut current = None;
    let mut published = false;
    if let Some(destination) = &paths.destination {
        current = remote::proof(cli, destination).await?;
        let publication = header
            .stages
            .iter()
            .zip(&row.steps)
            .find(|(stage, _)| stage.kind == Kind::Publish)
            .map(|(_, step)| step.phase)
            .ok_or("storage")?;
        match publication {
            Phase::Succeeded => {
                let expected = row.facts.published.as_ref().ok_or("storage")?;
                if current.as_ref() != Some(expected) {
                    return Err("changed".into());
                }
                published = true;
            }
            Phase::Unknown if current != row.facts.original => {
                // A rename may have succeeded without an acknowledgement. Only
                // accept its exact artifact hash and known final permissions.
                let artifact = header.artifact.as_ref().ok_or("storage")?;
                let staged = row.facts.uploaded.as_ref().ok_or("noRollback")?;
                let observed = current.as_ref().ok_or("changed")?;
                let (mode, uid, gid) = row
                    .facts
                    .original
                    .as_ref()
                    .map_or((template.new_file_mode, staged.uid, staged.gid), |p| {
                        (p.mode, p.uid, p.gid)
                    });
                if !row.facts.backup_complete
                    || !observed.matches_artifact(artifact)
                    || observed.mode != mode
                    || observed.uid != uid
                    || observed.gid != gid
                {
                    return Err("changed".into());
                }
                published = true;
            }
            _ => {
                if current != row.facts.original {
                    return Err("changed".into());
                }
            }
        }
    }
    let policy = &template.rollback;
    let script = !policy.script.trim().is_empty() && (published || script_issued);
    let action = if published && policy.restore_artifact && row.facts.original.is_some() {
        Action::Restore
    } else if published && policy.restore_artifact && policy.remove_new_artifact {
        Action::Remove
    } else if script {
        Action::ScriptOnly
    } else {
        return Err(if published {
            "rollbackPolicy"
        } else {
            "noRollback"
        }
        .into());
    };
    let backup = if let Some(expected) = &row.facts.backup {
        let file = remote::proof(cli, paths.backup.as_deref().ok_or("storage")?).await?;
        if file.as_ref() != Some(expected) {
            return Err("backupChanged".into());
        }
        Some(expected.clone())
    } else {
        paths.backup = None;
        None
    };
    if action == Action::Restore {
        if !row.facts.backup_complete
            || !backup
                .as_ref()
                .zip(row.facts.original.as_ref())
                .is_some_and(|(b, o)| b.same_version(o))
        {
            return Err("backupChanged".into());
        }
        paths.upload = Some(deploy_catalog::join(
            &paths.directory,
            &format!(".tideterm-deploy-{token}.rollback"),
        ));
        remote::require_absent(cli, paths.upload.as_deref().ok_or("invalid")?).await?;
    }
    if action == Action::Remove
        && (!row.facts.backup_complete || row.facts.original.is_some() || backup.is_some())
    {
        return Err("rollbackPolicy".into());
    }
    Ok((
        paths,
        Evidence {
            action,
            current,
            original: row.facts.original.clone(),
            backup,
            unknown_checked: unknown,
        },
    ))
}

pub async fn prepare(store: &Storage, sessions: &Sessions, request: Request) -> Result<Plan> {
    let source = crate::deploy_history::read(store, &request.run).await?;
    let header = &source.header;
    if header.ended_at.is_none()
        || header.parent.is_some()
        || request.targets.is_empty()
        || request.targets.len() > source.rows.len()
    {
        return Err("noRollback".into());
    }
    let template = header.template.clone();
    if deploy_catalog::read(store, &template.id, template.rev).await? != template {
        return Err("stale".into());
    }
    let has_script = !template.rollback.script.trim().is_empty();
    if has_script {
        template.task(":").validate_values(&request.values)?;
    } else if !request.values.is_empty() {
        return Err("parameter".into());
    }
    let token = uuid::Uuid::new_v4().to_string();
    let mut prepared = Vec::new();
    let mut targets = Vec::new();
    let mut seen = HashSet::new();
    let mut connections = HashSet::new();
    for binding in request.targets {
        if !seen.insert(binding.profile_id.clone())
            || !connections.insert(binding.id.connection_id.clone())
        {
            return Err("invalid".into());
        }
        let row = source
            .rows
            .iter()
            .find(|r| r.target.profile_id == binding.profile_id)
            .ok_or("stale")?;
        let files = sessions.files(&binding.id)?;
        let identity = batch_plan::identity(store, &files, &binding.profile_id).await?;
        if identity.stamp() != row.stamp || !template.accepts(&identity.profile) {
            return Err("stale".into());
        }
        let cli = tokio::select! {
            _=files.stop.cancelled()=>return Err("closed".into()),
            r=timeout(Duration::from_secs(15),files.connect())=>r.map_err(|_|"timeout")??,
        };
        let checked = tokio::select! {
            _=files.stop.cancelled()=>Err("closed".into()),
            r=timeout(Duration::from_secs(template.schedule.timeout_seconds),inspect(&cli,header,row,&token,request.checked_unknown))=>r.map_err(|_|"timeout".to_owned()).and_then(|v|v),
        };
        let _ = timeout(Duration::from_secs(2), cli.close()).await;
        let (paths, evidence) = checked?;
        targets.push(ReviewTarget {
            target: identity.target(&binding),
            paths: paths.clone(),
            scripts: Vec::new(),
            recovery: Some(evidence.clone()),
        });
        prepared.push(Prepared {
            binding,
            identity,
            files,
            paths,
            scripts: HashMap::new(),
            recovery: Some(evidence),
        });
    }
    let seconds = template.schedule.timeout_seconds;
    let mut stages = vec![
        Stage::fixed(Kind::RollbackPreflight, "rollbackPreflight", seconds),
        Stage::gate("rollbackApproval", true),
    ];
    if prepared.iter().any(|p| {
        p.recovery
            .as_ref()
            .is_some_and(|r| r.action != Action::ScriptOnly)
    }) {
        stages.push(Stage::fixed(
            Kind::RollbackArtifact,
            "rollbackArtifact",
            seconds,
        ));
    }
    if has_script {
        let index = stages.len();
        stages.push(Stage::fixed(
            Kind::RollbackScript,
            "rollbackScript",
            template.rollback.timeout_seconds,
        ));
        for (p, target) in prepared.iter_mut().zip(&mut targets) {
            let rendered = deploy_plan::render_script(
                &template,
                &template.rollback.script,
                &p.paths,
                &header.release,
                &p.identity,
                &request.values,
            )?;
            target.scripts.push(ScriptPreview {
                index,
                name: "rollbackScript".into(),
                body: rendered.preview.clone(),
            });
            p.scripts.insert(index, rendered);
        }
    }
    if template.rollback.check_health {
        stages.extend(deploy_plan::health_stages(&template));
    }
    // Re-check all routes after reading the final target's proofs.
    for target in &prepared {
        if batch_plan::identity(store, &target.files, &target.binding.profile_id).await?
            != target.identity
        {
            return Err("stale".into());
        }
    }
    Ok(Plan {
        review: Review {
            token,
            template: TemplateRef {
                id: template.id.clone(),
                rev: template.rev,
            },
            name: template.name.clone(),
            release: header.release.clone(),
            stages,
            artifact: header.artifact.clone(),
            targets,
            rollback: true,
            parent: Some(header.run.clone()),
        },
        template,
        prepared,
        artifact: None,
        expires: Instant::now() + Duration::from_secs(600),
        keep_output: request.keep_output,
    })
}

async fn verify(cli: &SftpSession, target: &Prepared, expected_current: Option<&Proof>) -> Result {
    let evidence = target.recovery.as_ref().ok_or("invalid")?;
    remote::check_root(cli, &target.paths.directory).await?;
    if let Some(path) = &target.paths.destination {
        if remote::proof(cli, path).await?.as_ref() != expected_current {
            return Err("changed".into());
        }
    }
    if let Some(expected) = &evidence.backup {
        let path = target.paths.backup.as_deref().ok_or("invalid")?;
        if remote::proof(cli, path).await?.as_ref() != Some(expected) {
            return Err("backupChanged".into());
        }
    }
    Ok(())
}

pub async fn preflight(
    cli: &SftpSession,
    target: &Prepared,
    free: u64,
    mut facts: Facts,
) -> Result<Facts> {
    let evidence = target.recovery.as_ref().ok_or("invalid")?;
    verify(cli, target, evidence.current.as_ref()).await?;
    let required = if evidence.action == Action::Restore {
        remote::require_absent(cli, target.paths.upload.as_deref().ok_or("invalid")?).await?;
        evidence.original.as_ref().ok_or("invalid")?.bytes
    } else {
        0
    };
    facts.original = evidence.current.clone();
    facts.backup = evidence.backup.clone();
    facts.backup_complete = true;
    facts.free_bytes = Some(free);
    facts.required_bytes = Some(required);
    facts.preflight = free >= required;
    Ok(facts)
}

pub async fn restore(
    store: &Storage,
    cli: &SftpSession,
    target: &Prepared,
    facts: &mut Facts,
    token: &CancellationToken,
    issued: &mut bool,
) -> Result<String> {
    if !facts.preflight {
        return Err("stale".into());
    }
    let evidence = target.recovery.as_ref().ok_or("invalid")?;
    verify(cli, target, evidence.current.as_ref()).await?;
    if evidence.action == Action::ScriptOnly {
        return Ok("notApplicable".into());
    }
    let destination = target.paths.destination.as_deref().ok_or("invalid")?;
    if evidence.action == Action::Remove {
        remote::check_commit(store, target, token).await?;
        *issued = true;
        cli.remove_file(destination).await.map_err(|_| "write")?;
        if remote::proof(cli, destination).await?.is_some() {
            return Err("verify".into());
        }
        facts.removed = true;
        return Ok("removed".into());
    }

    let backup = target.paths.backup.as_deref().ok_or("invalid")?;
    let tmp = target.paths.upload.as_deref().ok_or("invalid")?;
    let original = evidence.original.as_ref().ok_or("invalid")?;
    let mut input = cli.open(backup).await.map_err(|_| "read")?;
    let mut output = remote::create(cli, tmp).await?;
    let (bytes, sha) = remote::stream_hash(&mut input, Some(&mut output), original.bytes).await?;
    output.shutdown().await.map_err(|_| "write")?;
    if bytes != original.bytes || sha != original.sha256 {
        return Err("backupChanged".into());
    }
    remote::guarded_permissions(cli, tmp, original).await?;
    let staged = remote::existing(cli, tmp).await?;
    if !staged.same_version(original) {
        return Err("verify".into());
    }
    verify(cli, target, evidence.current.as_ref()).await?;
    remote::check_commit(store, target, token).await?;
    *issued = true;
    if !cli
        .posix_rename(tmp, destination)
        .await
        .map_err(|_| "rename")?
    {
        *issued = false;
        return Err("noReplace".into());
    }
    let restored = remote::existing(cli, destination).await?;
    if !restored.same_version(original) {
        return Err("verify".into());
    }
    facts.published = Some(restored);
    Ok(original.sha256.clone())
}

/// Immediately before an explicitly authored rollback script, verify that
/// its reviewed files still represent the planned post-rollback state.
pub async fn script_guard(
    target: &Prepared,
    facts: &Facts,
    token: &CancellationToken,
    seconds: u64,
) -> Result {
    let evidence = target.recovery.as_ref().ok_or("invalid")?;
    let expected = match evidence.action {
        Action::Restore => Some(facts.published.as_ref().ok_or("stale")?),
        Action::Remove if facts.removed => None,
        Action::Remove => return Err("stale".into()),
        Action::ScriptOnly => evidence.current.as_ref(),
    };
    let cli = tokio::select! {
        _=token.cancelled()=>return Err("cancelled".into()),
        _=target.files.stop.cancelled()=>return Err("closed".into()),
        r=timeout(Duration::from_secs(15),target.files.connect())=>r.map_err(|_|"timeout")??,
    };
    let result = tokio::select! {
        _=token.cancelled()=>Err("cancelled".into()),
        _=target.files.stop.cancelled()=>Err("closed".into()),
        r=timeout(Duration::from_secs(seconds),verify(&cli,target,expected))=>r.map_err(|_|"timeout".to_owned()).and_then(|v|v),
    };
    let _ = timeout(Duration::from_secs(2), cli.close()).await;
    result
}
