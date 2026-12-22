use crate::{session::Result, storage::Storage};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{Manager, State};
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        completions: Vec<PluginCompletion>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        tools: Vec<PluginTool>,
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
    pub(crate) contains: String,
    pub(crate) level: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PluginCompletion {
    pub(crate) text: String,
    pub(crate) help: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PluginTool {
    pub(crate) name: String,
    pub(crate) command: String,
    pub(crate) help: String,
}
fn plugin_command(value: &str) -> bool {
    short(value, 512) && crate::redaction::text(value).1 == 0
}
fn plugin_version(value: &str) -> bool {
    let parts = value.split('.').collect::<Vec<_>>();
    parts.len() == 3
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.len() <= 5
                && p.bytes().all(|b| b.is_ascii_digit())
                && p.parse::<u16>().is_ok()
        })
}
pub(crate) fn extended(item: &Item) -> bool {
    matches!(
        &item.detail,
        Detail::Plugin {
            version: Some(_),
            ..
        }
    )
}
pub(crate) async fn enrich_extensions(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    items: &mut Vec<Item>,
) -> Result {
    let rows: Vec<String> = sqlx::query_scalar("SELECT body FROM plugin_extensions ORDER BY rowid")
        .fetch_all(&mut **tx)
        .await
        .map_err(|_| "storage")?;
    for body in rows {
        let mut item: Item = serde_json::from_str(&body).map_err(|_| "storage")?;
        if let Detail::Plugin { enabled, .. } = &mut item.detail {
            *enabled = false;
        }
        items.push(item);
    }
    Ok(())
}
fn plugin_counts(detail: &Detail) -> (usize, usize, usize) {
    match detail {
        Detail::Plugin {
            enabled: true,
            rules,
            completions,
            tools,
            ..
        } => (rules.len(), completions.len(), tools.len()),
        _ => (0, 0, 0),
    }
}
pub fn short(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max && !value.chars().any(char::is_control)
}
pub(crate) fn valid_layout(detail: &Detail, limit: usize) -> bool {
    let Detail::Layout {
        tabs,
        active,
        split,
        axis,
        ratio,
        secondary,
    } = detail
    else {
        return false;
    };
    tabs.len() <= limit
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
            Detail::Plugin {
                rules,
                version,
                completions,
                tools,
                ..
            } => {
                (!rules.is_empty() || !completions.is_empty() || !tools.is_empty())
                    && rules.len() <= 32
                    && completions.len() <= 32
                    && tools.len() <= 16
                    && version.as_ref().is_none_or(|v| plugin_version(v))
                    && (version.is_some() || completions.is_empty() && tools.is_empty())
                    && rules.iter().all(|r| {
                        short(&r.contains, 80)
                            && crate::redaction::text(&r.contains).1 == 0
                            && matches!(r.level.as_str(), "错误" | "警告" | "成功")
                    })
                    && completions.iter().all(|c| {
                        plugin_command(&c.text)
                            && short(&c.help, 160)
                            && crate::redaction::text(&c.help).1 == 0
                    })
                    && tools.iter().all(|t| {
                        short(&t.name, 80)
                            && plugin_command(&t.command)
                            && short(&t.help, 160)
                            && crate::redaction::text(&t.help).1 == 0
                    })
            }
            Detail::Layout { .. } => valid_layout(&self.detail, 256),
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
    sqlx::query("CREATE TABLE IF NOT EXISTS plugin_extensions(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,body TEXT NOT NULL)").execute(db).await?;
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
    let mut tx = db.begin().await.map_err(|_| "storage")?;
    let values = list_tx(&mut tx).await?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(values)
}
async fn list_tx(tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>) -> Result<Vec<Item>> {
    let mut items = Vec::new();
    // New manifests use a separate table. 1.4 can still deserialize every
    // organizer row after an application rollback.
    for table in ["organizer", "plugin_extensions"] {
        let rows: Vec<String> =
            sqlx::query_scalar(&format!("SELECT body FROM {table} ORDER BY rowid"))
                .fetch_all(&mut **tx)
                .await
                .map_err(|_| "storage")?;
        for body in rows {
            items.push(serde_json::from_str(&body).map_err(|_| "storage")?);
        }
    }
    Ok(items)
}
#[tauri::command]
pub async fn ops_list(s: State<'_, Storage>) -> Result<Vec<Item>> {
    list(&s.db).await
}
#[tauri::command]
pub async fn ops_put(app: tauri::AppHandle, s: State<'_, Storage>, mut item: Item) -> Result {
    item.validate()?;
    let mut tx =
        s.db.begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
    let items = list_tx(&mut tx).await?;
    let old = items.iter().find(|v| v.id == item.id);
    if old.map(|v| v.rev).unwrap_or(0) != item.rev
        || old.is_none() && item.rev != 0
        || old.is_some() && item.rev == 0
    {
        return Err("stale".into());
    }
    let plugin = matches!(&item.detail, Detail::Plugin { .. })
        || old.is_some_and(|v| matches!(&v.detail, Detail::Plugin { .. }));
    if plugin {
        let mut count = plugin_counts(&item.detail);
        for other in items.iter().filter(|v| v.id != item.id) {
            let c = plugin_counts(&other.detail);
            count.0 += c.0;
            count.1 += c.1;
            count.2 += c.2;
        }
        if count.0 > 128 || count.1 > 256 || count.2 > 64 {
            return Err("pluginLimit".into());
        }
    }
    let table = if extended(&item) {
        "plugin_extensions"
    } else {
        "organizer"
    };
    let former = old.map(|v| {
        if extended(v) {
            "plugin_extensions"
        } else {
            "organizer"
        }
    });
    let previous = item.rev;
    item.rev += 1;
    let body = serde_json::to_string(&item).map_err(|_| "invalid")?;
    if let Some(former) = former.filter(|v| *v != table) {
        sqlx::query(&format!("DELETE FROM {former} WHERE id=? AND rev=?"))
            .bind(&item.id)
            .bind(previous)
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    }
    let changed = if former == Some(table) {
        sqlx::query(&format!(
            "UPDATE {table} SET body=?,rev=? WHERE id=? AND rev=?"
        ))
        .bind(body)
        .bind(item.rev)
        .bind(&item.id)
        .bind(previous)
        .execute(&mut *tx)
        .await
    } else {
        sqlx::query(&format!(
            "INSERT OR IGNORE INTO {table}(body,rev,id) VALUES(?,?,?)"
        ))
        .bind(body)
        .bind(item.rev)
        .bind(&item.id)
        .execute(&mut *tx)
        .await
    }
    .map_err(|_| "storage")?
    .rows_affected();
    if changed != 1 {
        return Err("stale".into());
    }
    tx.commit().await.map_err(|_| "storage")?;
    if plugin {
        if let Some(logs) = app.try_state::<crate::log_center::LogCenter>() {
            let _ = logs.update_rules(&s).await;
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn ops_delete(
    app: tauri::AppHandle,
    s: State<'_, Storage>,
    id: String,
    rev: i64,
) -> Result {
    let mut tx =
        s.db.begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
    let mut changed = 0;
    for table in ["organizer", "plugin_extensions"] {
        changed += sqlx::query(&format!("DELETE FROM {table} WHERE id=? AND rev=?"))
            .bind(&id)
            .bind(rev)
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?
            .rows_affected();
    }
    if changed != 1 {
        return Err("stale".into());
    }
    tx.commit().await.map_err(|_| "storage")?;
    if let Some(logs) = app.try_state::<crate::log_center::LogCenter>() {
        let _ = logs.update_rules(&s).await;
    }
    Ok(())
}
