use crate::{
    session::Result,
    storage::{Profile, SecretOp, Storage},
};
use serde::Serialize;
use sqlx::SqlitePool;
use tauri::State;

pub async fn init(db: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS removed_profile (id TEXT PRIMARY KEY, body TEXT NOT NULL, source TEXT, batch TEXT, removed INTEGER NOT NULL)").execute(db).await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS session_template (id TEXT PRIMARY KEY, name TEXT UNIQUE, folder TEXT UNIQUE, body TEXT NOT NULL)").execute(db).await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS connection_stat (id TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, recent INTEGER NOT NULL DEFAULT 0, failure TEXT NOT NULL DEFAULT '')").execute(db).await?;
    Ok(())
}

pub async fn recycle(s: &Storage, id: &str, expected: Option<&Profile>) -> Result {
    let mut tx =
        s.db.begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
    let row: String = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
        .bind(id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| "stale")?;
    let mut profile: Profile = serde_json::from_str(&row).map_err(|_| "storage")?;
    if expected.is_some_and(|v| v != &profile) {
        return Err("stale".into());
    }
    let original = profile.clone();
    profile.remember = false;
    if let Some(proxy) = &mut profile.proxy {
        proxy.remember = false;
    }
    let data = serde_json::to_string(&profile).map_err(|_| "storage")?;
    sqlx::query("INSERT INTO removed_profile (id,body,source,batch,removed) SELECT p.id,?,i.source,i.batch,unixepoch() FROM profiles p LEFT JOIN import_items i ON i.target=p.id WHERE p.id=?")
    .bind(data).bind(id).execute(&mut *tx).await.map_err(|_|"conflict")?;
    sqlx::query("DELETE FROM profiles WHERE id=?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    sqlx::query("DELETE FROM import_items WHERE target=?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    s.vault(&original, SecretOp::Delete).await?;
    s.proxy_vault(&original, SecretOp::Delete).await?;
    tx.commit().await.map_err(|_| "storage".into())
}
#[derive(Serialize)]
pub struct Deleted {
    profile: Profile,
    removed: i64,
}
#[tauri::command]
pub async fn trash(s: State<'_, Storage>) -> Result<Vec<Deleted>> {
    let data: Vec<(String, i64)> =
        sqlx::query_as("SELECT body,removed FROM removed_profile ORDER BY removed DESC,rowid DESC")
            .fetch_all(&s.db)
            .await
            .map_err(|_| "storage")?;
    data.into_iter()
        .map(|(raw, removed)| {
            Ok(Deleted {
                profile: serde_json::from_str(&raw).map_err(|_| "storage")?,
                removed,
            })
        })
        .collect()
}
#[tauri::command]
pub async fn recover_profile(s: State<'_, Storage>, id: String, purge: bool) -> Result {
    recover(&s, &id, purge).await
}
async fn recover(s: &Storage, id: &str, purge: bool) -> Result {
    let mut tx =
        s.db.begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
    if !purge {
        let (body, source, batch): (String, Option<String>, Option<String>) =
            sqlx::query_as("SELECT body,source,batch FROM removed_profile WHERE id=?")
                .bind(id)
                .fetch_one(&mut *tx)
                .await
                .map_err(|_| "stale")?;
        sqlx::query("INSERT INTO profiles(id,body,rev) VALUES(?,?,2)")
            .bind(id)
            .bind(body)
            .execute(&mut *tx)
            .await
            .map_err(|_| "conflict")?;
        if let (Some(source), Some(batch)) = (source, batch) {
            sqlx::query("INSERT INTO import_items(source,batch,target) VALUES(?,?,?)")
                .bind(source)
                .bind(batch)
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(|_| "conflict")?;
        }
    }
    let result = sqlx::query("DELETE FROM removed_profile WHERE id=?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    if result.rows_affected() != 1 {
        return Err("stale".into());
    }
    tx.commit().await.map_err(|_| "storage".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn t89_recover_and_conflict() {
        let root = tempfile::tempdir().unwrap();
        let s = Storage::new(root.path()).await.unwrap();
        let body = serde_json::json!({"id":"a","name":"node","user":"demo","port":22,"host":"test.invalid","auth":"password","group":"a/b","meta":{"env":"测试"}});
        sqlx::query("INSERT INTO profiles(id,body) VALUES('a',?)")
            .bind(body.to_string())
            .execute(&s.db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO import_items VALUES('uuid:one','batch','a')")
            .execute(&s.db)
            .await
            .unwrap();
        let before = crate::storage::list(&s).await.unwrap();
        recycle(&s, "a", Some(&before[0])).await.unwrap();
        assert!(crate::storage::list(&s).await.unwrap().is_empty());
        sqlx::query("INSERT INTO import_items VALUES('uuid:one','next','other')")
            .execute(&s.db)
            .await
            .unwrap();
        assert!(recover(&s, "a", false).await.is_err());
        assert!(crate::storage::list(&s).await.unwrap().is_empty());
        sqlx::query("DELETE FROM import_items WHERE target='other'")
            .execute(&s.db)
            .await
            .unwrap();
        recover(&s, "a", false).await.unwrap();
        assert!(before == crate::storage::list(&s).await.unwrap());
        recycle(&s, "a", None).await.unwrap();
        recover(&s, "a", true).await.unwrap();
        assert!(recover(&s, "a", false).await.is_err());
    }
}
#[derive(serde::Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Preset {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) group: String,
    pub(crate) user: String,
    pub(crate) port: u16,
    pub(crate) env: String,
    pub(crate) tags: String,
    pub(crate) owner: String,
}
impl Preset {
    pub(crate) fn valid(&self) -> bool {
        use crate::organizer::short;
        uuid::Uuid::parse_str(&self.id).is_ok()
            && short(&self.name, 60)
            && self.port > 0
            && matches!(self.env.as_str(), "" | "生产" | "测试" | "开发")
            && [
                (&self.group, 160),
                (&self.user, 128),
                (&self.owner, 80),
                (&self.tags, 160),
            ]
            .iter()
            .all(|(v, n)| v.is_empty() || short(v, *n))
    }
}

#[tauri::command]
pub async fn session_templates(
    s: State<'_, Storage>,
    save: Option<Preset>,
    remove: Option<String>,
) -> Result<Vec<Preset>> {
    if let Some(t) = save {
        if !t.valid() {
            return Err("invalid".into());
        }
        let body = serde_json::to_string(&t).map_err(|_| "invalid")?;
        sqlx::query("INSERT INTO session_template(id,name,folder,body) VALUES(?,?,NULLIF(?,''),?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,folder=excluded.folder,body=excluded.body")
   .bind(t.id).bind(t.name).bind(t.group).bind(body).execute(&s.db).await.map_err(|_|"duplicate")?;
    } else if let Some(id) = remove {
        sqlx::query("DELETE FROM session_template WHERE id=?")
            .bind(id)
            .execute(&s.db)
            .await
            .map_err(|_| "storage")?;
    }
    let rows: Vec<String> = sqlx::query_scalar("SELECT body FROM session_template ORDER BY name")
        .fetch_all(&s.db)
        .await
        .map_err(|_| "storage")?;
    rows.into_iter()
        .map(|r| serde_json::from_str(&r).map_err(|_| "storage".into()))
        .collect()
}

#[derive(Serialize)]
pub struct Stat {
    id: String,
    count: i64,
    recent: i64,
    failure: String,
}
#[tauri::command]
pub async fn connection_stats(
    s: State<'_, Storage>,
    id: Option<String>,
    failure: Option<String>,
) -> Result<Vec<Stat>> {
    if let Some(id) = id.as_ref() {
        let reason = failure.as_deref().unwrap_or("");
        if reason.len() > 40 || !reason.chars().all(|c| c.is_ascii_alphabetic()) {
            return Err("invalid".into());
        }
        sqlx::query("INSERT INTO connection_stat(id,count,recent,failure) SELECT ?,?,CASE WHEN ? THEN unixepoch() ELSE 0 END,? WHERE EXISTS(SELECT 1 FROM profiles WHERE id=?) ON CONFLICT(id) DO UPDATE SET count=count+excluded.count,recent=max(recent,excluded.recent),failure=excluded.failure")
    .bind(id).bind(reason.is_empty()).bind(reason.is_empty()).bind(reason).bind(id).execute(&s.db).await.map_err(|_|"storage")?;
    }
    let rows:Vec<(String,i64,i64,String)>=sqlx::query_as("SELECT id,count,recent,failure FROM connection_stat WHERE (? IS NULL OR id=?) AND id IN(SELECT id FROM profiles)").bind(&id).bind(&id).fetch_all(&s.db).await.map_err(|_|"storage")?;
    Ok(rows
        .into_iter()
        .map(|(id, count, recent, failure)| Stat {
            id,
            count,
            recent,
            failure,
        })
        .collect())
}
#[tauri::command]
pub async fn check_connection(s: State<'_, Storage>, expected: Profile) -> Result<bool> {
    let p = crate::storage::list(&s)
        .await?
        .into_iter()
        .find(|v| v == &expected)
        .ok_or("stale")?;
    if p.is_blocked() || p.proxy.is_some() || !p.jump_id.is_empty() {
        return Err("proxy".into());
    }
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        tokio::net::TcpStream::connect((p.host.as_str(), p.port)),
    )
    .await;
    Ok(matches!(result, Ok(Ok(_))))
}
