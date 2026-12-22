//! Independent, revisioned batch configurations. Older clients continue to
//! read their original organizer and session tables.
use crate::{organizer::short, protection, session::Result, storage::Storage};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use tauri::State;
use uuid::Uuid;

const LIMIT: i64 = 300;
pub const MAX_TARGETS: usize = 100;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskTemplate {
    pub mode: String,
    pub body: String,
    pub parameters: Vec<Parameter>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Parameter {
    pub name: String,
    pub label: String,
    pub kind: String,
    #[serde(default)]
    pub default: String,
    #[serde(default)]
    pub choices: Vec<String>,
    pub required: bool,
}

fn value_text(value: &str) -> bool {
    value.chars().count() <= 2048 && !value.chars().any(char::is_control)
}

impl Parameter {
    fn valid_name(&self) -> bool {
        !self.name.is_empty()
            && self.name.len() <= 32
            && self.name.as_bytes()[0].is_ascii_uppercase()
            && self
                .name
                .bytes()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
    }

    pub fn valid_value(&self, value: &str) -> bool {
        if !value_text(value) {
            return false;
        }
        if value.is_empty() {
            return !self.required;
        }
        match self.kind.as_str() {
            "text" | "secret" => true,
            "integer" => value.parse::<i64>().is_ok(),
            "choice" => self.choices.iter().any(|choice| choice == value),
            "boolean" => matches!(value, "true" | "false"),
            _ => false,
        }
    }

    fn valid(&self) -> bool {
        self.valid_name()
            && short(&self.label, 80)
            && matches!(
                self.kind.as_str(),
                "text" | "secret" | "integer" | "choice" | "boolean"
            )
            && (if self.kind == "choice" {
                !self.choices.is_empty()
                    && self.choices.len() <= 20
                    && self
                        .choices
                        .iter()
                        .all(|value| !value.is_empty() && value_text(value))
                    && self.choices.iter().collect::<HashSet<_>>().len() == self.choices.len()
            } else {
                self.choices.is_empty()
            })
            && if self.kind == "secret" {
                self.default.is_empty()
            } else {
                self.default.is_empty() || self.valid_value(&self.default)
            }
    }
}

impl TaskTemplate {
    pub fn validate(&self) -> Result {
        if !matches!(self.mode.as_str(), "command" | "script")
            || self.body.trim().is_empty()
            || self.body.len() > 64 * 1024
            || self
                .body
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
            || (self.mode == "command" && self.body.contains(['\r', '\n']))
            || self.parameters.len() > 16
            || self.parameters.iter().any(|parameter| !parameter.valid())
            || self
                .parameters
                .iter()
                .map(|p| &p.name)
                .collect::<HashSet<_>>()
                .len()
                != self.parameters.len()
        {
            return Err("invalid".into());
        }
        Ok(())
    }

    pub fn validate_values(&self, values: &HashMap<String, String>) -> Result {
        if values.len() > self.parameters.len()
            || values
                .keys()
                .any(|name| !self.parameters.iter().any(|p| &p.name == name))
        {
            return Err("parameter".into());
        }
        for p in &self.parameters {
            let value = values
                .get(&p.name)
                .map(String::as_str)
                .unwrap_or(&p.default);
            if !p.valid_value(value) {
                return Err("parameter".into());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Detail {
    Targets { members: Vec<String> },
    Template { template: TaskTemplate },
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub rev: i64,
    pub detail: Detail,
}

impl Item {
    pub fn validate(&self) -> Result {
        if Uuid::parse_str(&self.id).is_err()
            || !short(&self.name, 80)
            || !(0..i64::from(i32::MAX)).contains(&self.rev)
        {
            return Err("invalid".into());
        }
        match &self.detail {
            Detail::Targets { members } => {
                if members.is_empty()
                    || members.len() > MAX_TARGETS
                    || members.iter().any(|id| !short(id, 128))
                    || members.iter().collect::<HashSet<_>>().len() != members.len()
                {
                    return Err("invalid".into());
                }
            }
            Detail::Template { template } => template.validate()?,
        }
        Ok(())
    }
}

pub async fn init(db: &sqlx::SqlitePool) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("CREATE TABLE IF NOT EXISTS batch_catalog(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,body BLOB NOT NULL)")
        .execute(db).await?;
    Ok(())
}

pub(crate) fn decode(id: String, body: Vec<u8>) -> Result<Item> {
    let raw = protection::open(&format!("batch-catalog:{id}"), &body).map_err(|_| "storage")?;
    let item: Item = serde_json::from_slice(&raw).map_err(|_| "storage")?;
    if item.id != id {
        return Err("storage".into());
    }
    item.validate()?;
    Ok(item)
}

pub(crate) async fn find(store: &Storage, id: &str) -> Result<Item> {
    let body = sqlx::query_scalar("SELECT body FROM batch_catalog WHERE id=?")
        .bind(id)
        .fetch_optional(&store.db)
        .await
        .map_err(|_| "storage")?
        .ok_or("stale")?;
    decode(id.to_owned(), body)
}

#[tauri::command]
pub async fn batch_catalog_list(s: State<'_, Storage>) -> Result<Vec<Item>> {
    let rows: Vec<(String, Vec<u8>)> =
        sqlx::query_as("SELECT id,body FROM batch_catalog ORDER BY rowid LIMIT ?")
            .bind(LIMIT)
            .fetch_all(&s.db)
            .await
            .map_err(|_| "storage")?;
    rows.into_iter()
        .map(|(id, body)| decode(id, body))
        .collect()
}

#[tauri::command]
pub async fn batch_catalog_put(s: State<'_, Storage>, item: Item) -> Result<Item> {
    put(&s, item).await
}

async fn put(store: &Storage, mut item: Item) -> Result<Item> {
    item.validate()?;
    if let Detail::Targets { members } = &item.detail {
        let profiles = crate::storage::list(store).await?;
        let ids: HashSet<_> = profiles.iter().map(|p| &p.id).collect();
        if members.iter().any(|id| !ids.contains(id)) {
            return Err("stale".into());
        }
    }
    let previous = item.rev;
    item.rev += 1;
    let body = serde_json::to_vec(&item).map_err(|_| "invalid")?;
    let body =
        protection::seal(&format!("batch-catalog:{}", item.id), &body).map_err(|_| "storage")?;
    let changed = if previous == 0 {
        sqlx::query("INSERT OR IGNORE INTO batch_catalog(id,rev,body) SELECT ?,?,? WHERE (SELECT count(*) FROM batch_catalog) < ?")
            .bind(&item.id).bind(item.rev).bind(body).bind(LIMIT).execute(&store.db).await
    } else {
        sqlx::query("UPDATE batch_catalog SET rev=?,body=? WHERE id=? AND rev=?")
            .bind(item.rev).bind(body).bind(&item.id).bind(previous).execute(&store.db).await
    }.map_err(|_| "storage")?.rows_affected();
    if changed != 1 {
        return Err("stale".into());
    }
    Ok(item)
}

#[tauri::command]
pub async fn batch_catalog_delete(s: State<'_, Storage>, id: String, rev: i64) -> Result {
    if sqlx::query("DELETE FROM batch_catalog WHERE id=? AND rev=?")
        .bind(id)
        .bind(rev)
        .execute(&s.db)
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
    fn target_and_template_bounds() {
        let mut item = Item {
            id: Uuid::new_v4().to_string(),
            name: "fixture".into(),
            rev: 0,
            detail: Detail::Targets {
                members: vec!["p1".into(), "p2".into()],
            },
        };
        assert!(item.validate().is_ok());
        item.detail = Detail::Targets {
            members: vec!["p1".into(), "p1".into()],
        };
        assert!(item.validate().is_err());
        let mut template = TaskTemplate {
            mode: "command".into(),
            body: "printf test".into(),
            parameters: vec![Parameter {
                name: "COUNT".into(),
                label: "Count".into(),
                kind: "integer".into(),
                default: "5".into(),
                choices: vec![],
                required: true,
            }],
        };
        assert!(template.validate().is_ok());
        assert!(template.validate_values(&HashMap::new()).is_ok());
        assert!(template
            .validate_values(&HashMap::from([("COUNT".into(), "x".into())]))
            .is_err());
        template.parameters[0].kind = "secret".into();
        assert!(template.validate().is_err());
        template.parameters[0].default.clear();
        assert!(template.validate().is_ok());
        assert!(template.validate_values(&HashMap::new()).is_err());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn saved_target_revision_and_encryption() {
        let d = tempfile::tempdir().unwrap();
        let store = Storage::new(d.path()).await.unwrap();
        let profile = serde_json::json!({"id":"fixture-profile","name":"fixture","host":"fixture.invalid","port":22,"user":"user","auth":"password"});
        sqlx::query("INSERT INTO profiles(id,body) VALUES(?,?)")
            .bind("fixture-profile")
            .bind(profile.to_string())
            .execute(&store.db)
            .await
            .unwrap();
        let item = Item {
            id: Uuid::new_v4().to_string(),
            name: "fixture target set".into(),
            rev: 0,
            detail: Detail::Targets {
                members: vec!["fixture-profile".into()],
            },
        };
        let saved = put(&store, item.clone()).await.unwrap();
        assert!(saved.rev == 1 && find(&store, &item.id).await.unwrap() == saved);
        assert_eq!(put(&store, item).await.err().as_deref(), Some("stale"));
        let body: Vec<u8> = sqlx::query_scalar("SELECT body FROM batch_catalog WHERE id=?")
            .bind(&saved.id)
            .fetch_one(&store.db)
            .await
            .unwrap();
        assert!(!String::from_utf8_lossy(&body).contains("fixture-profile"));
    }
}
