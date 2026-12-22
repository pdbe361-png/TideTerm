//! Deployment file steps over the authenticated SFTP channel. The release
//! artifact is staged exclusively, verified, backed up, and only then renamed.
use crate::{
    batch_plan::{self, Prepared as CommandTarget},
    batch_run::{self, Output, Phase},
    deploy_catalog::{self, Check, Health, Preflight, Template, MAX_ARTIFACT},
    deploy_plan::{Artifact, Kind, Prepared, Stage},
    session::Result,
    sftp::remote_metadata,
    storage::Storage,
};
use russh_sftp::{
    client::SftpSession,
    protocol::{FileAttributes, OpenFlags},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    time::timeout,
};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Proof {
    pub bytes: u64,
    pub sha256: String,
    pub mode: u32,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub modified: Option<u32>,
}
impl Proof {
    fn metadata(meta: &FileAttributes) -> Result<Self> {
        if !meta.is_regular()
            || meta.size.is_none_or(|n| n > MAX_ARTIFACT)
            || meta.permissions.is_none_or(|m| m & 0o7000 != 0)
        {
            return Err("special".into());
        }
        Ok(Self {
            bytes: meta.len(),
            sha256: String::new(),
            mode: meta.permissions.unwrap() & 0o777,
            uid: meta.uid,
            gid: meta.gid,
            modified: meta.mtime,
        })
    }
    fn attributes(&self) -> FileAttributes {
        let mut meta = FileAttributes::empty();
        meta.permissions = Some(self.mode);
        meta.uid = self.uid;
        meta.gid = self.gid;
        meta
    }
    pub fn same_content(&self, other: &Self) -> bool {
        self.bytes == other.bytes && self.sha256 == other.sha256
    }
    pub fn same_version(&self, other: &Self) -> bool {
        self.same_content(other)
            && self.mode == other.mode
            && self.uid == other.uid
            && self.gid == other.gid
    }
    pub fn matches_artifact(&self, artifact: &crate::deploy_plan::ArtifactInfo) -> bool {
        self.bytes == artifact.bytes && self.sha256 == artifact.sha256
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub preflight: bool,
    pub free_bytes: Option<u64>,
    pub required_bytes: Option<u64>,
    pub original: Option<Proof>,
    pub uploaded: Option<Proof>,
    pub backup_complete: bool,
    pub backup: Option<Proof>,
    pub published: Option<Proof>,
    #[serde(default)]
    pub removed: bool,
}

pub struct StepResult {
    pub phase: Phase,
    pub reason: String,
    pub detail: String,
    pub exit_code: Option<u32>,
    pub output: Option<Output>,
    pub attempts: u8,
    pub truncated: bool,
    pub facts: Facts,
}
impl StepResult {
    pub fn new(phase: Phase, reason: impl Into<String>, facts: Facts) -> Self {
        Self {
            phase,
            reason: reason.into(),
            detail: String::new(),
            exit_code: None,
            output: None,
            attempts: 1,
            truncated: false,
            facts,
        }
    }
    fn ok(facts: Facts, detail: String) -> Self {
        let mut result = Self::new(Phase::Succeeded, "", facts);
        result.detail = detail;
        result
    }
}

pub(crate) async fn check_root(cli: &SftpSession, directory: &str) -> Result {
    if !deploy_catalog::directory_valid(directory)
        || cli.canonicalize(directory).await.map_err(|_| "path")? != directory
        || !cli
            .symlink_metadata(directory)
            .await
            .map_err(|_| "path")?
            .is_dir()
    {
        return Err("path".into());
    }
    Ok(())
}
pub(crate) async fn require_absent(cli: &SftpSession, path: &str) -> Result {
    crate::actions::parent(cli, path).await?;
    if remote_metadata(cli, path).await?.is_some() {
        return Err("exists".into());
    }
    Ok(())
}
pub(crate) async fn stream_hash(
    reader: &mut (impl AsyncRead + Unpin),
    mut writer: Option<&mut (impl AsyncWrite + Unpin)>,
    limit: u64,
) -> Result<(u64, String)> {
    let mut buffer = vec![0u8; 256 * 1024];
    let mut bytes = 0u64;
    let mut hash = Sha256::new();
    loop {
        let n = reader.read(&mut buffer).await.map_err(|_| "read")?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        if bytes > limit {
            return Err("changed".into());
        }
        hash.update(&buffer[..n]);
        if let Some(dest) = writer.as_mut() {
            dest.write_all(&buffer[..n]).await.map_err(|_| "write")?;
        }
    }
    Ok((bytes, format!("{:x}", hash.finalize())))
}
pub async fn proof(cli: &SftpSession, path: &str) -> Result<Option<Proof>> {
    crate::actions::parent(cli, path).await?;
    let Some(meta) = remote_metadata(cli, path).await? else {
        return Ok(None);
    };
    let mut before = Proof::metadata(&meta)?;
    let mut reader = cli.open(path).await.map_err(|_| "read")?;
    let (bytes, sha) = stream_hash(&mut reader, None::<&mut tokio::io::Sink>, before.bytes).await?;
    if bytes != before.bytes
        || Proof::metadata(&cli.symlink_metadata(path).await.map_err(|_| "changed")?)? != before
    {
        return Err("changed".into());
    }
    before.sha256 = sha;
    Ok(Some(before))
}
pub(crate) async fn existing(cli: &SftpSession, path: &str) -> Result<Proof> {
    proof(cli, path).await?.ok_or_else(|| "missing".into())
}
pub(crate) async fn create(cli: &SftpSession, path: &str) -> Result<russh_sftp::client::fs::File> {
    require_absent(cli, path).await?;
    let mut attrs = FileAttributes::empty();
    attrs.permissions = Some(0o600);
    cli.open_with_flags_and_attributes(
        path,
        OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::EXCLUDE,
        attrs,
    )
    .await
    .map_err(|_| "write".into())
}
pub(crate) async fn guarded_permissions(cli: &SftpSession, path: &str, wanted: &Proof) -> Result {
    crate::actions::parent(cli, path).await?;
    let actual = cli.symlink_metadata(path).await.map_err(|_| "changed")?;
    Proof::metadata(&actual)?;
    crate::remote::permissions(cli, path, &wanted.attributes(), actual).await
}
async fn original_matches(cli: &SftpSession, path: &str, facts: &Facts) -> Result {
    if !facts.preflight || proof(cli, path).await? != facts.original {
        return Err("changed".into());
    }
    Ok(())
}

fn preflight_script(preflight: &Preflight, directory: &str) -> String {
    let dir = batch_plan::quote(directory);
    let mut script=format!("# TIDETERM_DEPLOY_PREFLIGHT\nLC_ALL=C; export LC_ALL\ndirectory={dir}\n[ \"$(uname -s)\" = Linux ] || exit 21\n[ -d \"$directory\" ] || exit 22\n[ -w \"$directory\" ] && [ -x \"$directory\" ] || exit 23\nfree=$(df -Pk \"$directory\" | awk 'NR>1 {{v=$4}} END {{print v}}')\ncase \"$free\" in ''|*[!0-9]*) exit 24;; esac\n");
    if !preflight.service.is_empty() {
        script.push_str(&format!(
            "systemctl is-active --quiet -- {} || exit 25\n",
            batch_plan::quote(&preflight.service)
        ));
    }
    if let Some(condition) = &preflight.port {
        script.push_str(&format!(
            "listeners=$(ss -H -ltn 'sport = :{}') || exit 26\n[ {} \"$listeners\" ] || exit 26\n",
            condition.port,
            if condition.listening { "-n" } else { "-z" }
        ));
    }
    script.push_str("printf 'TIDE_DEPLOY_PREFLIGHT\\tLinux\\t%s\\t%s\\n' \"$(id -u)\" \"$free\"\n");
    script
}
fn parse_preflight(output: &str) -> Result<(u32, u64)> {
    let mut parts = output.trim().split('\t');
    if parts.next() != Some("TIDE_DEPLOY_PREFLIGHT") || parts.next() != Some("Linux") {
        return Err("preflightProtocol".into());
    }
    let uid = parts
        .next()
        .and_then(|p| p.parse().ok())
        .ok_or("preflightProtocol")?;
    let free = parts
        .next()
        .and_then(|p| p.parse::<u64>().ok())
        .and_then(|n| n.checked_mul(1024))
        .ok_or("preflightProtocol")?;
    if parts.next().is_some() {
        return Err("preflightProtocol".into());
    }
    Ok((uid, free))
}
fn preflight_reason(status: Option<u32>) -> Option<&'static str> {
    match status {
        Some(21) => Some("system"),
        Some(22) => Some("path"),
        Some(23) => Some("permission"),
        Some(24) => Some("disk"),
        Some(25) => Some("service"),
        Some(26) => Some("port"),
        _ => None,
    }
}

