use crate::{session::Result, storage::Storage};
use serde::{Deserialize, Serialize};
use sqlx::{Executor, Sqlite};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DockSide {
    Dialog,
    Left,
    Right,
    Bottom,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DockState {
    side: DockSide,
    width: u16,
    height: u16,
    open: bool,
}
impl DockState {
    fn new(side: DockSide, width: u16, height: u16) -> Self {
        Self {
            side,
            width,
            height,
            open: false,
        }
    }
}
#[derive(Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceState {
    closed_groups: Vec<String>,
    closed_quick: Vec<String>,
    sidebar_width: u16,
    history: DockState,
    snippets: DockState,
    files: DockState,
}
impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            closed_groups: vec![],
            closed_quick: vec![],
            sidebar_width: 235,
            history: DockState::new(DockSide::Dialog, 405, 280),
            snippets: DockState::new(DockSide::Dialog, 350, 245),
            files: DockState::new(DockSide::Right, 330, 270),
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QuickSection {
    Pinned,
    Recent,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DockPanel {
    History,
    Snippets,
    Files,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum WorkspaceChange {
    Group {
        path: String,
        collapsed: bool,
    },
    Quick {
        section: QuickSection,
        collapsed: bool,
    },
    Sidebar {
        width: u16,
    },
    Dock {
        panel: DockPanel,
        side: Option<DockSide>,
        width: Option<u16>,
        height: Option<u16>,
        open: Option<bool>,
    },
    ResetLayout,
}
fn set_closed(list: &mut Vec<String>, key: String, closed: bool) {
    if !closed {
        list.retain(|v| v != &key);
    } else if !list.contains(&key) {
        list.push(key);
    }
}
impl WorkspaceState {
    pub(crate) fn valid_backup(&self) -> bool {
        (180..=480).contains(&self.sidebar_width)
            && self.closed_groups.len() <= 4096
            && self
                .closed_groups
                .iter()
                .all(|p| p.len() <= 4096 && !p.chars().any(char::is_control))
            && self.closed_quick.len() <= 2
            && self
                .closed_quick
                .iter()
                .all(|p| matches!(p.as_str(), "pinned" | "recent"))
            && [self.history, self.snippets, self.files]
                .iter()
                .all(|p| (220..=960).contains(&p.width) && (110..=560).contains(&p.height))
            && self.files.side != DockSide::Dialog
            && !self.files.open
    }
    fn apply(&mut self, change: WorkspaceChange) -> Result {
        match change {
            WorkspaceChange::Group { path, collapsed } => {
                if path.len() > 4096
                    || path.chars().any(char::is_control)
                    || (collapsed
                        && self.closed_groups.len() >= 4096
                        && !self.closed_groups.contains(&path))
                {
                    return Err("invalid".into());
                }
                set_closed(&mut self.closed_groups, path, collapsed);
            }
            WorkspaceChange::Quick { section, collapsed } => {
                let key = match section {
                    QuickSection::Pinned => "pinned",
                    QuickSection::Recent => "recent",
                };
                set_closed(&mut self.closed_quick, key.into(), collapsed);
            }
            WorkspaceChange::Sidebar { width } => {
                if !(180..=480).contains(&width) {
                    return Err("invalid".into());
                }
                self.sidebar_width = width;
            }
            WorkspaceChange::Dock {
                panel,
                side,
                width,
                height,
                open,
            } => {
                let files = matches!(panel, DockPanel::Files);
                if width.is_some_and(|n| !(220..=960).contains(&n))
                    || height.is_some_and(|n| !(110..=560).contains(&n))
                    || (files && (side == Some(DockSide::Dialog) || open == Some(true)))
                {
                    return Err("invalid".into());
                }
                let place = match panel {
                    DockPanel::History => &mut self.history,
                    DockPanel::Snippets => &mut self.snippets,
                    DockPanel::Files => &mut self.files,
                };
                if let Some(side) = side {
                    place.side = side;
                }
                if let Some(width) = width {
                    place.width = width;
                }
                if let Some(height) = height {
                    place.height = height;
                }
                if let Some(open) = open {
                    place.open = open;
                }
                if files || place.side == DockSide::Dialog {
                    place.open = false;
                }
            }
            WorkspaceChange::ResetLayout => {
                let defaults = Self::default();
                self.sidebar_width = defaults.sidebar_width;
                self.history = defaults.history;
                self.snippets = defaults.snippets;
                self.files = defaults.files;
            }
        }
        Ok(())
    }
}
pub async fn init(db: &sqlx::SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS workspace_preferences(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)")
        .execute(db).await?;
    Ok(())
}
async fn read<'a>(executor: impl Executor<'a, Database = Sqlite>) -> Result<WorkspaceState> {
    let raw: Option<String> =
        sqlx::query_scalar("SELECT body FROM workspace_preferences WHERE id=1")
            .fetch_optional(executor)
            .await
            .map_err(|_| "storage")?;
    raw.map(|v| serde_json::from_str(&v).map_err(|_| "storage".into()))
        .unwrap_or_else(|| Ok(WorkspaceState::default()))
}
async fn update(db: &sqlx::SqlitePool, change: WorkspaceChange) -> Result<WorkspaceState> {
    // Serialize independent window updates without replacing unrelated choices.
    let mut tx = db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| "storage")?;
    let mut state = read(&mut *tx).await?;
    state.apply(change)?;
    let data = serde_json::to_string(&state).map_err(|_| "storage")?;
    sqlx::query("INSERT INTO workspace_preferences(id,body) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
        .bind(data).execute(&mut *tx).await.map_err(|_| "storage")?;
    tx.commit().await.map_err(|_| "storage")?;
    Ok(state)
}
#[tauri::command]
pub async fn workspace_preferences(s: tauri::State<'_, Storage>) -> Result<WorkspaceState> {
    read(&s.db).await
}
#[tauri::command]
pub async fn update_workspace(
    s: tauri::State<'_, Storage>,
    change: WorkspaceChange,
) -> Result<WorkspaceState> {
    update(&s.db, change).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn t153_workspace_groups_merge_and_reopen() {
        let folder = tempfile::tempdir().unwrap();
        let store = Storage::new(folder.path()).await.unwrap();
        let (a, b) = tokio::join!(
            update(
                &store.db,
                WorkspaceChange::Group {
                    path: "云/北京".into(),
                    collapsed: true
                }
            ),
            update(
                &store.db,
                WorkspaceChange::Group {
                    path: "".into(),
                    collapsed: true
                }
            )
        );
        a.unwrap();
        b.unwrap();
        update(
            &store.db,
            WorkspaceChange::Quick {
                section: QuickSection::Recent,
                collapsed: true,
            },
        )
        .await
        .unwrap();
        store.db.close().await;
        let reopened = Storage::new(folder.path()).await.unwrap();
        let state = read(&reopened.db).await.unwrap();
        assert_eq!(state.closed_groups.len(), 2);
        assert!(state.closed_groups.contains(&"云/北京".into()));
        assert!(state.closed_groups.contains(&"".into()));
        assert_eq!(state.closed_quick, vec!["recent"]);
        assert!(update(
            &reopened.db,
            WorkspaceChange::Group {
                path: "bad\n".into(),
                collapsed: true
            }
        )
        .await
        .is_err());
        update(
            &reopened.db,
            WorkspaceChange::Group {
                path: "云/北京".into(),
                collapsed: false,
            },
        )
        .await
        .unwrap();
        assert_eq!(read(&reopened.db).await.unwrap().closed_groups, vec![""]);
    }
    #[tokio::test]
    async fn t157_layout_validation_and_sections() {
        let folder = tempfile::tempdir().unwrap();
        let store = Storage::new(folder.path()).await.unwrap();
        let state = update(
            &store.db,
            WorkspaceChange::Dock {
                panel: DockPanel::History,
                side: Some(DockSide::Bottom),
                width: Some(530),
                height: Some(240),
                open: Some(true),
            },
        )
        .await
        .unwrap();
        assert!(state.history.open);
        assert!(state.history.side == DockSide::Bottom);
        assert_eq!(state.history.height, 240);
        assert!(update(&store.db, WorkspaceChange::Sidebar { width: 900 })
            .await
            .is_err());
        assert!(update(
            &store.db,
            WorkspaceChange::Dock {
                panel: DockPanel::Files,
                side: Some(DockSide::Dialog),
                width: None,
                height: None,
                open: None
            }
        )
        .await
        .is_err());
        update(
            &store.db,
            WorkspaceChange::Group {
                path: "云".into(),
                collapsed: true,
            },
        )
        .await
        .unwrap();
        let state = update(&store.db, WorkspaceChange::ResetLayout)
            .await
            .unwrap();
        assert_eq!(state.sidebar_width, 235);
        assert_eq!(state.closed_groups, vec!["云"]);
        assert!(!state.history.open && state.history.side == DockSide::Dialog);
    }
}
