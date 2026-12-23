//! Independent named AI service configurations. The original provider remains
//! in its 1.5.0 slot for upgrade and downgrade compatibility.
use crate::{
    assistant::{valid_model, AiState, Provider, Settings},
    lock::Security,
    session::Result,
    storage::{SecretOp, Storage},
};
use serde::{Deserialize, Serialize};
use sqlx::{Executor, Sqlite, SqlitePool};
use tauri::State;
use uuid::Uuid;

pub const DEFAULT: &str = "default";
pub const MAX_PROFILES: i64 = 32;
pub const MAX_MODELS: usize = 512;

pub async fn init(db: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS ai_service_profiles(id TEXT PRIMARY KEY,name TEXT NOT NULL COLLATE NOCASE UNIQUE,body TEXT NOT NULL)",
    ).execute(db).await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS ai_model_catalog(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,body TEXT NOT NULL)").execute(db).await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS ai_selection(id INTEGER PRIMARY KEY CHECK(id=1),profile TEXT NOT NULL,model TEXT NOT NULL)").execute(db).await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS ai_model_preference(id TEXT PRIMARY KEY,model TEXT NOT NULL)",
    )
    .execute(db)
    .await?;
    Ok(())
}

pub fn valid_id(id: &str) -> bool {
    id == DEFAULT || Uuid::parse_str(id).is_ok()
}
pub fn valid_name(value: &str) -> bool {
    !value.trim().is_empty()
        && value.trim() == value
        && value.chars().count() <= 80
        && !value.chars().any(char::is_control)
        && value != "默认服务"
        && crate::redaction::text(value).1 == 0
}
pub struct Record {
    pub id: String,
    pub name: String,
    pub provider: Provider,
}
fn parse(id: &str, name: String, body: Option<String>) -> Result<Record> {
    if !valid_id(id) || id != DEFAULT && !valid_name(&name) {
        return Err("invalid".into());
    }
    let provider: Provider = body
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| "storage")?
        .unwrap_or_default();
    provider.settings.endpoint()?;
    if provider.revision < 0
        || !provider.key_ref.is_empty() && Uuid::parse_str(&provider.key_ref).is_err()
    {
        return Err("storage".into());
    }
    Ok(Record {
        id: id.into(),
        name,
        provider,
    })
}
pub async fn read<'e>(db: impl Executor<'e, Database = Sqlite>, id: &str) -> Result<Record> {
    if !valid_id(id) {
        return Err("invalid".into());
    }
    if id == DEFAULT {
        let body = sqlx::query_scalar("SELECT body FROM ai_provider WHERE id=1")
            .fetch_optional(db)
            .await
            .map_err(|_| "storage")?;
        return parse(id, "默认服务".into(), body);
    }
    let (name, body): (String, String) =
        sqlx::query_as("SELECT name,body FROM ai_service_profiles WHERE id=?")
            .bind(id)
            .fetch_optional(db)
            .await
            .map_err(|_| "storage")?
            .ok_or("stale")?;
    parse(id, name, Some(body))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub id: String,
    pub name: String,
    pub settings: Settings,
    pub revision: i64,
    pub has_key: bool,
    pub models: Vec<String>,
}
pub async fn status(db: &SqlitePool, record: Record) -> Result<Status> {
    let provider = record.provider;
    let catalog: Option<String> =
        sqlx::query_scalar("SELECT body FROM ai_model_catalog WHERE id=? AND rev=?")
            .bind(&record.id)
            .bind(provider.revision)
            .fetch_optional(db)
            .await
            .map_err(|_| "storage")?;
    let models: Vec<String> = catalog
        .as_deref()
        .and_then(|body| serde_json::from_str(body).ok())
        .unwrap_or_default();
    Ok(Status {
        id: record.id,
        name: record.name,
        settings: provider.settings,
        revision: provider.revision,
        has_key: !provider.key_ref.is_empty(),
        models: models
            .into_iter()
            .filter(|model| valid_model(model, false))
            .take(MAX_MODELS)
            .collect(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    id: String,
    name: String,
    model: String,
    enabled: bool,
}
impl From<Record> for Summary {
    fn from(record: Record) -> Self {
        Self {
            id: record.id,
            name: record.name,
            model: record.provider.settings.model,
            enabled: record.provider.settings.enabled,
        }
    }
}
#[derive(Serialize)]
pub struct Selection {
    pub profile: String,
    pub model: String,
}
#[derive(Serialize)]
pub struct Profiles {
    profiles: Vec<Summary>,
    selection: Selection,
}
#[tauri::command]
pub async fn ai_profiles(
    db: State<'_, Storage>,
    security: State<'_, Security>,
) -> Result<Profiles> {
    if security.locked() {
        return Err("locked".into());
    }
    let mut profiles = vec![Summary::from(read(&db.db, DEFAULT).await?)];
    let rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id,name,body FROM ai_service_profiles ORDER BY name,id LIMIT ?")
            .bind(MAX_PROFILES)
            .fetch_all(&db.db)
            .await
            .map_err(|_| "storage")?;
    for (id, name, body) in rows {
        profiles.push(Summary::from(parse(&id, name, Some(body))?));
    }
    let selected: Option<(String, String)> =
        sqlx::query_as("SELECT profile,model FROM ai_selection WHERE id=1")
            .fetch_optional(&db.db)
            .await
            .map_err(|_| "storage")?;
    let (profile, model) = selected
        .filter(|(id, model)| profiles.iter().any(|p| p.id == *id) && valid_model(model, true))
        .unwrap_or_else(|| (DEFAULT.into(), profiles[0].model.clone()));
    if security.locked() {
        return Err("locked".into());
    }
    Ok(Profiles {
        profiles,
        selection: Selection { profile, model },
    })
}

#[tauri::command]
pub async fn ai_profile_create(
    db: State<'_, Storage>,
    ai: State<'_, AiState>,
    security: State<'_, Security>,
    name: String,
) -> Result<Status> {
    let name = name.trim().to_owned();
    if !valid_name(&name) || security.locked() {
        return Err("invalid".into());
    }
    let _gate = ai.settings.lock().await;
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM ai_service_profiles")
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    if count >= MAX_PROFILES {
        return Err("profileLimit".into());
    }
    let id = Uuid::new_v4().to_string();
    let provider = Provider::default();
    let body = serde_json::to_string(&provider).map_err(|_| "storage")?;
    if security.locked() {
        return Err("locked".into());
    }
    sqlx::query("INSERT INTO ai_service_profiles(id,name,body) VALUES(?,?,?)")
        .bind(&id)
        .bind(&name)
        .bind(body)
        .execute(&mut *tx)
        .await
        .map_err(|e| {
            if e.as_database_error()
                .is_some_and(|e| e.is_unique_violation())
            {
                "profileName"
            } else {
                "storage"
            }
        })?;
    tx.commit().await.map_err(|_| "storage")?;
    status(&db.db, Record { id, name, provider }).await
}

#[tauri::command]
pub async fn ai_profile_select(
    db: State<'_, Storage>,
    security: State<'_, Security>,
    profile: String,
    model: String,
) -> Result<Selection> {
    if !valid_model(&model, true) || security.locked() {
        return Err("invalid".into());
    }
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let record = read(&mut *tx, &profile).await?;
    let implicit = model.is_empty();
    let mut model = if implicit {
        sqlx::query_scalar("SELECT model FROM ai_model_preference WHERE id=?")
            .bind(&profile)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| "storage")?
            .unwrap_or_else(|| record.provider.settings.model.clone())
    } else {
        model
    };
    if model != record.provider.settings.model {
        let catalog: Option<String> =
            sqlx::query_scalar("SELECT body FROM ai_model_catalog WHERE id=? AND rev=?")
                .bind(&profile)
                .bind(record.provider.revision)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|_| "storage")?;
        let catalog: Vec<String> = catalog
            .as_deref()
            .and_then(|value| serde_json::from_str(value).ok())
            .unwrap_or_default();
        if !catalog.contains(&model) {
            if !implicit {
                return Err("stale".into());
            }
            model = record.provider.settings.model;
        }
    }
    if security.locked() {
        return Err("locked".into());
    }
    sqlx::query("INSERT INTO ai_selection VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile,model=excluded.model")
        .bind(&profile).bind(&model).execute(&mut *tx).await.map_err(|_| "storage")?;
    sqlx::query("INSERT INTO ai_model_preference VALUES(?,?) ON CONFLICT(id) DO UPDATE SET model=excluded.model")
        .bind(&profile).bind(&model).execute(&mut *tx).await.map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(Selection { profile, model })
}
#[tauri::command]
pub async fn ai_profile_delete(
    db: State<'_, Storage>,
    ai: State<'_, AiState>,
    security: State<'_, Security>,
    profile: String,
    revision: i64,
) -> Result {
    if profile == DEFAULT || !valid_id(&profile) {
        return Err("invalid".into());
    }
    let _gate = ai.settings.lock().await;
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let record = read(&mut *tx, &profile).await?;
    if record.provider.revision != revision || security.locked() {
        return Err("stale".into());
    }
    for query in [
        "DELETE FROM ai_service_profiles WHERE id=?",
        "DELETE FROM ai_model_catalog WHERE id=?",
        "DELETE FROM ai_selection WHERE profile=?",
        "DELETE FROM ai_model_preference WHERE id=?",
    ] {
        sqlx::query(query)
            .bind(&profile)
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    }
    tx.commit().await.map_err(|_| "storage")?;
    ai.cancel_all();
    if !record.provider.key_ref.is_empty() {
        db.ai_secret(&record.provider.key_ref, SecretOp::Delete)
            .await?;
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExportedProfile {
    pub id: String,
    pub name: String,
    pub settings: Settings,
}
impl ExportedProfile {
    pub fn valid(&self) -> bool {
        self.id != DEFAULT
            && valid_id(&self.id)
            && valid_name(&self.name)
            && self.settings.endpoint().is_ok()
            && crate::redaction::text(&self.settings.base_url).1 == 0
    }
}

pub async fn export(tx: &mut sqlx::Transaction<'_, Sqlite>) -> Result<Vec<ExportedProfile>> {
    let entries: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id,name,body FROM ai_service_profiles ORDER BY id LIMIT ?")
            .bind(MAX_PROFILES)
            .fetch_all(&mut **tx)
            .await
            .map_err(|_| "storage")?;
    let mut profiles = Vec::new();
    for (id, name, body) in entries {
        let record = parse(&id, name, Some(body))?;
        let exported = ExportedProfile {
            id: record.id,
            name: record.name,
            settings: record.provider.settings,
        };
        if exported.valid() {
            profiles.push(exported);
        }
    }
    Ok(profiles)
}
pub async fn import(
    tx: &mut sqlx::Transaction<'_, Sqlite>,
    values: Vec<ExportedProfile>,
) -> Result<usize> {
    let mut added = 0;
    for mut entry in values {
        if !entry.valid() {
            return Err("format".into());
        }
        entry.settings.enabled = false;
        let provider = Provider {
            settings: entry.settings,
            revision: 1,
            key_ref: String::new(),
        };
        let body = serde_json::to_string(&provider).map_err(|_| "storage")?;
        added += sqlx::query("INSERT OR IGNORE INTO ai_service_profiles(id,name,body) SELECT ?,?,? WHERE (SELECT COUNT(*) FROM ai_service_profiles) < ?")
            .bind(entry.id).bind(entry.name).bind(body).bind(MAX_PROFILES)
            .execute(&mut **tx).await.map_err(|_| "storage")?.rows_affected() as usize;
    }
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn t283_named_service_export_is_non_secret_and_does_not_replace() {
        let source_dir = tempfile::tempdir().unwrap();
        let source = Storage::new(source_dir.path()).await.unwrap();
        let id = Uuid::new_v4().to_string();
        let reference = Uuid::new_v4().to_string();
        let provider = Provider {
            settings: Settings {
                enabled: true,
                model: "fixture-model".into(),
                ..Settings::default()
            },
            revision: 4,
            key_ref: reference.clone(),
        };
        sqlx::query("INSERT INTO ai_service_profiles VALUES(?,?,?)")
            .bind(&id)
            .bind("Fixture service")
            .bind(serde_json::to_string(&provider).unwrap())
            .execute(&source.db)
            .await
            .unwrap();
        let mut tx = source.db.begin().await.unwrap();
        let values = export(&mut tx).await.unwrap();
        tx.commit().await.unwrap();
        let package = serde_json::to_string(&values).unwrap();
        assert!(!package.contains(&reference) && !package.contains("keyRef"));
        assert_eq!(values.len(), 1);
        let destination_dir = tempfile::tempdir().unwrap();
        let destination = Storage::new(destination_dir.path()).await.unwrap();
        let mut tx = destination.db.begin().await.unwrap();
        assert_eq!(import(&mut tx, values.clone()).await.unwrap(), 1);
        assert_eq!(import(&mut tx, values).await.unwrap(), 0);
        tx.commit().await.unwrap();
        let record = read(&destination.db, &id).await.unwrap();
        assert_eq!(record.provider.settings.model, "fixture-model");
        assert!(!record.provider.settings.enabled && record.provider.key_ref.is_empty());
        assert_eq!(
            read(&source.db, DEFAULT).await.unwrap().provider.revision,
            0
        );
    }
}
