//! Versioned, locally encrypted deployment definitions. Every saved revision
//! is immutable so a reviewed plan and a historical rollback use exact steps.
use crate::{
    batch_catalog::{Parameter, TaskTemplate, MAX_TARGETS},
    batch_plan::Schedule,
    organizer::short,
    protection,
    session::Result,
    storage::{Profile, Storage},
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;

const MAX_TEMPLATES: i64 = 100;
const MAX_REVISIONS: i64 = 2000;
pub const MAX_ARTIFACT: u64 = 10 * 1024 * 1024 * 1024;

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn directory_valid(path: &str) -> bool {
    path == "/" || (crate::actions::valid(path) && path.len() <= 3500)
}

pub fn filename_valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !matches!(name, "." | "..")
        && !name.starts_with(".tideterm-deploy-")
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
}

pub fn join(directory: &str, name: &str) -> String {
    format!("{}/{}", directory.trim_end_matches('/'), name)
}

fn seconds_valid(value: u64) -> bool {
    (5..=3600).contains(&value)
}
fn body_valid(body: &str) -> bool {
    body.len() <= 32 * 1024
        && !body
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
}
fn object_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-@".contains(&b))
}
fn unit_name(value: &str) -> bool {
    object_name(value) && value.ends_with(".service")
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScriptStep {
    pub name: String,
    pub before_publish: bool,
    pub confirm_before: bool,
    pub body: String,
    pub timeout_seconds: u64,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PortCondition {
    pub port: u16,
    pub listening: bool,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Preflight {
    pub min_free_mib: u32,
    pub service: String,
    pub port: Option<PortCondition>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Check {
    Http { url: String, status: u16 },
    Port { port: u16 },
    Process { name: String },
    Docker { name: String },
    Service { unit: String },
}
impl Check {
    fn valid(&self) -> bool {
        match self {
            Self::Http { url, status } => {
                url.len() <= 2048
                    && !url.chars().any(char::is_control)
                    && (100..=599).contains(status)
                    && reqwest::Url::parse(url).is_ok_and(|u| {
                        matches!(u.scheme(), "http" | "https")
                            && u.host_str().is_some()
                            && u.username().is_empty()
                            && u.password().is_none()
                            && u.fragment().is_none()
                    })
            }
            Self::Port { port } => *port > 0,
            Self::Process { name } => object_name(name) && name.len() <= 15,
            Self::Docker { name } => object_name(name),
            Self::Service { unit } => unit_name(unit),
        }
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Health {
    pub check: Check,
    pub timeout_seconds: u64,
    pub attempts: u8,
    pub interval_seconds: u8,
}
impl Health {
    fn valid(&self) -> bool {
        self.check.valid()
            && (5..=120).contains(&self.timeout_seconds)
            && (1..=10).contains(&self.attempts)
            && (1..=30).contains(&self.interval_seconds)
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rollback {
    pub restore_artifact: bool,
    pub remove_new_artifact: bool,
    pub script: String,
    pub timeout_seconds: u64,
    #[serde(default)]
    pub check_health: bool,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Template {
    pub id: String,
    pub rev: i64,
    pub name: String,
    pub members: Vec<String>,
    pub environment: String,
    pub directory: String,
    pub artifact_name: String,
    pub new_file_mode: u32,
    pub parameters: Vec<Parameter>,
    pub preflight: Preflight,
    pub steps: Vec<ScriptStep>,
    pub schedule: Schedule,
    pub approve_each_batch: bool,
    pub approve_publish: bool,
    pub health: Vec<Health>,
    pub rollback: Rollback,
}
impl Template {
    pub fn artifact(&self) -> bool {
        !self.artifact_name.is_empty()
    }
    pub fn accepts(&self, profile: &Profile) -> bool {
        self.members.contains(&profile.id) && !profile.is_blocked() && {
            let env = profile.meta.as_ref().map_or("", |meta| meta.env.as_str());
            self.environment.is_empty()
                || (self.environment == "@none" && env.is_empty())
                || self.environment == env
        }
    }
    pub fn task(&self, body: &str) -> TaskTemplate {
        TaskTemplate {
            mode: "script".into(),
            body: body.into(),
            parameters: self.parameters.clone(),
        }
    }
    pub fn validate(&self) -> Result {
        if uuid::Uuid::parse_str(&self.id).is_err()
            || !(0..i64::from(i32::MAX)).contains(&self.rev)
            || !short(&self.name, 80)
            || self.members.is_empty()
            || self.members.len() > MAX_TARGETS
            || self.members.iter().any(|id| !short(id, 128))
            || self.members.iter().collect::<HashSet<_>>().len() != self.members.len()
            || !matches!(
                self.environment.as_str(),
                "" | "@none" | "生产" | "测试" | "开发"
            )
            || !directory_valid(&self.directory)
            || (self.artifact()
                && (!filename_valid(&self.artifact_name)
                    || !crate::actions::valid(&join(&self.directory, &self.artifact_name))))
            || (!self.artifact() && self.steps.is_empty())
            || self.new_file_mode > 0o777
            || self.preflight.min_free_mib > 2_000_000
            || (!self.preflight.service.is_empty() && !unit_name(&self.preflight.service))
            || self.preflight.port.as_ref().is_some_and(|p| p.port == 0)
            || self.steps.len() > 12
            || self.steps.iter().any(|s| {
                !short(&s.name, 80)
                    || s.body.trim().is_empty()
                    || !body_valid(&s.body)
                    || !seconds_valid(s.timeout_seconds)
            })
            || self
                .steps
                .iter()
                .map(|s| &s.name)
                .collect::<HashSet<_>>()
                .len()
                != self.steps.len()
            || !self.schedule.valid()
            || self.health.len() > 8
            || self.health.iter().any(|c| !c.valid())
            || (self.rollback.remove_new_artifact && !self.rollback.restore_artifact)
            || !body_valid(&self.rollback.script)
            || !seconds_valid(self.rollback.timeout_seconds)
        {
            return Err("invalid".into());
        }
        self.task(":").validate()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub id: String,
    pub rev: i64,
    pub name: String,
    pub created_at: u64,
}

pub async fn init(db: &sqlx::SqlitePool) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("CREATE TABLE IF NOT EXISTS deploy_templates(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0)").execute(db).await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS deploy_template_versions(id TEXT NOT NULL,rev INTEGER NOT NULL,created INTEGER NOT NULL,body BLOB NOT NULL,PRIMARY KEY(id,rev))").execute(db).await?;
    Ok(())
}
fn domain(id: &str, rev: i64) -> String {
    format!("deployment-template:{id}:{rev}")
}
pub(crate) fn decode(id: &str, rev: i64, body: &[u8]) -> Result<Template> {
    let bytes = protection::open(&domain(id, rev), body).map_err(|_| "storage")?;
    let result: Template = serde_json::from_slice(&bytes).map_err(|_| "storage")?;
    if result.id != id || result.rev != rev || rev <= 0 {
        return Err("storage".into());
    }
    result.validate()?;
    Ok(result)
}
pub async fn read(store: &Storage, id: &str, rev: i64) -> Result<Template> {
    let bytes: Vec<u8> =
        sqlx::query_scalar("SELECT body FROM deploy_template_versions WHERE id=? AND rev=?")
            .bind(id)
            .bind(rev)
            .fetch_optional(&store.db)
            .await
            .map_err(|_| "storage")?
            .ok_or("stale")?;
    decode(id, rev, &bytes)
}
pub async fn available(store: &Storage, id: &str) -> Result {
    let active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM deploy_templates WHERE id=? AND archived=0)",
    )
    .bind(id)
    .fetch_one(&store.db)
    .await
    .map_err(|_| "storage")?;
    if !active {
        return Err("stale".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn deploy_template_list(db: State<'_, Storage>) -> Result<Vec<Revision>> {
    let rows: Vec<(String,i64,i64,Vec<u8>)> = sqlx::query_as("SELECT t.id,t.rev,v.created,v.body FROM deploy_templates t JOIN deploy_template_versions v ON v.id=t.id AND v.rev=t.rev WHERE t.archived=0 ORDER BY v.created DESC,t.id")
        .fetch_all(&db.db).await.map_err(|_|"storage")?;
    rows.into_iter()
        .map(|(id, rev, created, body)| {
            Ok(Revision {
                name: decode(&id, rev, &body)?.name,
                id,
                rev,
                created_at: created as u64,
            })
        })
        .collect()
}
#[tauri::command]
pub async fn deploy_template_versions(db: State<'_, Storage>, id: String) -> Result<Vec<Revision>> {
    let rows: Vec<(i64, i64, Vec<u8>)> = sqlx::query_as(
        "SELECT rev,created,body FROM deploy_template_versions WHERE id=? ORDER BY rev DESC",
    )
    .bind(&id)
    .fetch_all(&db.db)
    .await
    .map_err(|_| "storage")?;
    rows.into_iter()
        .map(|(rev, created, body)| {
            Ok(Revision {
                name: decode(&id, rev, &body)?.name,
                id: id.clone(),
                rev,
                created_at: created as u64,
            })
        })
        .collect()
}
#[tauri::command]
pub async fn deploy_template_read(
    db: State<'_, Storage>,
    id: String,
    rev: i64,
) -> Result<Template> {
    read(&db, &id, rev).await
}

async fn save(store: &Storage, mut template: Template) -> Result<Template> {
    template.validate()?;
    let profiles = crate::storage::list(store).await?;
    if template
        .members
        .iter()
        .any(|id| !profiles.iter().any(|p| &p.id == id && template.accepts(p)))
    {
        return Err("stale".into());
    }
    let previous = template.rev;
    template.rev += 1;
    let body = protection::seal(
        &domain(&template.id, template.rev),
        &serde_json::to_vec(&template).map_err(|_| "invalid")?,
    )
    .map_err(|_| "storage")?;
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM deploy_template_versions")
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    if count >= MAX_REVISIONS {
        return Err("limit".into());
    }
    let changed=if previous==0 {
        sqlx::query("INSERT OR IGNORE INTO deploy_templates(id,rev) SELECT ?,1 WHERE (SELECT count(*) FROM deploy_templates WHERE archived=0)<?")
            .bind(&template.id).bind(MAX_TEMPLATES).execute(&mut *tx).await
    } else {
        sqlx::query("UPDATE deploy_templates SET rev=? WHERE id=? AND rev=? AND archived=0").bind(template.rev).bind(&template.id).bind(previous).execute(&mut *tx).await
    }.map_err(|_|"storage")?.rows_affected();
    if changed != 1 {
        return Err("stale".into());
    }
    sqlx::query("INSERT INTO deploy_template_versions(id,rev,created,body) VALUES(?,?,?,?)")
        .bind(&template.id)
        .bind(template.rev)
        .bind(now() as i64)
        .bind(body)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(template)
}
#[tauri::command]
pub async fn deploy_template_save(db: State<'_, Storage>, template: Template) -> Result<Template> {
    save(&db, template).await
}
#[tauri::command]
pub async fn deploy_template_archive(db: State<'_, Storage>, id: String, rev: i64) -> Result {
    if sqlx::query("UPDATE deploy_templates SET archived=1 WHERE id=? AND rev=? AND archived=0")
        .bind(id)
        .bind(rev)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?
        .rows_affected()
        != 1
    {
        return Err("stale".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_remote_scope_and_fixed_checks() {
        for path in ["relative", "/var/../etc", "/var//app", "/var/app/"] {
            assert!(!directory_valid(path));
        }
        assert!(directory_valid("/opt/app"));
        for name in ["../file", "/absolute", ".", ".tideterm-deploy-test", "a\nb"] {
            assert!(!filename_valid(name));
        }
        assert!(filename_valid("release-v1.tar.gz"));
        assert!(Check::Http {
            url: "http://127.0.0.1:8080/health".into(),
            status: 200
        }
        .valid());
        assert!(!Check::Http {
            url: "http://user:pass@example.invalid".into(),
            status: 200
        }
        .valid());
        assert!(!Check::Process {
            name: "name; command".into()
        }
        .valid());
    }
}