fn health_script(health: &Health) -> String {
    let command=match &health.check {
        Check::Http{url,status}=>format!("code=$(curl -q --globoff --proto '=http,https' --silent --show-error --output /dev/null --max-time {} --write-out '%{{http_code}}' -- {})\nprintf 'HTTP %s\\n' \"$code\"\n[ \"$code\" = '{}' ]",health.timeout_seconds,batch_plan::quote(url),status),
        Check::Port{port}=>format!("listeners=$(ss -H -ltn 'sport = :{port}')\n[ -n \"$listeners\" ]"),
        Check::Process{name}=>format!("pgrep -x -- {} >/dev/null",batch_plan::quote(&name.replace('.', "\\."))),
        Check::Docker{name}=>format!("state=$(docker inspect --type container --format '{{{{.State.Running}}}} {{{{if .State.Health}}}}{{{{.State.Health.Status}}}}{{{{else}}}}none{{{{end}}}}' -- {})\n[ \"$state\" = 'true healthy' ] || [ \"$state\" = 'true none' ]",batch_plan::quote(name)),
        Check::Service{unit}=>format!("systemctl is-active --quiet -- {}",batch_plan::quote(unit)),
    };
    let kind = match health.check {
        Check::Http { .. } => "http",
        Check::Port { .. } => "port",
        Check::Process { .. } => "process",
        Check::Docker { .. } => "docker",
        Check::Service { .. } => "service",
    };
    format!("# TIDETERM_DEPLOY_HEALTH {kind}\nLC_ALL=C; export LC_ALL\n{command}\n")
}

