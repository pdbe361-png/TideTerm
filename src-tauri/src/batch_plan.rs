//! Immutable execution previews for batch jobs. Parameters are shell data,
//! assigned with POSIX quoting before the explicitly authored script.
use crate::{
    batch_catalog::{self, TaskTemplate, MAX_TARGETS},
    session::{Id, Result, Sessions},
    sftp::Files,
    storage::{Profile, Storage},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::Instant,
};
use zeroize::Zeroizing;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub profile_id: String,
    pub id: Id,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Schedule {
    pub concurrency: usize,
    pub batch_size: usize,
    pub timeout_seconds: u64,
    pub stop_on_failure: bool,
}
impl Schedule {
    pub fn valid(&self) -> bool {
        (1..=8).contains(&self.concurrency)
            && (1..=MAX_TARGETS).contains(&self.batch_size)
            && self.concurrency <= self.batch_size
            && (5..=3600).contains(&self.timeout_seconds)
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct TemplateRef {
    pub id: String,
    pub rev: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Retry {
    pub run: String,
    pub checked_unknown: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub name: String,
    pub template: TaskTemplate,
    pub source: Option<TemplateRef>,
    pub targets: Vec<Binding>,
    pub values: HashMap<String, String>,
    #[serde(default)]
    pub overrides: HashMap<String, HashMap<String, String>>,
    pub schedule: Schedule,
    pub retry: Option<Retry>,
    #[serde(default)]
    pub keep_output: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Identity {
    pub profile: Profile,
    pub pin: String,
    pub jump: Option<(Profile, String)>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TargetInfo {
    pub profile_id: String,
    pub connection_id: String,
    pub name: String,
    pub endpoint: String,
    pub environment: String,
    pub group: String,
    pub authentication: String,
    pub fingerprint: String,
    pub jump: Option<String>,
    pub jump_fingerprint: Option<String>,
}
fn address(profile: &Profile) -> String {
    format!("{}@{}:{}", profile.user, profile.host, profile.port)
}
impl Identity {
    pub fn stamp(&self) -> String {
        use sha2::{Digest, Sha256};
        fn login(p: &Profile, pin: &str) -> serde_json::Value {
            serde_json::json!([
                p.id,
                p.host.to_lowercase(),
                p.port,
                p.user,
                p.auth,
                p.key_path,
                p.jump_id,
                p.blocked,
                p.meta.as_ref().map_or("", |m| m.env.as_str()),
                pin
            ])
        }
        let data = serde_json::json!([
            login(&self.profile, &self.pin),
            self.jump.as_ref().map(|(p, pin)| login(p, pin))
        ]);
        format!("{:x}", Sha256::digest(data.to_string().as_bytes()))
    }
    pub fn target(&self, binding: &Binding) -> TargetInfo {
        let p = &self.profile;
        TargetInfo {
            profile_id: p.id.clone(),
            connection_id: binding.id.connection_id.clone(),
            name: p.name.clone(),
            endpoint: address(p),
            environment: p.meta.as_ref().map_or_else(String::new, |m| m.env.clone()),
            group: p.group.clone(),
            authentication: p.auth.clone(),
            fingerprint: self.pin.clone(),
            jump: self.jump.as_ref().map(|(p, _)| address(p)),
            jump_fingerprint: self.jump.as_ref().map(|(_, pin)| pin.clone()),
        }
    }
}

async fn saved_host(store: &Storage, host: &crate::ssh::VerifiedHost) -> Result<(Profile, String)> {
    let actual = &host.profile;
    let pin = host.fingerprint()?;
    let (body, saved_pin):(String,String)=sqlx::query_as("SELECT p.body,k.fingerprint FROM profiles p JOIN known_hosts k ON k.host=? AND k.port=? WHERE p.id=?")
        .bind(&actual.host).bind(actual.port).bind(&actual.id).fetch_optional(&store.db).await.map_err(|_|"storage")?.ok_or("stale")?;
    let saved: Profile = serde_json::from_str(&body).map_err(|_| "storage")?;
    if saved.validate().is_err() || !actual.same_login(&saved) || pin != saved_pin {
        return Err("stale".into());
    }
    Ok((saved, pin))
}

pub async fn identity(store: &Storage, files: &Files, profile_id: &str) -> Result<Identity> {
    files.allow_write()?;
    if files.stop.is_cancelled() {
        return Err("closed".into());
    }
    if files.transport()?.is_closed() {
        return Err("closed".into());
    }
    let (target, jump) = files.verified_route.get().ok_or("closed")?;
    if target.profile.id != profile_id {
        return Err("stale".into());
    }
    let (profile, pin) = saved_host(store, target).await?;
    let jump = match jump {
        Some(h) => Some(saved_host(store, h).await?),
        None => None,
    };
    if files.stop.is_cancelled() {
        return Err("closed".into());
    }
    Ok(Identity { profile, pin, jump })
}

pub(crate) fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

pub(crate) struct Rendered {
    pub(crate) actual: Zeroizing<String>,
    pub(crate) preview: String,
    pub(crate) secrets: Vec<Zeroizing<String>>,
}

pub(crate) fn render(
    template: &TaskTemplate,
    p: &Profile,
    values: &HashMap<String, String>,
) -> Result<Rendered> {
    template.validate_values(values)?;
    let mut actual = Zeroizing::new(String::new());
    let mut preview = String::new();
    let mut secrets = Vec::new();
    for (name, value) in [
        ("TARGET_ID", p.id.clone()),
        ("TARGET_NAME", p.name.clone()),
        ("TARGET_HOST", p.host.clone()),
        ("TARGET_PORT", p.port.to_string()),
        ("TARGET_USER", p.user.clone()),
        ("TARGET_GROUP", p.group.clone()),
        (
            "TARGET_ENV",
            p.meta.as_ref().map_or_else(String::new, |m| m.env.clone()),
        ),
    ] {
        let line = format!("TIDE_{name}={}\n", quote(&value));
        actual.push_str(&line);
        preview.push_str(&line);
    }
    for parameter in &template.parameters {
        let value = values
            .get(&parameter.name)
            .map(String::as_str)
            .unwrap_or(&parameter.default);
        actual.push_str(&format!("TIDE_PARAM_{}={}\n", parameter.name, quote(value)));
        let visible = if parameter.kind == "secret" {
            if !value.is_empty() {
                secrets.push(Zeroizing::new(value.to_owned()));
            }
            "[hidden]"
        } else {
            value
        };
        preview.push_str(&format!(
            "TIDE_PARAM_{}={}\n",
            parameter.name,
            quote(visible)
        ));
    }
    let body = template.body.replace("\r\n", "\n");
    actual.push_str(&body);
    preview.push_str(&body);
    if !body.ends_with('\n') {
        actual.push('\n');
        preview.push('\n');
    }
    Ok(Rendered {
        actual,
        preview,
        secrets,
    })
}

pub struct Prepared {
    pub binding: Binding,
    pub identity: Identity,
    pub files: Arc<Files>,
    pub script: Zeroizing<String>,
    pub secrets: Vec<Zeroizing<String>>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewTarget {
    pub target: TargetInfo,
    pub script: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub token: String,
    pub name: String,
    pub schedule: Schedule,
    pub targets: Vec<PreviewTarget>,
}

pub struct Plan {
    pub review: Review,
    pub prepared: Vec<Prepared>,
    pub template: TaskTemplate,
    pub source: Option<TemplateRef>,
    pub keep_output: bool,
    pub expires: Instant,
}

pub async fn verify_template(
    store: &Storage,
    template: &TaskTemplate,
    source: Option<&TemplateRef>,
) -> Result {
    if let Some(source) = source {
        let item = batch_catalog::find(store, &source.id).await?;
        let batch_catalog::Detail::Template { template: stored } = item.detail else {
            return Err("stale".into());
        };
        if item.rev != source.rev || &stored != template {
            return Err("stale".into());
        }
    }
    Ok(())
}

pub async fn prepare(store: &Storage, sessions: &Sessions, request: Request) -> Result<Plan> {
    request.template.validate()?;
    verify_template(store, &request.template, request.source.as_ref()).await?;
    if !crate::organizer::short(&request.name, 80)
        || !request.schedule.valid()
        || request.targets.is_empty()
        || request.targets.len() > MAX_TARGETS
    {
        return Err("invalid".into());
    }
    let profile_ids: HashSet<_> = request.targets.iter().map(|b| &b.profile_id).collect();
    let connections: HashSet<_> = request
        .targets
        .iter()
        .map(|b| &b.id.connection_id)
        .collect();
    if profile_ids.len() != request.targets.len()
        || connections.len() != request.targets.len()
        || request.overrides.keys().any(|id| !profile_ids.contains(id))
    {
        return Err("invalid".into());
    }
    let token = uuid::Uuid::new_v4().to_string();
    let mut targets = Vec::with_capacity(request.targets.len());
    let mut prepared = Vec::with_capacity(request.targets.len());
    for binding in request.targets {
        let files = sessions.files(&binding.id)?;
        let identity = identity(store, &files, &binding.profile_id).await?;
        let mut values = request.values.clone();
        if let Some(overrides) = request.overrides.get(&binding.profile_id) {
            values.extend(overrides.clone());
        }
        let rendered = render(&request.template, &identity.profile, &values)?;
        targets.push(PreviewTarget {
            target: identity.target(&binding),
            script: rendered.preview,
        });
        prepared.push(Prepared {
            binding,
            identity,
            files,
            script: rendered.actual,
            secrets: rendered.secrets,
        });
    }
    Ok(Plan {
        review: Review {
            token,
            name: request.name,
            schedule: request.schedule,
            targets,
        },
        prepared,
        template: request.template,
        source: request.source,
        keep_output: request.keep_output,
        expires: Instant::now() + std::time::Duration::from_secs(300),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn posix_data_and_secret_preview() {
        let profile:Profile=serde_json::from_value(serde_json::json!({"id":"fixture","name":"O'Reilly","host":"fixture.invalid","port":22,"user":"fixture","auth":"password"})).unwrap();
        let template = TaskTemplate {
            mode: "command".into(),
            body: "printf '%s' \"$TIDE_PARAM_TEXT\"".into(),
            parameters: vec![
                batch_catalog::Parameter {
                    name: "TEXT".into(),
                    label: "Text".into(),
                    kind: "text".into(),
                    default: "".into(),
                    choices: vec![],
                    required: true,
                },
                batch_catalog::Parameter {
                    name: "SECRET".into(),
                    label: "Secret".into(),
                    kind: "secret".into(),
                    default: "".into(),
                    choices: vec![],
                    required: true,
                },
            ],
        };
        let values = HashMap::from([
            ("TEXT".into(), "x';$(printf injected)".into()),
            ("SECRET".into(), "fixture-secret-123".into()),
        ]);
        let out = render(&template, &profile, &values).unwrap();
        assert!(out.actual.contains("TIDE_TARGET_NAME='O'\\''Reilly'\n"));
        assert!(out
            .actual
            .contains("TIDE_PARAM_TEXT='x'\\'';$(printf injected)'\n"));
        assert!(out.actual.contains("fixture-secret-123"));
        assert!(!out.preview.contains("fixture-secret-123"));
        assert!(out.preview.contains("TIDE_PARAM_SECRET='[hidden]'"));
    }
}
