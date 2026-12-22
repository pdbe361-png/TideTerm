//! Prepare an immutable local package and connection-bound deployment review.
//! Runtime parameters stay in memory and scripts are rendered as POSIX data.
use crate::{
    batch_plan::{self, Binding, Identity, Rendered, TargetInfo, TemplateRef},
    deploy_catalog::{self, Template, MAX_ARTIFACT},
    session::{Result, Sessions},
    sftp::Files,
    storage::Storage,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactInfo {
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
}
pub struct Artifact {
    pub info: ArtifactInfo,
    file: tempfile::NamedTempFile,
}
impl Artifact {
    pub fn path(&self) -> &std::path::Path {
        self.file.path()
    }
}
fn snapshot(path: PathBuf) -> Result<Artifact> {
    if !path.is_absolute() {
        return Err("artifact".into());
    }
    let meta = std::fs::symlink_metadata(&path).map_err(|_| "artifact")?;
    if !meta.is_file() || crate::browse::linked(&meta) || meta.len() > MAX_ARTIFACT {
        return Err("artifact".into());
    }
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("artifact")?
        .to_owned();
    let mut source = std::fs::File::open(&path).map_err(|_| "artifact")?;
    let opened = source.metadata().map_err(|_| "artifact")?;
    if opened.len() != meta.len() || opened.modified().ok() != meta.modified().ok() {
        return Err("changed".into());
    }
    let mut copy = tempfile::Builder::new()
        .prefix("tideterm-deploy-")
        .tempfile()
        .map_err(|_| "artifact")?;
    let mut sha = Sha256::new();
    let mut total = 0u64;
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        let n = source.read(&mut buffer).map_err(|_| "artifact")?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > meta.len() || total > MAX_ARTIFACT {
            return Err("changed".into());
        }
        sha.update(&buffer[..n]);
        copy.write_all(&buffer[..n]).map_err(|_| "artifact")?;
    }
    let after = std::fs::symlink_metadata(&path).map_err(|_| "changed")?;
    if total != meta.len()
        || after.len() != meta.len()
        || after.modified().ok() != meta.modified().ok()
        || crate::browse::linked(&after)
    {
        return Err("changed".into());
    }
    copy.as_file().sync_all().map_err(|_| "artifact")?;
    Ok(Artifact {
        info: ArtifactInfo {
            name,
            bytes: total,
            sha256: format!("{:x}", sha.finalize()),
        },
        file: copy,
    })
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Preflight,
    Approval,
    Script,
    Upload,
    Verify,
    Backup,
    Publish,
    Health,
    RollbackPreflight,
    RollbackArtifact,
    RollbackScript,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Stage {
    pub kind: Kind,
    pub name: String,
    pub index: Option<usize>,
    pub timeout_seconds: u64,
    pub every_batch: bool,
}
impl Stage {
    pub(crate) fn fixed(kind: Kind, name: &str, seconds: u64) -> Self {
        Self {
            kind,
            name: name.into(),
            index: None,
            timeout_seconds: seconds,
            every_batch: true,
        }
    }
    pub(crate) fn gate(name: &str, every_batch: bool) -> Self {
        Self {
            every_batch,
            ..Self::fixed(Kind::Approval, name, 0)
        }
    }
}
fn scripts(template: &Template, before: bool, stages: &mut Vec<Stage>) {
    for (index, script) in template
        .steps
        .iter()
        .enumerate()
        .filter(|(_, s)| s.before_publish == before)
    {
        if script.confirm_before {
            stages.push(Stage::gate("scriptApproval", true));
        }
        stages.push(Stage {
            kind: Kind::Script,
            name: script.name.clone(),
            index: Some(index),
            timeout_seconds: script.timeout_seconds,
            every_batch: true,
        });
    }
}
pub fn stages(template: &Template) -> Vec<Stage> {
    let timeout = template.schedule.timeout_seconds;
    let mut stages = vec![
        Stage::fixed(Kind::Preflight, "preflight", timeout),
        Stage::gate("batchApproval", template.approve_each_batch),
    ];
    scripts(template, true, &mut stages);
    if template.artifact() {
        stages.extend([
            Stage::fixed(Kind::Upload, "upload", timeout),
            Stage::fixed(Kind::Verify, "verify", timeout),
            Stage::fixed(Kind::Backup, "backup", timeout),
        ]);
        if template.approve_publish {
            stages.push(Stage::gate("publishApproval", true));
        }
        stages.push(Stage::fixed(Kind::Publish, "publish", timeout));
    }
    scripts(template, false, &mut stages);
    stages.extend(health_stages(template));
    stages
}
pub(crate) fn health_stages(template: &Template) -> impl Iterator<Item = Stage> + '_ {
    template.health.iter().enumerate().map(|(index, c)| Stage {
        kind: Kind::Health,
        name: "health".into(),
        index: Some(index),
        timeout_seconds: c.timeout_seconds * u64::from(c.attempts)
            + u64::from(c.interval_seconds) * u64::from(c.attempts.saturating_sub(1)),
        every_batch: true,
    })
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Paths {
    pub directory: String,
    pub destination: Option<String>,
    pub upload: Option<String>,
    pub backup: Option<String>,
}
impl Paths {
    pub fn new(template: &Template, run: &str) -> Self {
        let path = |name: &str| deploy_catalog::join(&template.directory, name);
        Self {
            directory: template.directory.clone(),
            destination: template.artifact().then(|| path(&template.artifact_name)),
            upload: template
                .artifact()
                .then(|| path(&format!(".tideterm-deploy-{run}.upload"))),
            backup: template
                .artifact()
                .then(|| path(&format!(".tideterm-deploy-{run}.backup"))),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptPreview {
    pub index: usize,
    pub name: String,
    pub body: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTarget {
    pub target: TargetInfo,
    pub paths: Paths,
    pub scripts: Vec<ScriptPreview>,
    pub recovery: Option<crate::deploy_rollback::Evidence>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub token: String,
    pub template: TemplateRef,
    pub name: String,
    pub release: String,
    pub stages: Vec<Stage>,
    pub artifact: Option<ArtifactInfo>,
    pub targets: Vec<ReviewTarget>,
    pub rollback: bool,
    pub parent: Option<String>,
}

pub struct Prepared {
    pub binding: Binding,
    pub identity: Identity,
    pub files: Arc<Files>,
    pub paths: Paths,
    pub scripts: HashMap<usize, Rendered>,
    pub recovery: Option<crate::deploy_rollback::Evidence>,
}
pub struct Plan {
    pub review: Review,
    pub template: Template,
    pub prepared: Vec<Prepared>,
    pub artifact: Option<Arc<Artifact>>,
    pub expires: Instant,
    pub keep_output: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub template: TemplateRef,
    pub release: String,
    pub targets: Vec<Binding>,
    pub artifact_path: Option<String>,
    pub values: HashMap<String, String>,
    #[serde(default)]
    pub keep_output: bool,
}

fn script_body(body: &str, paths: &Paths, release: &str) -> String {
    let mut result = String::from("# TIDETERM_DEPLOY_SCRIPT\n");
    for (name, value) in [
        ("RELEASE_VERSION", release),
        ("DEPLOY_DIR", paths.directory.as_str()),
        ("DEPLOY_FILE", paths.destination.as_deref().unwrap_or("")),
        ("DEPLOY_UPLOAD", paths.upload.as_deref().unwrap_or("")),
        ("DEPLOY_BACKUP", paths.backup.as_deref().unwrap_or("")),
    ] {
        result.push_str(&format!("TIDE_{name}={}\n", batch_plan::quote(value)));
    }
    result.push_str("cd \"$TIDE_DEPLOY_DIR\"\n");
    result.push_str(body);
    result
}
pub fn render_script(
    template: &Template,
    body: &str,
    paths: &Paths,
    release: &str,
    identity: &Identity,
    values: &HashMap<String, String>,
) -> Result<Rendered> {
    batch_plan::render(
        &template.task(&script_body(body, paths, release)),
        &identity.profile,
        values,
    )
}

pub async fn prepare(store: &Storage, sessions: &Sessions, request: Request) -> Result<Plan> {
    let template = deploy_catalog::read(store, &request.template.id, request.template.rev).await?;
    deploy_catalog::available(store, &template.id).await?;
    template.task(":").validate_values(&request.values)?;
    if !crate::organizer::short(&request.release, 80)
        || request.targets.is_empty()
        || request.targets.len() > template.members.len()
        || template.artifact() != request.artifact_path.is_some()
    {
        return Err("invalid".into());
    }
    let token = uuid::Uuid::new_v4().to_string();
    let stages = stages(&template);
    let mut seen_ids = HashSet::new();
    let mut seen_connections = HashSet::new();
    let mut destinations = HashSet::new();
    let mut prepared = Vec::new();
    let mut targets = Vec::new();
    // Identity is checked before hashing a potentially large local artifact.
    for binding in request.targets {
        if !seen_ids.insert(binding.profile_id.clone())
            || !seen_connections.insert(binding.id.connection_id.clone())
        {
            return Err("invalid".into());
        }
        let files = sessions.files(&binding.id)?;
        let identity = batch_plan::identity(store, &files, &binding.profile_id).await?;
        if !template.accepts(&identity.profile) {
            return Err("stale".into());
        }
        let paths = Paths::new(&template, &token);
        // Two configured aliases to the same authenticated host must not deploy
        // simultaneously into the exact same destination.
        let route = (
            &identity.profile.host.to_lowercase(),
            identity.profile.port,
            &identity.pin,
            &paths.directory,
        );
        let key = serde_json::to_string(&route).map_err(|_| "invalid")?;
        if !destinations.insert(key) {
            return Err("duplicateTarget".into());
        }
        let mut scripts = HashMap::new();
        let mut preview = Vec::new();
        for (index, stage) in stages
            .iter()
            .enumerate()
            .filter(|(_, s)| s.kind == Kind::Script)
        {
            let script = &template.steps[stage.index.ok_or("invalid")?];
            let rendered = render_script(
                &template,
                &script.body,
                &paths,
                &request.release,
                &identity,
                &request.values,
            )?;
            preview.push(ScriptPreview {
                index,
                name: script.name.clone(),
                body: rendered.preview.clone(),
            });
            scripts.insert(index, rendered);
        }
        targets.push(ReviewTarget {
            target: identity.target(&binding),
            paths: paths.clone(),
            scripts: preview,
            recovery: None,
        });
        prepared.push(Prepared {
            binding,
            identity,
            files,
            paths,
            scripts,
            recovery: None,
        });
    }
    let artifact = if let Some(path) = request.artifact_path {
        Some(Arc::new(
            tokio::task::spawn_blocking(move || snapshot(PathBuf::from(path)))
                .await
                .map_err(|_| "artifact")??,
        ))
    } else {
        None
    };
    // A connection can change while the local snapshot is being read.
    for p in &prepared {
        if batch_plan::identity(store, &p.files, &p.binding.profile_id).await? != p.identity {
            return Err("stale".into());
        }
    }
    let review = Review {
        token,
        template: request.template,
        name: template.name.clone(),
        release: request.release,
        stages,
        artifact: artifact.as_ref().map(|a| a.info.clone()),
        targets,
        rollback: false,
        parent: None,
    };
    Ok(Plan {
        review,
        template,
        prepared,
        artifact,
        expires: Instant::now() + Duration::from_secs(600),
        keep_output: request.keep_output,
    })
}

pub async fn recheck(store: &Storage, plan: &Plan) -> Result {
    if let Some(parent) = &plan.review.parent {
        let source = crate::deploy_history::read(store, parent).await?;
        if source.header.ended_at.is_none()
            || source.header.parent.is_some()
            || source.header.template != plan.template
        {
            return Err("stale".into());
        }
    } else {
        deploy_catalog::available(store, &plan.template.id).await?;
    }
    if deploy_catalog::read(store, &plan.template.id, plan.template.rev).await? != plan.template {
        return Err("stale".into());
    }
    for p in &plan.prepared {
        if batch_plan::identity(store, &p.files, &p.binding.profile_id).await? != p.identity {
            return Err("stale".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn deploy_choose_artifact() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title(crate::locale::text(
            "选择本地发布文件",
            "Choose local release artifact",
        ))
        .pick_file()
        .await
        .map(|f| f.path().to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn artifact_snapshot_hash_and_stability() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), b"original fixture").unwrap();
        let artifact = snapshot(file.path().to_path_buf()).unwrap();
        std::fs::write(file.path(), b"changed fixture").unwrap();
        assert_eq!(std::fs::read(artifact.path()).unwrap(), b"original fixture");
        assert_eq!(
            artifact.info.sha256,
            format!("{:x}", Sha256::digest(b"original fixture"))
        );
        assert_eq!(artifact.info.bytes, 16);
    }
}