async fn command(
    store: &Storage,
    target: &Prepared,
    script: &str,
    secrets: &[Zeroizing<String>],
    token: &CancellationToken,
    seconds: u64,
) -> batch_run::Finished {
    let command = CommandTarget {
        binding: target.binding.clone(),
        identity: target.identity.clone(),
        files: target.files.clone(),
        script: Zeroizing::new(script.to_owned()),
        secrets: Vec::new(),
    };
    let mut result = batch_run::execute_channel(store, &command, token, seconds).await;
    result.output.stdout = batch_run::redact(result.output.stdout, secrets);
    result.output.stderr = batch_run::redact(result.output.stderr, secrets);
    result
}
fn command_report(
    result: batch_run::Finished,
    facts: Facts,
    keep_output: bool,
    has_secret: bool,
) -> StepResult {
    let mut step = StepResult::new(result.phase, result.reason, facts);
    step.exit_code = result.exit_code;
    if let Some(mut output) =
        crate::batch_history::retained(&result.output, has_secret, keep_output)
    {
        step.truncated = result.truncated;
        for text in [&mut output.stdout, &mut output.stderr] {
            if text.len() > 2048 {
                text.truncate(text.floor_char_boundary(2048));
                step.truncated = true;
            }
        }
        step.output = Some(output);
    }
    step
}

