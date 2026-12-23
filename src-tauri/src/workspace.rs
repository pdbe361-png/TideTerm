use crate::{session::Result, storage::Storage};
use serde::{Deserialize, Serialize};
use sqlx::{Executor, Sqlite};
use std::collections::BTreeMap;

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
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileSort {
    #[default]
    Name,
    Desc,
    Modified,
    ModifiedAsc,
    Type,
    TypeDesc,
    Size,
    SizeAsc,
    Permissions,
    PermissionsDesc,
    Owner,
    OwnerDesc,
    Group,
    GroupDesc,
}
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileColumn {
    Name,
    Modified,
    Type,
    Size,
    Permissions,
    Owner,
    Group,
}
impl FileColumn {
    fn valid_width(self, width: u16) -> bool {
        let min = match self {
            Self::Name => 96,
            Self::Modified => 100,
            Self::Type | Self::Owner | Self::Group => 58,
            Self::Size => 56,
            Self::Permissions => 72,
        };
        (min..=960).contains(&width)
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct FileView {
    details: bool,
    sort: FileSort,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    widths: BTreeMap<FileColumn, u16>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    columns: Vec<FileColumn>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    hidden_columns: Vec<FileColumn>,
}
impl Default for FileView {
    fn default() -> Self {
        Self {
            details: true,
            sort: FileSort::Name,
            widths: BTreeMap::new(),
            columns: Vec::new(),
            hidden_columns: Vec::new(),
        }
    }
}
impl FileView {
    fn valid_columns(&self) -> bool {
        use std::collections::BTreeSet;
        (self.columns.is_empty()
            || self.columns.len() == 7
                && self.columns.first() == Some(&FileColumn::Name)
                && self.columns.iter().copied().collect::<BTreeSet<_>>().len() == 7)
            && !self.hidden_columns.contains(&FileColumn::Name)
            && self
                .hidden_columns
                .iter()
                .copied()
                .collect::<BTreeSet<_>>()
                .len()
                == self.hidden_columns.len()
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
    assistant: DockState,
    files_dual: bool,
    files_expanded: bool,
    files_local_directory: String,
    files_remote_hidden: bool,
    files_local_hidden: bool,
    files_remote_view: FileView,
    files_local_view: FileView,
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
            assistant: DockState::new(DockSide::Right, 430, 360),
            files_dual: false,
            files_expanded: false,
            files_local_directory: String::new(),
            files_remote_hidden: false,
            files_local_hidden: false,
            files_remote_view: FileView::default(),
            files_local_view: FileView::default(),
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
    Assistant,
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
    FileMode {
        dual: bool,
    },
    FileExpanded {
        expanded: bool,
    },
    LocalDirectory {
        path: String,
    },
    FileHidden {
        local: bool,
        shown: bool,
    },
    FileView {
        local: bool,
        details: Option<bool>,
        sort: Option<FileSort>,
        columns: Option<Vec<FileColumn>>,
        #[serde(rename = "hiddenColumns")]
        hidden_columns: Option<Vec<FileColumn>>,
    },
    FileWidth {
        local: bool,
        column: Option<FileColumn>,
        width: Option<u16>,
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
pub(crate) fn valid_local_directory(path: &str) -> bool {
    path.is_empty()
        || (path.len() <= 4096
            && !path.chars().any(char::is_control)
            && std::path::Path::new(path).is_absolute())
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
            && [self.history, self.snippets, self.files, self.assistant]
                .iter()
                .all(|p| (220..=960).contains(&p.width) && (110..=560).contains(&p.height))
            && self.files.side != DockSide::Dialog
            && !self.files.open
            && valid_local_directory(&self.files_local_directory)
            && [&self.files_local_view, &self.files_remote_view]
                .iter()
                .all(|view| {
                    view.valid_columns()
                        && view
                            .widths
                            .iter()
                            .all(|(column, width)| column.valid_width(*width))
                })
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
                let assistant = matches!(panel, DockPanel::Assistant);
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
                    DockPanel::Assistant => &mut self.assistant,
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
                if files || !assistant && place.side == DockSide::Dialog {
                    place.open = false;
                }
            }
            WorkspaceChange::FileMode { dual } => self.files_dual = dual,
            WorkspaceChange::FileExpanded { expanded } => self.files_expanded = expanded,
            WorkspaceChange::LocalDirectory { path } => {
                if !valid_local_directory(&path) {
                    return Err("path".into());
                }
                self.files_local_directory = path;
            }
            WorkspaceChange::FileHidden { local, shown } => {
                if local {
                    self.files_local_hidden = shown;
                } else {
                    self.files_remote_hidden = shown;
                }
            }
            WorkspaceChange::FileView {
                local,
                details,
                sort,
                columns,
                hidden_columns,
            } => {
                let view = if local {
                    &mut self.files_local_view
                } else {
                    &mut self.files_remote_view
                };
                if let Some(details) = details {
                    view.details = details;
                }
                if let Some(sort) = sort {
                    view.sort = sort;
                }
                if let Some(columns) = columns {
                    view.columns = columns;
                }
                if let Some(hidden) = hidden_columns {
                    view.hidden_columns = hidden;
                }
                if !view.valid_columns() {
                    return Err("invalid".into());
                }
            }
            WorkspaceChange::FileWidth {
                local,
                column,
                width,
            } => {
                let view = if local {
                    &mut self.files_local_view
                } else {
                    &mut self.files_remote_view
                };
                match (column, width) {
                    (Some(column), Some(width)) if column.valid_width(width) => {
                        view.widths.insert(column, width);
                    }
                    (Some(column), None) => {
                        view.widths.remove(&column);
                    }
                    (None, None) => view.widths.clear(),
                    _ => return Err("invalid".into()),
                }
            }
            WorkspaceChange::ResetLayout => {
                let defaults = Self::default();
                self.sidebar_width = defaults.sidebar_width;
                self.history = defaults.history;
                self.snippets = defaults.snippets;
                self.files = defaults.files;
                self.assistant = defaults.assistant;
                self.files_dual = defaults.files_dual;
                self.files_expanded = defaults.files_expanded;
                self.files_remote_view.widths.clear();
                self.files_local_view.widths.clear();
                self.files_remote_view.columns.clear();
                self.files_remote_view.hidden_columns.clear();
                self.files_local_view.columns.clear();
                self.files_local_view.hidden_columns.clear();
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
    async fn file_columns_and_visibility_validate_and_persist() {
        let directory = tempfile::tempdir().unwrap();
        let store = Storage::new(directory.path()).await.unwrap();
        let columns = vec![
            FileColumn::Name,
            FileColumn::Size,
            FileColumn::Modified,
            FileColumn::Type,
            FileColumn::Permissions,
            FileColumn::Owner,
            FileColumn::Group,
        ];
        update(
            &store.db,
            WorkspaceChange::FileView {
                local: false,
                details: None,
                sort: None,
                columns: Some(columns.clone()),
                hidden_columns: Some(vec![FileColumn::Permissions]),
            },
        )
        .await
        .unwrap();
        assert!(update(
            &store.db,
            WorkspaceChange::FileView {
                local: false,
                details: None,
                sort: None,
                columns: None,
                hidden_columns: Some(vec![FileColumn::Name])
            }
        )
        .await
        .is_err());
        store.db.close().await;
        let reopened = Storage::new(directory.path()).await.unwrap();
        let state = read(&reopened.db).await.unwrap();
        assert!(state.valid_backup());
        assert!(state.files_remote_view.columns == columns);
        assert!(state.files_remote_view.hidden_columns == vec![FileColumn::Permissions]);
        assert!(state.files_local_view.columns.is_empty());
        reopened.db.close().await;
    }

    #[tokio::test]
    async fn file_column_width_changes_merge_independently_and_survive_reopen() {
        let directory = tempfile::tempdir().unwrap();
        let store = Storage::new(directory.path()).await.unwrap();
        let legacy: WorkspaceState =
            serde_json::from_str(r#"{"filesRemoteView":{"details":true,"sort":"size"}}"#).unwrap();
        assert!(legacy.files_remote_view.widths.is_empty());
        let change = |local, column, width| WorkspaceChange::FileWidth {
            local,
            column,
            width,
        };
        let (name, modified) = tokio::join!(
            update(&store.db, change(false, Some(FileColumn::Name), Some(148))),
            update(
                &store.db,
                change(false, Some(FileColumn::Modified), Some(126))
            ),
        );
        name.unwrap();
        modified.unwrap();
        update(&store.db, change(true, Some(FileColumn::Name), Some(210)))
            .await
            .unwrap();
        assert!(
            update(&store.db, change(false, Some(FileColumn::Name), Some(10)))
                .await
                .is_err()
        );
        store.db.close().await;
        let reopened = Storage::new(directory.path()).await.unwrap();
        let state = read(&reopened.db).await.unwrap();
        assert_eq!(
            state.files_remote_view.widths.get(&FileColumn::Name),
            Some(&148)
        );
        assert_eq!(
            state.files_remote_view.widths.get(&FileColumn::Modified),
            Some(&126)
        );
        assert_eq!(
            state.files_local_view.widths.get(&FileColumn::Name),
            Some(&210)
        );
        assert!(state.valid_backup());
        let cleared = update(&reopened.db, change(false, Some(FileColumn::Name), None))
            .await
            .unwrap();
        assert!(!cleared
            .files_remote_view
            .widths
            .contains_key(&FileColumn::Name));
        assert_eq!(
            cleared.files_remote_view.widths.get(&FileColumn::Modified),
            Some(&126)
        );
        let cleared = update(&reopened.db, change(true, None, None))
            .await
            .unwrap();
        assert!(cleared.files_local_view.widths.is_empty());
        assert_eq!(
            cleared.files_remote_view.widths.get(&FileColumn::Modified),
            Some(&126)
        );
        let reset = update(&reopened.db, WorkspaceChange::ResetLayout)
            .await
            .unwrap();
        assert!(reset.files_remote_view.widths.is_empty());
        reopened.db.close().await;
    }

    #[tokio::test]
    async fn hidden_items_preference_is_independent_and_persists() {
        let directory = tempfile::tempdir().unwrap();
        let store = Storage::new(directory.path()).await.unwrap();
        let legacy: WorkspaceState = serde_json::from_str(r#"{"filesDual":true}"#).unwrap();
        assert!(!legacy.files_remote_hidden && !legacy.files_local_hidden);
        let (remote, local) = tokio::join!(
            update(
                &store.db,
                WorkspaceChange::FileHidden {
                    local: false,
                    shown: true
                }
            ),
            update(
                &store.db,
                WorkspaceChange::FileHidden {
                    local: true,
                    shown: true
                }
            )
        );
        remote.unwrap();
        local.unwrap();
        update(
            &store.db,
            WorkspaceChange::FileHidden {
                local: true,
                shown: false,
            },
        )
        .await
        .unwrap();
        store.db.close().await;
        let reopened = Storage::new(directory.path()).await.unwrap();
        let state = read(&reopened.db).await.unwrap();
        assert!(state.files_remote_hidden && !state.files_local_hidden);
        assert!(state.valid_backup());
        let reset = update(&reopened.db, WorkspaceChange::ResetLayout)
            .await
            .unwrap();
        assert!(reset.files_remote_hidden && !reset.files_local_hidden);
    }

    #[tokio::test]
    async fn file_panel_mode_and_local_directory_are_preserved_independently() {
        let directory = tempfile::tempdir().unwrap();
        let db = Storage::new(directory.path()).await.unwrap();
        let local = directory.path().to_string_lossy().into_owned();
        update(&db.db, WorkspaceChange::FileMode { dual: true })
            .await
            .unwrap();
        update(
            &db.db,
            WorkspaceChange::LocalDirectory {
                path: local.clone(),
            },
        )
        .await
        .unwrap();
        let state = read(&db.db).await.unwrap();
        assert!(state.files_dual);
        assert_eq!(state.files_local_directory, local);
        assert!(state.valid_backup());
        assert!(update(
            &db.db,
            WorkspaceChange::LocalDirectory {
                path: "relative".into()
            }
        )
        .await
        .is_err());
        let reset = update(&db.db, WorkspaceChange::ResetLayout).await.unwrap();
        assert!(!reset.files_dual);
        assert_eq!(reset.files_local_directory, local);
        db.db.close().await;
    }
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

    #[tokio::test]
    async fn t282_ai_dock_preferences_survive_reopen() {
        let folder = tempfile::tempdir().unwrap();
        let store = Storage::new(folder.path()).await.unwrap();
        let legacy: WorkspaceState = serde_json::from_str("{}").unwrap();
        assert!(!legacy.assistant.open && legacy.assistant.side == DockSide::Right);
        let state = update(
            &store.db,
            WorkspaceChange::Dock {
                panel: DockPanel::Assistant,
                side: Some(DockSide::Dialog),
                width: Some(510),
                height: Some(350),
                open: Some(true),
            },
        )
        .await
        .unwrap();
        assert!(state.assistant.open && state.valid_backup());
        store.db.close().await;
        let reopened = Storage::new(folder.path()).await.unwrap();
        let state = read(&reopened.db).await.unwrap();
        assert!(state.assistant.open && state.assistant.side == DockSide::Dialog);
        assert_eq!(state.assistant.width, 510);
        let reset = update(&reopened.db, WorkspaceChange::ResetLayout).await.unwrap();
        assert!(!reset.assistant.open && reset.assistant.side == DockSide::Right);
    }
}
