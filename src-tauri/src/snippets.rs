use crate::{session::Result, storage::Storage};
use serde::{Deserialize, Serialize};
use sqlx::{Executor, Sqlite};
use std::collections::HashSet;
use tauri::State;

#[derive(Serialize, Deserialize)]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub body: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub star: bool,
    #[serde(default)]
    pub rank: Option<i64>,
}

pub async fn init(db: &sqlx::SqlitePool) -> sqlx::Result<()> {
    // Serialize schema upgrades across instances sharing the same configuration.
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS snippets(id TEXT PRIMARY KEY,name TEXT NOT NULL,body TEXT NOT NULL,category TEXT NOT NULL DEFAULT '',star INTEGER NOT NULL DEFAULT 0,rank INTEGER)").execute(&mut *tx).await?;
    let columns: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info('snippets')")
        .fetch_all(&mut *tx)
        .await?;
    for (name, statement) in [
        (
            "category",
            "ALTER TABLE snippets ADD COLUMN category TEXT NOT NULL DEFAULT ''",
        ),
        (
            "star",
            "ALTER TABLE snippets ADD COLUMN star INTEGER NOT NULL DEFAULT 0",
        ),
        ("rank", "ALTER TABLE snippets ADD COLUMN rank INTEGER"),
    ] {
        if !columns.iter().any(|column| column == name) {
            sqlx::query(statement).execute(&mut *tx).await?;
        }
    }
    tx.commit().await
}

pub async fn list<'a>(
    executor: impl Executor<'a, Database = Sqlite>,
) -> sqlx::Result<Vec<Snippet>> {
    let rows: Vec<(String, String, String, String, bool, Option<i64>)> =
        sqlx::query_as("SELECT id,name,body,category,star,rank FROM snippets ORDER BY star DESC,rank IS NULL,rank,name COLLATE NOCASE,id")
            .fetch_all(executor).await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, body, category, star, rank)| Snippet {
            id,
            name,
            body,
            category,
            star,
            rank,
        })
        .collect())
}

impl Snippet {
    pub fn valid(&self) -> bool {
        uuid::Uuid::parse_str(&self.id).is_ok()
            && crate::organizer::short(&self.name, 80)
            && self.body.chars().count() <= 8192
            && !self.body.trim().is_empty()
            && !self
                .body
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
            && (self.category.is_empty() || crate::organizer::short(&self.category, 40))
            && self
                .rank
                .is_none_or(|rank| rank >= 0 && rank <= i32::MAX as i64)
    }
}

#[tauri::command]
pub async fn snippets(s: State<'_, Storage>) -> Result<Vec<Snippet>> {
    list(&s.db).await.map_err(|_| "storage".into())
}

#[tauri::command]
pub async fn save_snippet(s: State<'_, Storage>, mut item: Snippet) -> Result {
    item.category = item.category.trim().to_owned();
    if !item.valid() {
        return Err("invalid".into());
    }
    sqlx::query("INSERT INTO snippets(id,name,body,category,star,rank) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,body=excluded.body,category=excluded.category,star=excluded.star")
        .bind(item.id).bind(item.name.trim()).bind(item.body).bind(item.category).bind(item.star).bind(item.rank)
        .execute(&s.db).await.map_err(|_| "storage")?;
    Ok(())
}

// Validate the full permutation and commit ranks together, so a concurrent
// removal or addition cannot leave the list partly reordered.
#[tauri::command]
pub async fn reorder_snippets(s: State<'_, Storage>, ids: Vec<String>) -> Result {
    let mut tx =
        s.db.begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
    let existing: Vec<String> = sqlx::query_scalar("SELECT id FROM snippets")
        .fetch_all(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    let distinct: HashSet<_> = ids.iter().collect();
    if distinct.len() != ids.len() || distinct != existing.iter().collect() {
        return Err("stale".into());
    }
    for (rank, id) in ids.iter().enumerate() {
        sqlx::query("UPDATE snippets SET rank=? WHERE id=?")
            .bind(rank as i64)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    }
    tx.commit().await.map_err(|_| "storage")?;
    Ok(())
}

#[tauri::command]
pub async fn remove_snippet(s: State<'_, Storage>, id: String) -> Result {
    sqlx::query("DELETE FROM snippets WHERE id=?")
        .bind(id)
        .execute(&s.db)
        .await
        .map_err(|_| "storage")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    #[tokio::test]
    async fn t147_concurrent_legacy_upgrade() {
        let folder = tempfile::tempdir().unwrap();
        let db = SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(folder.path().join("legacy.db"))
                    .create_if_missing(true),
            )
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE snippets(id TEXT PRIMARY KEY,name TEXT NOT NULL,body TEXT NOT NULL)",
        )
        .execute(&db)
        .await
        .unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO snippets VALUES(?,?,?)")
            .bind(&id)
            .bind("old")
            .bind("pwd")
            .execute(&db)
            .await
            .unwrap();
        let (a, b) = tokio::join!(init(&db), init(&db));
        a.unwrap();
        b.unwrap();
        let mut rows = list(&db).await.unwrap();
        let mut old = rows.pop().unwrap();
        assert_eq!(old.id, id);
        assert_eq!(old.body, "pwd");
        assert!(!old.star && old.rank.is_none() && old.category.is_empty());
        assert!(old.valid());
        old.name = format!("{}old", " ".repeat(80));
        assert!(!old.valid());
        db.close().await;
    }
}