async fn inspect_preflight(
    cli: &SftpSession,
    target: &Prepared,
    template: &Template,
    artifact: Option<&Artifact>,
    free: u64,
    mut facts: Facts,
) -> Result<Facts> {
    check_root(cli, &target.paths.directory).await?;
    if let Some(path) = &target.paths.destination {
        facts.original = proof(cli, path).await?;
        if facts
            .original
            .as_ref()
            .is_some_and(|p| p.uid.is_none() || p.gid.is_none())
        {
            return Err("owner".into());
        }
        require_absent(cli, target.paths.upload.as_deref().ok_or("invalid")?).await?;
        require_absent(cli, target.paths.backup.as_deref().ok_or("invalid")?).await?;
    }
    let required = u64::from(template.preflight.min_free_mib) * 1024 * 1024
        + artifact.map_or(0, |a| a.info.bytes)
        + facts.original.as_ref().map_or(0, |p| p.bytes);
    facts.free_bytes = Some(free);
    facts.required_bytes = Some(required);
    facts.preflight = free >= required;
    Ok(facts)
}

async fn upload(cli: &SftpSession, target: &Prepared, artifact: &Artifact) -> Result<String> {
    check_root(cli, &target.paths.directory).await?;
    let path = target.paths.upload.as_deref().ok_or("invalid")?;
    let mut source = tokio::fs::File::open(artifact.path())
        .await
        .map_err(|_| "artifact")?;
    let mut dest = create(cli, path).await?;
    let (bytes, hash) = stream_hash(&mut source, Some(&mut dest), artifact.info.bytes).await?;
    dest.shutdown().await.map_err(|_| "write")?;
    if bytes != artifact.info.bytes || hash != artifact.info.sha256 {
        return Err("changed".into());
    }
    let meta = cli.symlink_metadata(path).await.map_err(|_| "verify")?;
    if !meta.is_regular() || meta.len() != bytes {
        return Err("verify".into());
    }
    Ok(format!("{bytes} B"))
}
async fn verify_upload(
    cli: &SftpSession,
    target: &Prepared,
    artifact: &Artifact,
    mut facts: Facts,
) -> Result<Facts> {
    let path = target.paths.upload.as_deref().ok_or("invalid")?;
    let file = existing(cli, path).await?;
    if !file.matches_artifact(&artifact.info) {
        return Err("hash".into());
    }
    facts.uploaded = Some(file);
    Ok(facts)
}
async fn backup(cli: &SftpSession, target: &Prepared, mut facts: Facts) -> Result<Facts> {
    check_root(cli, &target.paths.directory).await?;
    let source = target.paths.destination.as_deref().ok_or("invalid")?;
    let backup = target.paths.backup.as_deref().ok_or("invalid")?;
    original_matches(cli, source, &facts).await?;
    require_absent(cli, backup).await?;
    if let Some(original) = &facts.original {
        let mut reader = cli.open(source).await.map_err(|_| "read")?;
        let mut dest = create(cli, backup).await?;
        let (size, hash) = stream_hash(&mut reader, Some(&mut dest), original.bytes).await?;
        dest.shutdown().await.map_err(|_| "write")?;
        if size != original.bytes || hash != original.sha256 {
            return Err("changed".into());
        }
        guarded_permissions(cli, backup, original).await?;
        let checked = existing(cli, backup).await?;
        if !checked.same_version(original) {
            return Err("verify".into());
        }
        original_matches(cli, source, &facts).await?;
        facts.backup = Some(checked);
    }
    facts.backup_complete = true;
    Ok(facts)
}

