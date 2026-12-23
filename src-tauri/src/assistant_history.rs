//! Local AI conversations. Titles, associations and messages are protected
//! with current-user DPAPI; only identifiers, revisions and times are indexed.
use crate::{
    assistant_profiles, lock::Security, protection, redaction, session::Result, storage::Storage,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Executor, Sqlite, SqlitePool, Transaction};
use tauri::State;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zeroize::Zeroizing;

const MAX_CONVERSATIONS: i64 = 200;
const MAX_MESSAGES: usize = 80;
const MAX_BODY: usize = 1024 * 1024;
const MAX_TOTAL: i64 = 32 * 1024 * 1024;

pub async fn init(db: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS ai_conversations(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,updated INTEGER NOT NULL,summary BLOB NOT NULL,body BLOB NOT NULL)").execute(db).await?;
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS ai_conversations_updated ON ai_conversations(updated DESC,id)",
    )
    .execute(db)
    .await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS ai_history_preferences(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL)").execute(db).await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS ai_history_recent(id INTEGER PRIMARY KEY CHECK(id=1),conversation TEXT NOT NULL)").execute(db).await?;
    Ok(())
}
fn valid_id(id: &str) -> bool {
    id.len() == 36 && Uuid::parse_str(id).is_ok()
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Scope {
    General,
    Session { id: String },
    Project { id: String },
}
impl Scope {
    fn valid(&self) -> bool {
        match self {
            Self::General => true,
            Self::Session { id } | Self::Project { id } => valid_id(id),
        }
    }
}
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Intent {
    pub id: String,
    pub revision: i64,
    pub scope: Scope,
}
impl Intent {
    fn valid(&self) -> bool {
        valid_id(&self.id) && self.revision >= 0 && self.scope.valid()
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Message {
    role: String,
    content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    service: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Body {
    title: String,
    scope: Scope,
    messages: Vec<Message>,
}
impl Body {
    fn valid(&self) -> bool {
        self.scope.valid()
            && self.title.chars().count() <= 100
            && !self.title.trim().is_empty()
            && !self.title.chars().any(char::is_control)
            && !self.messages.is_empty()
            && self.messages.len() <= MAX_MESSAGES
            && self.messages.len().is_multiple_of(2)
            && self.messages.iter().enumerate().all(|(index, message)| {
                message.content.len() <= MAX_BODY
                    && !message.content.trim().is_empty()
                    && if index % 2 == 0 {
                        message.role == "user"
                            && message.service.is_none()
                            && message.model.is_none()
                    } else {
                        message.role == "assistant"
                            && message
                                .service
                                .as_deref()
                                .is_some_and(assistant_profiles::valid_id)
                            && message
                                .model
                                .as_deref()
                                .is_some_and(|model| crate::assistant::valid_model(model, false))
                    }
            })
    }
    fn summary(&self) -> Header {
        Header {
            title: self.title.clone(),
            scope: self.scope.clone(),
            count: self.messages.len(),
            model: self
                .messages
                .last()
                .and_then(|message| message.model.clone()),
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Header {
    title: String,
    scope: Scope,
    count: usize,
    model: Option<String>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub revision: i64,
    updated: i64,
    #[serde(flatten)]
    header: Header,
}
#[derive(Serialize)]
pub struct Conversation {
    summary: Summary,
    messages: Vec<Message>,
}
#[derive(Serialize)]
pub struct Conversations {
    items: Vec<Summary>,
    unavailable: usize,
    total: i64,
    stamp: String,
}
type Row = (String, i64, i64, Vec<u8>, Vec<u8>);
type HeaderRow = (String, i64, i64, Vec<u8>);
fn list_stamp<'a>(total: i64, rows: impl IntoIterator<Item = (&'a str, i64, i64)>) -> String {
    let mut digest = Sha256::new();
    digest.update(total.to_le_bytes());
    for (id, revision, updated) in rows {
        digest.update(id.as_bytes());
        digest.update(revision.to_le_bytes());
        digest.update(updated.to_le_bytes());
    }
    format!("{:x}", digest.finalize())
}

fn domain(id: &str, revision: i64, part: &str) -> String {
    format!("ai-conversation-v1/{id}/{revision}/{part}")
}
fn decode<T: serde::de::DeserializeOwned>(
    id: &str,
    rev: i64,
    part: &str,
    data: &[u8],
    limit: usize,
) -> Result<T> {
    if !valid_id(id) || rev <= 0 || data.len() > limit + 8192 {
        return Err("historyUnreadable".into());
    }
    let clear = Zeroizing::new(
        protection::open(&domain(id, rev, part), data).map_err(|_| "historyUnreadable")?,
    );
    if clear.len() > limit {
        return Err("historyUnreadable".into());
    }
    serde_json::from_slice(&clear).map_err(|_| "historyUnreadable".into())
}
fn encode<T: Serialize>(
    id: &str,
    rev: i64,
    part: &str,
    value: &T,
    limit: usize,
) -> Result<Vec<u8>> {
    let clear = Zeroizing::new(serde_json::to_vec(value).map_err(|_| "storage")?);
    if clear.len() > limit {
        return Err("historyLimit".into());
    }
    protection::seal(&domain(id, rev, part), &clear).map_err(|_| "storage".into())
}
fn header(row: HeaderRow) -> Result<Summary> {
    let (id, revision, updated, data) = row;
    let header: Header = decode(&id, revision, "summary", &data, 4096)?;
    if !header.scope.valid()
        || header.count == 0
        || header.count > MAX_MESSAGES
        || !header.count.is_multiple_of(2)
        || header.title.trim().is_empty()
        || header.title.chars().count() > 100
        || header.title.chars().any(char::is_control)
    {
        return Err("historyUnreadable".into());
    }
    Ok(Summary {
        id,
        revision,
        updated,
        header,
    })
}
fn unpack(row: Row) -> Result<(Summary, Body, i64)> {
    let (id, rev, updated, summary, encrypted) = row;
    let size = (summary.len() + encrypted.len()) as i64;
    let body: Body = decode(&id, rev, "body", &encrypted, MAX_BODY)?;
    let summary = header((id, rev, updated, summary))?;
    if !body.valid() || body.summary() != summary.header {
        return Err("historyUnreadable".into());
    }
    Ok((summary, body, size))
}
async fn row<'e>(db: impl Executor<'e, Database = Sqlite>, id: &str) -> Result<Option<Row>> {
    sqlx::query_as("SELECT id,rev,updated,summary,body FROM ai_conversations WHERE id=?")
        .bind(id)
        .fetch_optional(db)
        .await
        .map_err(|_| "storage".into())
}
async fn enabled<'e>(db: impl Executor<'e, Database = Sqlite>) -> Result<bool> {
    let value: Option<i64> =
        sqlx::query_scalar("SELECT enabled FROM ai_history_preferences WHERE id=1")
            .fetch_optional(db)
            .await
            .map_err(|_| "storage")?;
    Ok(value.unwrap_or(1) == 1)
}
#[tauri::command]
pub async fn ai_history_policy(
    db: State<'_, Storage>,
    security: State<'_, Security>,
    record: Option<bool>,
) -> Result<bool> {
    if security.locked() {
        return Err("locked".into());
    }
    if let Some(record) = record {
        sqlx::query("INSERT INTO ai_history_preferences VALUES(1,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled")
            .bind(i64::from(record)).execute(&db.db).await.map_err(|_| "storage")?;
    }
    enabled(&db.db).await
}

#[tauri::command]
pub async fn ai_history_recent(
    db: State<'_, Storage>,
    security: State<'_, Security>,
    select: Option<String>,
) -> Result<Option<String>> {
    if security.locked() {
        return Err("locked".into());
    }
    if let Some(id) = select {
        let mut tx = db
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
        if id.is_empty() {
            sqlx::query("DELETE FROM ai_history_recent")
                .execute(&mut *tx)
                .await
                .map_err(|_| "storage")?;
        } else {
            if !valid_id(&id) {
                return Err("invalid".into());
            }
            let found: i64 =
                sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM ai_conversations WHERE id=?)")
                    .bind(&id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(|_| "storage")?;
            if found != 1 {
                return Err("stale".into());
            }
            sqlx::query("INSERT INTO ai_history_recent VALUES(1,?) ON CONFLICT(id) DO UPDATE SET conversation=excluded.conversation")
                .bind(id).execute(&mut *tx).await.map_err(|_| "storage")?;
        }
        if security.locked() {
            return Err("locked".into());
        }
        tx.commit().await.map_err(|_| "storage")?;
    }
    sqlx::query_scalar("SELECT r.conversation FROM ai_history_recent r INNER JOIN ai_conversations c ON c.id=r.conversation WHERE r.id=1")
        .fetch_optional(&db.db).await.map_err(|_| "storage".into())
}

pub async fn prepare(db: &Storage, intent: &Intent) -> Result {
    if !intent.valid() {
        return Err("invalid".into());
    }
    if !enabled(&db.db).await? {
        return Err("historyDisabled".into());
    }
    match row(&db.db, &intent.id).await? {
        None if intent.revision == 0 => Ok(()),
        Some(row) if intent.revision == row.1 => {
            let (summary, _, _) = unpack(row)?;
            if summary.header.scope == intent.scope {
                Ok(())
            } else {
                Err("stale".into())
            }
        }
        _ => Err("stale".into()),
    }
}
fn title(question: &str) -> String {
    let first = question
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("新对话");
    let safe = first.split_whitespace().collect::<Vec<_>>().join(" ");
    let cleaned = redaction::text(&safe).0;
    let value: String = cleaned
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    if value.trim().is_empty() {
        "新对话".into()
    } else {
        value
    }
}
async fn store(
    tx: &mut Transaction<'_, Sqlite>,
    security: &Security,
    id: &str,
    previous_revision: i64,
    previous_size: i64,
    body: Body,
) -> Result<Summary> {
    if !body.valid() {
        return Err(if body.messages.len() > MAX_MESSAGES {
            "historyLimit"
        } else {
            "invalid"
        }
        .into());
    }
    let revision = previous_revision.checked_add(1).ok_or("stale")?;
    let updated = crate::deploy_catalog::now() as i64;
    let head = body.summary();
    let summary = encode(id, revision, "summary", &head, 4096)?;
    let encrypted = encode(id, revision, "body", &body, MAX_BODY)?;
    let (total, count): (i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(length(body)+length(summary)),0),COUNT(*) FROM ai_conversations",
    )
    .fetch_one(&mut **tx)
    .await
    .map_err(|_| "storage")?;
    if previous_revision == 0 && count >= MAX_CONVERSATIONS
        || total - previous_size + (summary.len() + encrypted.len()) as i64 > MAX_TOTAL
    {
        return Err("historyLimit".into());
    }
    if security.locked() {
        return Err("locked".into());
    }
    if previous_revision == 0 {
        sqlx::query("INSERT INTO ai_conversations VALUES(?,?,?,?,?)")
            .bind(id)
            .bind(revision)
            .bind(updated)
            .bind(summary)
            .bind(encrypted)
            .execute(&mut **tx)
            .await
            .map_err(|_| "stale")?;
    } else {
        let changed = sqlx::query(
            "UPDATE ai_conversations SET rev=?,updated=?,summary=?,body=? WHERE id=? AND rev=?",
        )
        .bind(revision)
        .bind(updated)
        .bind(summary)
        .bind(encrypted)
        .bind(id)
        .bind(previous_revision)
        .execute(&mut **tx)
        .await
        .map_err(|_| "storage")?;
        if changed.rows_affected() != 1 {
            return Err("stale".into());
        }
    }
    Ok(Summary {
        id: id.into(),
        revision,
        updated,
        header: head,
    })
}
pub struct Completed {
    pub intent: Intent,
    pub question: String,
    pub submitted: String,
    pub response: String,
    pub service: String,
    pub model: String,
}
pub async fn append(
    db: &Storage,
    security: &Security,
    stop: &CancellationToken,
    completed: Completed,
) -> Result<Summary> {
    let Completed {
        intent,
        question,
        submitted,
        response,
        service,
        model,
    } = completed;
    if stop.is_cancelled() {
        return Err("cancel".into());
    }
    if !intent.valid() || security.locked() {
        return Err("locked".into());
    }
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    if !enabled(&mut *tx).await? {
        return Err("historyDisabled".into());
    }
    let (mut body, size) = match row(&mut *tx, &intent.id).await? {
        None if intent.revision == 0 => (
            Body {
                title: title(&question),
                scope: intent.scope,
                messages: Vec::new(),
            },
            0,
        ),
        Some(row) if row.1 == intent.revision => {
            let (_, body, size) = unpack(row)?;
            if body.scope != intent.scope {
                return Err("stale".into());
            }
            (body, size)
        }
        _ => return Err("stale".into()),
    };
    body.messages.push(Message {
        role: "user".into(),
        content: submitted,
        service: None,
        model: None,
    });
    body.messages.push(Message {
        role: "assistant".into(),
        content: response,
        service: Some(service),
        model: Some(model),
    });
    let summary = store(&mut tx, security, &intent.id, intent.revision, size, body).await?;
    sqlx::query("INSERT INTO ai_history_recent VALUES(1,?) ON CONFLICT(id) DO UPDATE SET conversation=excluded.conversation")
        .bind(&summary.id).execute(&mut *tx).await.map_err(|_| "storage")?;
    if stop.is_cancelled() {
        return Err("cancel".into());
    }
    if security.locked() {
        return Err("locked".into());
    }
    tx.commit().await.map_err(|_| "storage")?;
    Ok(summary)
}
#[tauri::command]
pub async fn ai_history_list(
    db: State<'_, Storage>,
    security: State<'_, Security>,
    query: String,
    scope: Option<Scope>,
) -> Result<Conversations> {
    if security.locked() {
        return Err("locked".into());
    }
    let query = query.trim().to_lowercase();
    if query.chars().count() > 128 || scope.as_ref().is_some_and(|value| !value.valid()) {
        return Err("invalid".into());
    }
    let mut tx = db.db.begin().await.map_err(|_| "storage")?;
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM ai_conversations")
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    let rows: Vec<HeaderRow> = sqlx::query_as(
        "SELECT id,rev,updated,summary FROM ai_conversations ORDER BY updated DESC,id LIMIT ?",
    )
    .bind(MAX_CONVERSATIONS)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| "storage")?;
    let stamp = list_stamp(total, rows.iter().map(|row| (row.0.as_str(), row.1, row.2)));
    let mut items = Vec::new();
    let mut unavailable = (total - rows.len() as i64).max(0) as usize;
    for row in rows {
        if security.locked() {
            return Err("locked".into());
        }
        let summary = match header(row) {
            Ok(summary) => summary,
            Err(_) => {
                unavailable += 1;
                continue;
            }
        };
        if scope
            .as_ref()
            .is_some_and(|value| value != &summary.header.scope)
        {
            continue;
        }
        if !query.is_empty() && !summary.header.title.to_lowercase().contains(&query) {
            let Some(row) = self::row(&mut *tx, &summary.id).await? else {
                continue;
            };
            let (_, body, _) = match unpack(row) {
                Ok(value) => value,
                Err(_) => {
                    unavailable += 1;
                    continue;
                }
            };
            if !body
                .messages
                .iter()
                .any(|message| message.content.to_lowercase().contains(&query))
            {
                continue;
            }
        }
        items.push(summary);
    }
    tx.commit().await.map_err(|_| "storage")?;
    if security.locked() {
        return Err("locked".into());
    }
    Ok(Conversations {
        items,
        unavailable,
        total,
        stamp,
    })
}
#[tauri::command]
pub async fn ai_history_get(
    db: State<'_, Storage>,
    security: State<'_, Security>,
    id: String,
) -> Result<Conversation> {
    if security.locked() {
        return Err("locked".into());
    }
    if !valid_id(&id) {
        return Err("invalid".into());
    }
    let (summary, body, _) = unpack(row(&db.db, &id).await?.ok_or("stale")?)?;
    if security.locked() {
        return Err("locked".into());
    }
    Ok(Conversation {
        summary,
        messages: body.messages,
    })
}
#[tauri::command]
pub async fn ai_history_rename(
    db: State<'_, Storage>,
    security: State<'_, Security>,
    id: String,
    revision: i64,
    name: String,
) -> Result<Summary> {
    if security.locked() {
        return Err("locked".into());
    }
    let name = redaction::text(name.trim()).0;
    if !valid_id(&id)
        || name.trim().is_empty()
        || name.chars().count() > 100
        || name.chars().any(char::is_control)
    {
        return Err("invalid".into());
    }
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let (summary, mut body, size) = unpack(row(&mut *tx, &id).await?.ok_or("stale")?)?;
    if summary.revision != revision {
        return Err("stale".into());
    }
    body.title = name;
    let result = store(&mut tx, &security, &id, revision, size, body).await?;
    if security.locked() {
        return Err("locked".into());
    }
    tx.commit().await.map_err(|_| "storage")?;
    Ok(result)
}
#[tauri::command]
pub async fn ai_history_delete(
    db: State<'_, Storage>,
    security: State<'_, Security>,
    id: String,
    revision: i64,
) -> Result {
    if security.locked() {
        return Err("locked".into());
    }
    if !valid_id(&id) || revision <= 0 {
        return Err("invalid".into());
    }
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let changed = sqlx::query("DELETE FROM ai_conversations WHERE id=? AND rev=?")
        .bind(&id)
        .bind(revision)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    if changed.rows_affected() != 1 {
        return Err("stale".into());
    }
    sqlx::query("DELETE FROM ai_history_recent WHERE conversation=?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    if security.locked() {
        return Err("locked".into());
    }
    tx.commit().await.map_err(|_| "storage".into())
}
#[tauri::command]
pub async fn ai_history_clear(
    db: State<'_, Storage>,
    security: State<'_, Security>,
    stamp: String,
) -> Result {
    if security.locked() {
        return Err("locked".into());
    }
    let mut tx = db
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM ai_conversations")
        .fetch_one(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    let rows: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT id,rev,updated FROM ai_conversations ORDER BY updated DESC,id LIMIT ?",
    )
    .bind(MAX_CONVERSATIONS)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| "storage")?;
    if stamp != list_stamp(count, rows.iter().map(|row| (row.0.as_str(), row.1, row.2)))
        || security.locked()
    {
        return Err("stale".into());
    }
    sqlx::query("DELETE FROM ai_conversations")
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    sqlx::query("DELETE FROM ai_history_recent")
        .execute(&mut *tx)
        .await
        .map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn t284_encrypted_conversation_revision_scope_and_recording_policy() {
        let folder = tempfile::tempdir().unwrap();
        let db = Storage::new(folder.path()).await.unwrap();
        let security = Security::load(&db).await.unwrap();
        let stop = CancellationToken::new();
        let id = Uuid::new_v4().to_string();
        let scope = Scope::Session {
            id: Uuid::new_v4().to_string(),
        };
        let intent = Intent {
            id: id.clone(),
            revision: 0,
            scope: scope.clone(),
        };
        let completion = |intent| Completed {
            intent,
            question: "fixture heading".into(),
            submitted: "fixture private text".into(),
            response: "fixture private reply".into(),
            service: assistant_profiles::DEFAULT.into(),
            model: "fixture-model".into(),
        };
        prepare(&db, &intent).await.unwrap();
        let saved = append(&db, &security, &stop, completion(intent.clone()))
            .await
            .unwrap();
        assert_eq!(saved.revision, 1);
        let raw = row(&db.db, &id).await.unwrap().unwrap();
        assert!(!String::from_utf8_lossy(&raw.3).contains("fixture heading"));
        assert!(!String::from_utf8_lossy(&raw.4).contains("fixture private"));
        assert!(decode::<Body>(&id, 2, "body", &raw.4, MAX_BODY).is_err());
        let (_, body, _) = unpack(raw).unwrap();
        assert_eq!(body.messages[0].content, "fixture private text");
        assert_eq!(body.scope, scope);
        assert!(prepare(&db, &intent).await.is_err());
        let old = Intent {
            revision: 1,
            ..intent
        };
        let changed_scope = Intent {
            scope: Scope::General,
            ..old.clone()
        };
        assert!(prepare(&db, &changed_scope).await.is_err());
        let saved = append(&db, &security, &stop, completion(old.clone()))
            .await
            .unwrap();
        assert_eq!(saved.revision, 2);
        assert_eq!(saved.header.count, 4);
        assert!(append(&db, &security, &stop, completion(old))
            .await
            .is_err());
        sqlx::query("INSERT INTO ai_history_preferences VALUES(1,0)")
            .execute(&db.db)
            .await
            .unwrap();
        let next = Intent {
            id: id.clone(),
            revision: 2,
            scope,
        };
        assert_eq!(prepare(&db, &next).await.unwrap_err(), "historyDisabled");
        assert_eq!(
            append(&db, &security, &stop, completion(next))
                .await
                .err()
                .unwrap(),
            "historyDisabled"
        );
        assert_eq!(row(&db.db, &id).await.unwrap().unwrap().1, 2);
    }
}
