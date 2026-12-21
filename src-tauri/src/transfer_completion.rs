use crate::{session::Result, storage::Storage};
use std::{sync::Mutex, time::Duration};
use tokio::sync::oneshot;

struct Completed {
    scope: String,
    key: String,
    reply: oneshot::Sender<Result>,
}

#[derive(Default)]
struct Queue {
    pending: Vec<Completed>,
    flushing: bool,
}

#[derive(Default)]
pub struct CompletedTransfers {
    queue: Mutex<Queue>,
}

impl CompletedTransfers {
    /// Every caller awaits the committed deletion. Concurrent completed files
    /// share one transaction instead of forcing one disk sync per file.
    pub async fn forget(db: &Storage, scope: &str, key: &str) -> Result {
        let (reply, result) = oneshot::channel();
        let start = {
            let mut queue = db.completed_transfers.queue.lock().map_err(|_| "busy")?;
            queue.pending.push(Completed {
                scope: scope.to_owned(),
                key: key.to_owned(),
                reply,
            });
            if queue.flushing {
                false
            } else {
                queue.flushing = true;
                true
            }
        };
        if start {
            let db = db.clone();
            tokio::spawn(async move { Self::flush(db).await });
        }
        result.await.map_err(|_| "storage".to_owned())?
    }

    async fn flush(db: Storage) {
        loop {
            tokio::time::sleep(Duration::from_millis(6)).await;
            let batch = {
                let Ok(mut queue) = db.completed_transfers.queue.lock() else {
                    return;
                };
                if queue.pending.is_empty() {
                    queue.flushing = false;
                    return;
                }
                std::mem::take(&mut queue.pending)
            };
            let result = Self::commit(&db, &batch).await;
            if result.is_err() {
                crate::diagnostics::record(crate::diagnostics::Record::Error);
            }
            for entry in batch {
                let _ = entry.reply.send(result.clone());
            }
            let Ok(mut queue) = db.completed_transfers.queue.lock() else {
                return;
            };
            if queue.pending.is_empty() {
                queue.flushing = false;
                return;
            }
        }
    }

    async fn commit(db: &Storage, batch: &[Completed]) -> Result {
        let mut tx = db
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|_| "storage")?;
        for chunk in batch.chunks(400) {
            let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
                "DELETE FROM transfer_resume WHERE (scope,task) IN (",
            );
            query.push_values(chunk, |mut row, entry| {
                row.push_bind(&entry.scope).push_bind(&entry.key);
            });
            query.push(")");
            query
                .build()
                .execute(&mut *tx)
                .await
                .map_err(|_| "storage")?;
        }
        tx.commit().await.map_err(|_| "storage".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn completion_batch_commits_only_the_exact_scope_task_pairs() {
        let directory = tempfile::tempdir().unwrap();
        let db = Storage::new(directory.path()).await.unwrap();
        for scope in ["one", "two"] {
            for key in ["a", "b", "c"] {
                sqlx::query("INSERT INTO transfer_resume(scope,task,body,updated) VALUES(?,?,X'01',unixepoch())")
                    .bind(scope).bind(key).execute(&db.db).await.unwrap();
            }
        }
        let (a, b, c) = tokio::join!(
            CompletedTransfers::forget(&db, "one", "a"),
            CompletedTransfers::forget(&db, "one", "b"),
            CompletedTransfers::forget(&db, "two", "a")
        );
        a.unwrap();
        b.unwrap();
        c.unwrap();
        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT scope,task FROM transfer_resume ORDER BY scope,task")
                .fetch_all(&db.db)
                .await
                .unwrap();
        assert_eq!(
            rows,
            vec![
                ("one".into(), "c".into()),
                ("two".into(), "b".into()),
                ("two".into(), "c".into())
            ]
        );
        db.db.close().await;
    }
}