// A failed status after the rename request was sent can leave the remote
// destination changed. Never classify that case as a safe pre-send failure.
async fn publish(
    store: &Storage,
    cli: &SftpSession,
    target: &Prepared,
    template: &Template,
    artifact: &Artifact,
    facts: &mut Facts,
    issued: &mut bool,
    token: &CancellationToken,
) -> Result<String> {
    check_root(cli, &target.paths.directory).await?;
    let destination = target.paths.destination.as_deref().ok_or("invalid")?;
    let stage = target.paths.upload.as_deref().ok_or("invalid")?;
    let backup_path = target.paths.backup.as_deref().ok_or("invalid")?;
    if !facts.backup_complete
        || !facts.preflight
        || !facts
            .uploaded
            .as_ref()
            .is_some_and(|p| p.matches_artifact(&artifact.info))
    {
        return Err("stale".into());
    }
    let mut staged = existing(cli, stage).await?;
    if !staged.matches_artifact(&artifact.info) {
        return Err("hash".into());
    }
    if let Some(original) = &facts.original {
        let checked = existing(cli, backup_path).await?;
        if !checked.same_version(original) || facts.backup.as_ref() != Some(&checked) {
            return Err("backupChanged".into());
        }
        guarded_permissions(cli, stage, original).await?;
        staged = existing(cli, stage).await?;
        if staged.mode != original.mode
            || staged.uid != original.uid
            || staged.gid != original.gid
            || !staged.matches_artifact(&artifact.info)
        {
            return Err("verify".into());
        }
    } else {
        require_absent(cli, backup_path).await?;
        let mut wanted = staged.clone();
        wanted.mode = template.new_file_mode;
        guarded_permissions(cli, stage, &wanted).await?;
        staged = existing(cli, stage).await?;
        if staged.mode != template.new_file_mode || !staged.matches_artifact(&artifact.info) {
            return Err("verify".into());
        }
    }
    original_matches(cli, destination, facts).await?;
    check_commit(store, target, token).await?;
    *issued = true;
    if facts.original.is_some() {
        if !cli
            .posix_rename(stage, destination)
            .await
            .map_err(|_| "rename")?
        {
            *issued = false;
            return Err("noReplace".into());
        }
    } else {
        cli.rename(stage, destination).await.map_err(|_| "rename")?;
    }
    let checked = existing(cli, destination).await?;
    if !checked.same_version(&staged) {
        return Err("verify".into());
    }
    facts.published = Some(checked);
    Ok(artifact.info.sha256.clone())
}

pub(crate) async fn check_commit(
    store: &Storage,
    target: &Prepared,
    token: &CancellationToken,
) -> Result {
    if batch_plan::identity(store, &target.files, &target.binding.profile_id).await?
        != target.identity
    {
        return Err("stale".into());
    }
    if token.is_cancelled() || target.files.stop.is_cancelled() {
        return Err("cancelled".into());
    }
    Ok(())
}

