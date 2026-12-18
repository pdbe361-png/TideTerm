use crate::{session::Result, storage::Storage};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub rev: i64,
    pub detail: Detail,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Detail {
    Plugin {
        rules: Vec<Rule>,
        enabled: bool,
    },
    Layout {
        tabs: Vec<String>,
        active: usize,
        split: Vec<usize>,
        axis: String,
        ratio: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        secondary: Option<u8>,
    },
    Project {
        members: Vec<String>,
    },
    Script {
        body: String,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    contains: String,
    level: String,
}
pub fn short(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max && !value.chars().any(char::is_control)
}
impl Item {
    pub fn validate(&self) -> Result {
        if Uuid::parse_str(&self.id).is_err()
            || !short(&self.name, 80)
            || self.rev < 0
            || self.rev > i64::from(i32::MAX)
        {
            return Err("invalid".into());
        }
        let valid = match &self.detail {
            Detail::Plugin { rules, .. } => {
                !rules.is_empty()
                    && rules.len() <= 32
                    && rules.iter().all(|r| {
                        short(&r.contains, 80)
                            && matches!(r.level.as_str(), "错误" | "警告" | "成功")
                    })
            }
            Detail::Layout {
                tabs,
                active,
                split,
                axis,
                ratio,
                secondary,
            } => {
                tabs.len() <= 256
                    && *active < tabs.len()
                    && (25..=75).contains(ratio)
                    && secondary.is_none_or(|n| (25..=75).contains(&n))
                    && matches!(axis.as_str(), "vertical" | "horizontal")
                    && (split.is_empty()
                        || (2..=4).contains(&split.len())
                            && split
                                .iter()
                                .enumerate()
                                .all(|(i, n)| !split[..i].contains(n))
                            && split.contains(active)
                            && split.iter().all(|i| *i < tabs.len()))
                    && tabs.iter().all(|key| {
                        matches!(key.as_str(), "cmd" | "wsl" | "powershell" | "echo")
                            || key.strip_prefix("ssh:").is_some_and(|v| short(v, 128))
                            || key.strip_prefix("ssh-ro:").is_some_and(|v| short(v, 128))
                    })
            }
            Detail::Script { body } => {
                !body.trim().is_empty()
                    && body.chars().count() <= 32768
                    && !body
                        .chars()
                        .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
            }
            Detail::Project { members } => {
                members.len() <= 5000 && members.iter().all(|m| short(m, 128))
            }
        };
        if !valid {
            return Err("invalid".into());
        }
        Ok(())
    }
}
pub async fn init(db: &SqlitePool) -> std::result::Result<(), sqlx::Error> {
    sqlx::query("CREATE TABLE IF NOT EXISTS organizer(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL)").execute(db).await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS startup(id INTEGER PRIMARY KEY CHECK(id=1), workspace TEXT NOT NULL REFERENCES organizer(id) ON DELETE CASCADE)").execute(db).await?;
    Ok(())
}
#[tauri::command]
pub async fn startup_workspace(s: State<'_, Storage>, select: Option<String>) -> Result<String> {
    if let Some(id) = select {
        if id.is_empty() {
            sqlx::query("DELETE FROM startup")
                .execute(&s.db)
                .await
                .map_err(|_| "storage")?;
        } else {
            if !list(&s.db)
                .await?
                .iter()
                .any(|i| i.id == id && matches!(i.detail, Detail::Layout { .. }))
            {
                return Err("stale".into());
            }
            sqlx::query("INSERT INTO startup(id,workspace) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET workspace=excluded.workspace").bind(id).execute(&s.db).await.map_err(|_|"storage")?;
        }
    }
    Ok(
        sqlx::query_scalar("SELECT workspace FROM startup WHERE id=1")
            .fetch_optional(&s.db)
            .await
            .map_err(|_| "storage")?
            .unwrap_or_default(),
    )
}
pub async fn list(db: &SqlitePool) -> Result<Vec<Item>> {
    let rows: Vec<String> = sqlx::query_scalar("SELECT body FROM organizer ORDER BY rowid")
        .fetch_all(db)
        .await
        .map_err(|_| "storage")?;
    rows.into_iter()
        .map(|s| serde_json::from_str(&s).map_err(|_| "storage".to_owned()))
        .collect()
}
#[tauri::command]
pub async fn ops_list(s: State<'_, Storage>) -> Result<Vec<Item>> {
    list(&s.db).await
}
#[tauri::command]
pub async fn ops_put(s: State<'_, Storage>, mut item: Item) -> Result {
    item.validate()?;
    let prev = item.rev;
    item.rev += 1;
    let json = serde_json::to_string(&item).map_err(|_| "invalid")?;
    let q = if prev == 0 {
        sqlx::query("INSERT OR IGNORE INTO organizer(body,rev,id) VALUES(?,?,?)")
            .bind(json)
            .bind(item.rev)
            .bind(item.id)
    } else {
        sqlx::query("UPDATE organizer SET body=?,rev=? WHERE id=? AND rev=?")
            .bind(json)
            .bind(item.rev)
            .bind(item.id)
            .bind(prev)
    };
    if q.execute(&s.db)
        .await
        .map_err(|_| "storage")?
        .rows_affected()
        != 1
    {
        return Err("stale".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn ops_delete(s: State<'_, Storage>, id: String, rev: i64) -> Result {
    if sqlx::query("DELETE FROM organizer WHERE id=? AND rev=?")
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
