use crate::{
    protection,
    recovery::saved_scope,
    session::{Id, Result, Sessions},
    storage::Storage,
};
use serde::Serialize;
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

const EXPIRED: &str = "DELETE FROM scroll_chunks WHERE created <= unixepoch()-86400";
pub async fn prune_periodically(db: SqlitePool) {
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
        if db.is_closed() {
            return;
        }
        let _ = sqlx::query(EXPIRED).execute(&db).await;
    }
}
pub async fn init(db: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS scroll_chunks(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT NOT NULL,nonce TEXT NOT NULL,body BLOB NOT NULL CHECK(length(body)<=65536),created INTEGER NOT NULL DEFAULT(unixepoch()))").execute(db).await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS scroll_profile ON scroll_chunks(scope,id)")
        .execute(db)
        .await?;
    sqlx::query(EXPIRED).execute(db).await?;
    Ok(())
}
#[derive(Default, Serialize)]
pub struct Page {
    before: Option<i64>,
    text: String,
}
async fn append(db: &SqlitePool, key: &str, text: &str) -> sqlx::Result<()> {
    let nonce = Uuid::new_v4().to_string();
    let blob = protection::seal(&format!("scroll:{key}:{nonce}"), text.as_bytes())?;
    let mut tx = db.begin().await?;
    sqlx::query("INSERT INTO scroll_chunks(scope,nonce,body) VALUES(?,?,?)")
        .bind(key)
        .bind(nonce)
        .bind(blob)
        .execute(&mut *tx)
        .await?;
    sqlx::query(EXPIRED).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM scroll_chunks WHERE scope=?1 AND id<=(SELECT id FROM scroll_chunks WHERE scope=?1 ORDER BY id DESC LIMIT 1 OFFSET 128)").bind(key).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM scroll_chunks WHERE id<=(SELECT id FROM scroll_chunks ORDER BY id DESC LIMIT 1 OFFSET 1024)").execute(&mut *tx).await?;
    tx.commit().await
}
async fn page(db: &SqlitePool, key: &str, before: Option<i64>) -> Result<Page> {
    sqlx::query(EXPIRED)
        .execute(db)
        .await
        .map_err(|_| "storage")?;
    let mut rows: Vec<(i64, String, Vec<u8>)> = sqlx::query_as(
        "SELECT id,nonce,body FROM scroll_chunks WHERE scope=? AND id<? ORDER BY id DESC LIMIT 5",
    )
    .bind(key)
    .bind(before.unwrap_or(i64::MAX))
    .fetch_all(db)
    .await
    .map_err(|_| "storage")?;
    let mut result = Page::default();
    if rows.len() == 5 {
        rows.pop();
        result.before = rows.last().map(|v| v.0);
    }
    for (_, nonce, blob) in rows.into_iter().rev() {
        let data =
            protection::open(&format!("scroll:{key}:{nonce}"), &blob).map_err(|_| "corrupt")?;
        result
            .text
            .push_str(std::str::from_utf8(&data).map_err(|_| "corrupt")?);
    }
    Ok(result)
}
#[tauri::command]
pub async fn scroll_history(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    op: String,
    text: Option<String>,
    before: Option<i64>,
) -> Result<Page> {
    let files = s.files(&id)?;
    let mut enabled = files.scroll.lock().await;
    if op == "stop" {
        *enabled = None;
        return Ok(Page::default());
    }
    let key = saved_scope(&files, &db).await?;
    match op.as_str() {
        "start" => *enabled = Some(key),
        "append" if enabled.as_ref() == Some(&key) => {
            let value = text
                .filter(|v| !v.is_empty() && v.len() <= 60000)
                .ok_or("size")?;
            append(&db.db, &key, &value).await.map_err(|_| "storage")?;
        }
        "read" => return page(&db.db, &key, before).await,
        "clear" if enabled.is_none() => {
            sqlx::query("DELETE FROM scroll_chunks WHERE scope=?")
                .bind(key)
                .execute(&db.db)
                .await
                .map_err(|_| "storage")?;
        }
        _ => return Err("denied".into()),
    }
    Ok(Page::default())
}
#[cfg(all(windows, test))]
#[tokio::test]
async fn t115_limits() {
    let db = SqlitePool::connect("sqlite::memory:").await.unwrap();
    init(&db).await.unwrap();
    sqlx::query("INSERT INTO scroll_chunks(scope,nonce,body,created) VALUES('stale','x',X'00',0)")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("WITH RECURSIVE n(i) AS(SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1100) INSERT INTO scroll_chunks(scope,nonce,body) SELECT 'b','x',X'00' FROM n").execute(&db).await.unwrap();
    for i in 0..130 {
        append(&db, "a", &format!("{i} ")).await.unwrap();
    }
    let count: (i64, i64, i64) =
        sqlx::query_as("SELECT COUNT(*),SUM(scope='a'),SUM(scope='stale') FROM scroll_chunks")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(count, (1024, 128, 0));
    let latest = page(&db, "a", None).await.unwrap();
    assert_eq!(latest.text, "126 127 128 129 ");
    assert_eq!(
        page(&db, "a", latest.before).await.unwrap().text,
        "122 123 124 125 "
    );
    assert!(page(&db, "b", None).await.is_err());
    sqlx::query("UPDATE scroll_chunks SET scope='c' WHERE scope='a'")
        .execute(&db)
        .await
        .unwrap();
    assert!(page(&db, "c", None).await.is_err());
}