async fn sftp_step(
    store: &Storage,
    target: &Prepared,
    template: &Template,
    artifact: Option<&Artifact>,
    stage: &Stage,
    mut facts: Facts,
    free: Option<u64>,
    token: &CancellationToken,
) -> StepResult {
    let files = &target.files;
    let opened = tokio::select! {biased;_=token.cancelled()=>return StepResult::new(Phase::NotStarted,"cancelled",facts),_=files.stop.cancelled()=>return StepResult::new(Phase::NotStarted,"closed",facts),r=timeout(Duration::from_secs(15),files.connect())=>r};
    let cli = match opened {
        Ok(Ok(c)) => c,
        Ok(Err(e)) => return StepResult::new(Phase::NotStarted, e, facts),
        Err(_) => return StepResult::new(Phase::NotStarted, "timeout", facts),
    };
    let mut issued = false;
    if matches!(
        stage.kind,
        Kind::Upload | Kind::Backup | Kind::Publish | Kind::RollbackArtifact
    ) {
        crate::audit::record(
            store,
            crate::audit::Event::FileChange,
            Some(&target.binding.profile_id),
        )
        .await;
    }
    let operation = async {
        match stage.kind {
            Kind::Preflight => {
                facts = inspect_preflight(
                    &cli,
                    target,
                    template,
                    artifact,
                    free.ok_or("preflightProtocol")?,
                    facts.clone(),
                )
                .await?;
                if !facts.preflight {
                    return Err("disk".into());
                }
                Ok(format!(
                    "{} / {} B",
                    facts.free_bytes.unwrap_or(0),
                    facts.required_bytes.unwrap_or(0)
                ))
            }
            Kind::RollbackPreflight => {
                facts = crate::deploy_rollback::preflight(
                    &cli,
                    target,
                    free.ok_or("preflightProtocol")?,
                    facts.clone(),
                )
                .await?;
                if !facts.preflight {
                    return Err("disk".into());
                }
                Ok(format!(
                    "{} / {} B",
                    facts.free_bytes.unwrap_or(0),
                    facts.required_bytes.unwrap_or(0)
                ))
            }
            Kind::Upload => {
                check_commit(store, target, token).await?;
                issued = true;
                upload(&cli, target, artifact.ok_or("invalid")?).await
            }
            Kind::Verify => {
                facts =
                    verify_upload(&cli, target, artifact.ok_or("invalid")?, facts.clone()).await?;
                Ok(artifact.unwrap().info.sha256.clone())
            }
            Kind::Backup => {
                check_commit(store, target, token).await?;
                issued = true;
                facts = backup(&cli, target, facts.clone()).await?;
                Ok(facts
                    .backup
                    .as_ref()
                    .map_or_else(|| "noPreviousFile".into(), |p| p.sha256.clone()))
            }
            Kind::Publish => {
                publish(
                    store,
                    &cli,
                    target,
                    template,
                    artifact.ok_or("invalid")?,
                    &mut facts,
                    &mut issued,
                    token,
                )
                .await
            }
            Kind::RollbackArtifact => {
                crate::deploy_rollback::restore(store, &cli, target, &mut facts, token, &mut issued)
                    .await
            }
            _ => Err("invalid".into()),
        }
    };
    let result = tokio::select! {biased;_=token.cancelled()=>Err("cancelled".into()),_=files.stop.cancelled()=>Err("closed".into()),r=timeout(Duration::from_secs(stage.timeout_seconds),operation)=>r.map_err(|_|"timeout".to_owned()).and_then(|v|v)};
    let _ = timeout(Duration::from_secs(2), cli.close()).await;
    match result {
        Ok(detail) => StepResult::ok(facts, detail),
        Err(reason) => {
            let ambiguous = issued
                && (matches!(stage.kind, Kind::Publish | Kind::RollbackArtifact)
                    || matches!(reason.as_str(), "cancelled" | "closed" | "timeout"));
            let phase = if ambiguous {
                Phase::Unknown
            } else if reason == "cancelled" && stage.kind == Kind::RollbackArtifact {
                Phase::Cancelled
            } else if matches!(reason.as_str(), "cancelled" | "closed") {
                Phase::NotStarted
            } else {
                Phase::Failed
            };
            StepResult::new(phase, reason, facts)
        }
    }
}

