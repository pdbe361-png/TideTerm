use crate::{
    batch_plan::TemplateRef,
    protection,
    session::{Id, Result, Sessions},
    storage::Storage,
    tunnel::Spec,
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

const LIMIT: i64 = 32;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Template {
    pub id: String,
    pub rev: i64,
    pub name: String,
    pub spec: Spec,
    #[serde(default)]
    pub auto_restore: bool,
}
impl Template {
    pub(crate) fn validate(&self) -> Result {
        self.spec.validate()?;
        if Uuid::parse_str(&self.id).is_err()
            || !crate::organizer::short(&self.name, 80)
            || self.rev < 0
        {
            return Err("invalid".into());
        }
        Ok(())
    }
}

pub async fn init(db: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS tunnel_template(id TEXT PRIMARY KEY,profile TEXT NOT NULL,rev INTEGER NOT NULL,body BLOB NOT NULL)")
        .execute(db).await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS tunnel_template_profile ON tunnel_template(profile)")
        .execute(db)
        .await?;
    Ok(())
}
fn key(profile: &str, id: &str) -> String {
    format!("tunnel-template:{profile}:{id}")
}
pub(crate) fn decode(profile: &str, id: String, rev: i64, body: Vec<u8>) -> Result<Template> {
    let data = protection::open(&key(profile, &id), &body).map_err(|_| "storage")?;
    let t: Template = serde_json::from_slice(&data).map_err(|_| "storage")?;
    t.validate()?;
    if t.id != id || t.rev != rev {
        return Err("storage".into());
    }
    Ok(t)
}
async fn list(db: &Storage, profile: &str) -> Result<Vec<Template>> {
    let rows: Vec<(String, i64, Vec<u8>)> =
        sqlx::query_as("SELECT id,rev,body FROM tunnel_template WHERE profile=? ORDER BY rowid")
            .bind(profile)
            .fetch_all(&db.db)
            .await
            .map_err(|_| "storage")?;
    rows.into_iter()
        .map(|(id, rev, body)| decode(profile, id, rev, body))
        .collect()
}
pub async fn get(db: &Storage, profile: &str, reference: &TemplateRef) -> Result<Template> {
    let (rev, body): (i64, Vec<u8>) =
        sqlx::query_as("SELECT rev,body FROM tunnel_template WHERE id=? AND profile=?")
            .bind(&reference.id)
            .bind(profile)
            .fetch_optional(&db.db)
            .await
            .map_err(|_| "storage")?
            .ok_or("stale")?;
    if rev != reference.rev {
        return Err("stale".into());
    }
    decode(profile, reference.id.clone(), rev, body)
}

async fn save(db: &Storage, profile: &str, mut template: Template) -> Result<Template> {
    template.name = template.name.trim().to_owned();
    template.validate()?;
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let old: Option<(String, i64)> =
        sqlx::query_as("SELECT profile,rev FROM tunnel_template WHERE id=?")
            .bind(&template.id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    match old {
        Some((owner, rev)) if owner == profile && rev == template.rev => {}
        None if template.rev == 0 => {
            let count: i64 =
                sqlx::query_scalar("SELECT count(*) FROM tunnel_template WHERE profile=?")
                    .bind(profile)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(|_| "storage")?;
            if count >= LIMIT {
                return Err("tunnelLimit".into());
            }
        }
        _ => return Err("stale".into()),
    }
    template.rev = template.rev.checked_add(1).ok_or("stale")?;
    let data = serde_json::to_vec(&template).map_err(|_| "storage")?;
    let body = protection::seal(&key(profile, &template.id), &data).map_err(|_| "storage")?;
    sqlx::query("INSERT INTO tunnel_template(id,profile,rev,body) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET rev=excluded.rev,body=excluded.body")
        .bind(&template.id).bind(profile).bind(template.rev).bind(body)
        .execute(&mut *tx).await.map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(template)
}

#[tauri::command]
pub async fn tunnel_templates(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
) -> Result<Vec<Template>> {
    let files = s.files(&id)?;
    let identity = crate::ssh_route::checked_route(&db, &files, true).await?;
    list(&db, &identity.profile.id).await
}
#[tauri::command]
pub async fn tunnel_template_save(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    template: Template,
) -> Result<Template> {
    let files = s.files(&id)?;
    files.allow_write()?;
    let identity = crate::ssh_route::checked_route(&db, &files, true).await?;
    save(&db, &identity.profile.id, template).await
}
#[tauri::command]
pub async fn tunnel_template_remove(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    reference: TemplateRef,
) -> Result {
    let files = s.files(&id)?;
    files.allow_write()?;
    let identity = crate::ssh_route::checked_route(&db, &files, true).await?;
    let result = sqlx::query("DELETE FROM tunnel_template WHERE profile=? AND id=? AND rev=?")
        .bind(&identity.profile.id)
        .bind(reference.id)
        .bind(reference.rev)
        .execute(&db.db)
        .await
        .map_err(|_| "storage")?;
    if result.rows_affected() != 1 {
        return Err("stale".into());
    }
    Ok(())
}
