use crate::{
    organizer::short,
    session::Result,
    storage::{Metadata, Profile, Storage},
};
use serde::Deserialize;
use tauri::State;

#[derive(Deserialize)]
pub struct Change {
    id: String,
    group: String,
    meta: Metadata,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Action {
    Group { group: String },
    Favorite { value: bool },
    Arrange { updates: Vec<Change> },
    Connect,
}

#[tauri::command]
pub async fn batch_profiles(
    s: State<'_, Storage>,
    expected: Vec<Profile>,
    action: Action,
) -> Result<usize> {
    apply(&s, &expected, action).await
}
async fn apply(s: &Storage, expected: &[Profile], action: Action) -> Result<usize> {
    if matches!(&action,Action::Arrange{updates} if updates.len()!=expected.len()) {
        return Err("invalid".into());
    }
    if expected.is_empty() || expected.len() > 5000 {
        return Err("invalid".into());
    }
    if let Action::Group { group } = &action {
        if !group.is_empty() && !short(group, 160) {
            return Err("invalid".into());
        }
    }
    let mode = if matches!(&action, Action::Connect) {
        "BEGIN"
    } else {
        "BEGIN IMMEDIATE"
    };
    let mut tx = s.db.begin_with(mode).await.map_err(|_| "storage")?;
    let mut seen = std::collections::HashSet::new();
    for (i, spec) in expected.iter().enumerate() {
        if !seen.insert(&spec.id) {
            return Err("invalid".into());
        }
        let row: String = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
            .bind(&spec.id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| "storage")?
            .ok_or("stale")?;
        let mut current: Profile = serde_json::from_str(&row).map_err(|_| "storage")?;
        if &current != spec {
            return Err("stale".into());
        }
        match &action {
            Action::Arrange { updates } => {
                let edit = &updates[i];
                if edit.id != spec.id
                    || !edit.meta.valid()
                    || (!edit.group.is_empty() && !short(&edit.group, 512))
                {
                    return Err("invalid".into());
                }
                current.group.clone_from(&edit.group);
                current.meta = Some(edit.meta.clone());
            }
            Action::Connect => {
                current.validate()?;
                continue;
            }
            Action::Group { group } => current.group.clone_from(group),
            Action::Favorite { value } => current.favorite = *value,
        }
        sqlx::query("UPDATE profiles SET body=?,rev=rev+1 WHERE id=?")
            .bind(serde_json::to_string(&current).map_err(|_| "storage")?)
            .bind(&spec.id)
            .execute(&mut *tx)
            .await
            .map_err(|_| "storage")?;
    }
    tx.commit().await.map_err(|_| "storage")?;
    Ok(expected.len())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn t87_metadata_transaction() {
        let root = tempfile::tempdir().unwrap();
        let db = Storage::new(root.path()).await.unwrap();
        for id in ["a", "b"] {
            let body = serde_json::json!({"id":id,"name":"same","host":"test.invalid","port":22,"user":"tester","auth":"password","remember":true});
            sqlx::query("INSERT INTO profiles(id,body) VALUES(?,?)")
                .bind(id)
                .bind(body.to_string())
                .execute(&db.db)
                .await
                .unwrap();
        }
        let mut rows = crate::storage::list(&db).await.unwrap();
        let change = || Action::Arrange {
            updates: ["a", "b"]
                .iter()
                .map(|id| Change {
                    id: id.to_string(),
                    group: "云/区域".into(),
                    meta: Metadata {
                        env: "测试".into(),
                        ..Default::default()
                    },
                })
                .collect(),
        };
        rows[1].name = "stale".into();
        assert!(apply(&db, &rows, change()).await.is_err());
        rows = crate::storage::list(&db).await.unwrap();
        assert!(rows[0].group.is_empty());
        assert_eq!(apply(&db, &rows, change()).await.unwrap(), 2);
        let next = crate::storage::list(&db).await.unwrap();
        assert!(next.iter().zip(rows).all(|(a, b)| a.id == b.id
            && a.remember
            && a.group == "云/区域"
            && a.meta.as_ref().unwrap().env == "测试"));
    }
}