pub async fn execute(
    store: &Storage,
    target: &Prepared,
    template: &Template,
    artifact: Option<&Arc<Artifact>>,
    stage: &Stage,
    index: usize,
    facts: Facts,
    token: &CancellationToken,
    keep_output: bool,
) -> StepResult {
    if token.is_cancelled() {
        return StepResult::new(Phase::NotStarted, "cancelled", facts);
    }
    match batch_plan::identity(store, &target.files, &target.binding.profile_id).await {
        Ok(now) if now == target.identity => {}
        Ok(_) => return StepResult::new(Phase::NotStarted, "stale", facts),
        Err(reason) => return StepResult::new(Phase::NotStarted, reason, facts),
    }
    match stage.kind {
        Kind::Preflight | Kind::RollbackPreflight => {
            // A failed service or port can be the reason to roll back. Recovery
            // preflight verifies access and disk without requiring the
            // failed deployment's service/port conditions.
            let recovery = Preflight {
                min_free_mib: 0,
                service: String::new(),
                port: None,
            };
            let conditions = if stage.kind == Kind::RollbackPreflight {
                &recovery
            } else {
                &template.preflight
            };
            let response = command(
                store,
                target,
                &preflight_script(conditions, &target.paths.directory),
                &[],
                token,
                stage.timeout_seconds,
            )
            .await;
            if response.phase != Phase::Succeeded {
                let reason = preflight_reason(response.exit_code).map(str::to_owned);
                let mut result = command_report(response, facts, keep_output, false);
                if let Some(reason) = reason {
                    result.reason = reason;
                }
                return result;
            }
            let (_, free) = match parse_preflight(&response.output.stdout) {
                Ok(result) => result,
                Err(reason) => return StepResult::new(Phase::Failed, reason, facts),
            };
            sftp_step(
                store,
                target,
                template,
                artifact.map(Arc::as_ref),
                stage,
                facts,
                Some(free),
                token,
            )
            .await
        }
        Kind::Script | Kind::RollbackScript => {
            let Some(script) = target.scripts.get(&index) else {
                return StepResult::new(Phase::NotStarted, "invalid", facts);
            };
            if stage.kind == Kind::RollbackScript {
                if let Err(reason) = crate::deploy_rollback::script_guard(
                    target,
                    &facts,
                    token,
                    stage.timeout_seconds,
                )
                .await
                {
                    return StepResult::new(Phase::NotStarted, reason, facts);
                }
            }
            command_report(
                command(
                    store,
                    target,
                    &script.actual,
                    &script.secrets,
                    token,
                    stage.timeout_seconds,
                )
                .await,
                facts,
                keep_output,
                !script.secrets.is_empty(),
            )
        }
        Kind::Health => {
            let Some(health) = stage.index.and_then(|i| template.health.get(i)) else {
                return StepResult::new(Phase::NotStarted, "invalid", facts);
            };
            let script = health_script(health);
            let mut result = StepResult::new(Phase::Failed, "health", facts);
            for attempt in 1..=health.attempts {
                result = command_report(
                    command(store, target, &script, &[], token, health.timeout_seconds).await,
                    result.facts,
                    keep_output,
                    false,
                );
                result.attempts = attempt;
                if matches!(
                    result.phase,
                    Phase::Succeeded | Phase::Unknown | Phase::NotStarted
                ) || token.is_cancelled()
                    || target.files.stop.is_cancelled()
                {
                    break;
                }
                if attempt < health.attempts {
                    tokio::select! {_=token.cancelled()=>break,_=target.files.stop.cancelled()=>break,_=tokio::time::sleep(Duration::from_secs(u64::from(health.interval_seconds)))=>{}}
                }
            }
            if result.phase == Phase::Failed {
                result.reason = "health".into();
            }
            result
        }
        _ => {
            sftp_step(
                store,
                target,
                template,
                artifact.map(Arc::as_ref),
                stage,
                facts,
                None,
                token,
            )
            .await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn valid_preflight_protocol_and_fixed_probes() {
        assert_eq!(
            parse_preflight("TIDE_DEPLOY_PREFLIGHT\tLinux\t1000\t1024\n").unwrap(),
            (1000, 1_048_576)
        );
        for value in [
            "garbage",
            "TIDE_DEPLOY_PREFLIGHT\tOther\t0\t1",
            "TIDE_DEPLOY_PREFLIGHT\tLinux\t0\t18446744073709551615",
        ] {
            assert!(parse_preflight(value).is_err());
        }
        let check = Health {
            check: Check::Http {
                url: "http://example.invalid/path?q='x'".into(),
                status: 204,
            },
            timeout_seconds: 10,
            attempts: 1,
            interval_seconds: 1,
        };
        let code = health_script(&check);
        assert!(code.contains("--max-time 10"));
        assert!(code.contains("'\\''"));
        assert!(code.contains("'204'"));
    }
}
