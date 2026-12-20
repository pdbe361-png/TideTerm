use crate::{
    drafts, file_state,
    local_editor::Choice,
    remote::{self, Document, LIMIT},
    session::{Id, Result, Sessions},
    sftp::Files,
    storage::Storage,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

const MAX_EDITS: usize = 16;
const POLL: Duration = Duration::from_millis(650);
static UPLOADS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

#[derive(Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EditView {
    token: String,
    target: Id,
    label: String,
    path: String,
    local_path: String,
    status: &'static str,
    dirty: bool,
    reason: Option<String>,
    saved_at: Option<u64>,
}

struct LocalState {
    lease: Option<File>,
    stamp: String,
    observed: Option<String>,
    blocked: Option<String>,
    saved_at: Option<u64>,
    copy_removed: bool,
}

struct Edit {
    key: String,
    scope: String,
    target: Id,
    path: String,
    dir: PathBuf,
    name: String,
    files: Arc<Files>,
    state: tokio::sync::Mutex<LocalState>,
    view: Mutex<EditView>,
    retry: AtomicBool,
    stop: CancellationToken,
}

impl Edit {
    fn local(&self) -> PathBuf {
        self.dir.join(&self.name)
    }

    fn view(&self) -> Result<EditView> {
        self.view
            .lock()
            .map(|view| view.clone())
            .map_err(|_| "busy".into())
    }

    fn publish(
        &self,
        app: &AppHandle,
        status: &'static str,
        dirty: bool,
        reason: Option<String>,
        saved_at: Option<u64>,
    ) {
        if let Ok(mut view) = self.view.lock() {
            if view.status == status
                && view.dirty == dirty
                && view.reason == reason
                && view.saved_at == saved_at
            {
                return;
            }
            view.status = status;
            view.dirty = dirty;
            view.reason = reason;
            view.saved_at = saved_at;
            let _ = app.emit("external-edits-changed", ());
        }
    }
}

#[derive(Default)]
pub struct ExternalEdits {
    entries: Mutex<HashMap<String, Arc<Edit>>>,
    opening: tokio::sync::Mutex<()>,
}

impl ExternalEdits {
    fn get(&self, token: &str) -> Result<Arc<Edit>> {
        self.entries
            .lock()
            .map_err(|_| "busy")?
            .get(token)
            .cloned()
            .ok_or_else(|| "stale".into())
    }
    pub fn stop_all(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            for (_, edit) in entries.drain() {
                edit.stop.cancel();
            }
        }
    }
}

fn unlocked(app: &AppHandle) -> Result {
    if app.state::<crate::lock::Security>().locked() {
        Err("locked".into())
    } else {
        Ok(())
    }
}

fn writable(app: &AppHandle, files: &Files) -> Result {
    unlocked(app)?;
    if files.stop.is_cancelled() {
        return Err("closed".into());
    }
    files.allow_write()
}

fn launch(editor: &Choice, program: &Path, file: &Path) -> Result {
    if cfg!(debug_assertions) && std::env::var_os("TIDETERM_TEST_DIR").is_some() {
        return Ok(());
    }
    editor.launch_shared(program, file)
}

async fn read_remote(files: &Files, path: &str) -> Result<Document> {
    let work = async {
        let cli = files.connect().await?;
        let result = async {
            crate::actions::parent(&cli, path).await?;
            Ok(remote::read(&cli, path, LIMIT).await?.0)
        }
        .await;
        let _ = cli.close().await;
        result
    };
    tokio::select! {
        _ = files.stop.cancelled() => Err("closed".into()),
        result = timeout(Duration::from_secs(30), work) => result.map_err(|_| "timeout")?,
    }
}

#[tauri::command]
pub fn external_edit_list(state: State<'_, ExternalEdits>) -> Result<Vec<EditView>> {
    let entries = state.entries.lock().map_err(|_| "busy")?;
    let mut views: Vec<_> = entries
        .values()
        .map(|edit| edit.view())
        .collect::<Result<_>>()?;
    views.sort_by(|a, b| a.label.cmp(&b.label).then(a.path.cmp(&b.path)));
    Ok(views)
}

#[tauri::command]
pub async fn external_edit_open(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    db: State<'_, Storage>,
    edits: State<'_, ExternalEdits>,
    id: Id,
    path: String,
    editor: Choice,
) -> Result<EditView> {
    if !crate::actions::valid(&path) {
        return Err("path".into());
    }
    let files = sessions.files(&id)?;
    writable(&app, &files)?;
    let scope = file_state::scope(&files, &db).await?;
    let key = drafts::key(&scope, &path);
    let program = editor.resolve()?;
    let _opening = edits.opening.lock().await;
    let existing = {
        let entries = edits.entries.lock().map_err(|_| "busy")?;
        let existing = entries.values().find(|edit| edit.key == key).cloned();
        if existing.is_none() && entries.len() >= MAX_EDITS {
            return Err("editLimit".into());
        }
        existing
    };
    if let Some(existing) = existing {
        if existing.target != id || existing.files.stop.is_cancelled() {
            return Err("editOffline".into());
        }
        let local = existing.state.lock().await;
        if local.lease.is_none() {
            return Err("stale".into());
        }
        writable(&app, &files)?;
        drafts::read_local(&existing.local()).await?;
        launch(&editor, &program, &existing.local())?;
        return existing.view();
    }
    let doc = read_remote(&files, &path).await?;
    writable(&app, &files)?;
    let profile = files.profile.get().ok_or("closed")?;
    let label = format!("{}@{}:{}", profile.user, profile.host, profile.port);
    let name = crate::local_editor::copy_name(&path);
    let (lease, dir, key) = drafts::register(&db, &scope, &path, &doc.stamp, &name).await?;
    let file = dir.path().join(&name);
    let opened = async {
        tokio::fs::write(&file, doc.text.as_bytes())
            .await
            .map_err(|_| "local")?;
        writable(&app, &files)?;
        launch(&editor, &program, &file)
    }
    .await;
    if let Err(reason) = opened {
        drop(lease);
        if dir.close().is_ok() {
            let _ = drafts::remove(&db, &key).await;
        }
        return Err(reason);
    }
    // Keep the registered copy on unexpected exit; draft recovery owns its cleanup.
    let dir = dir.keep();
    let token = uuid::Uuid::new_v4().to_string();
    let view = EditView {
        token: token.clone(),
        target: id.clone(),
        label,
        path: path.clone(),
        local_path: file.to_string_lossy().into_owned(),
        status: "editing",
        dirty: false,
        reason: None,
        saved_at: None,
    };
    let edit = Arc::new(Edit {
        key,
        scope,
        target: id,
        path,
        dir,
        name,
        files,
        state: tokio::sync::Mutex::new(LocalState {
            lease: Some(lease),
            stamp: doc.stamp,
            observed: None,
            blocked: None,
            saved_at: None,
            copy_removed: false,
        }),
        view: Mutex::new(view.clone()),
        retry: AtomicBool::new(false),
        stop: CancellationToken::new(),
    });
    edits
        .entries
        .lock()
        .map_err(|_| "busy")?
        .insert(token, edit.clone());
    let _ = app.emit("external-edits-changed", ());
    let storage = db.inner().clone();
    tokio::spawn(watch(app, storage, edit));
    Ok(view)
}

async fn upload(
    app: &AppHandle,
    db: &Storage,
    edit: &Edit,
    stamp: &str,
    text: String,
) -> Result<Document> {
    let _permit = UPLOADS.acquire().await.map_err(|_| "closed")?;
    if edit.stop.is_cancelled() {
        return Err("closed".into());
    }
    writable(app, &edit.files)?;
    if drafts::read_local(&edit.local()).await? != text {
        return Err("localChanged".into());
    }
    if file_state::scope(&edit.files, db).await? != edit.scope {
        return Err("stale".into());
    }
    let work = async {
        let cli = edit.files.connect().await?;
        let result = async {
            crate::actions::parent(&cli, &edit.path).await?;
            let (doc, meta) = remote::read(&cli, &edit.path, LIMIT).await?;
            if doc.stamp != stamp {
                return Err("changed".into());
            }
            if drafts::read_local(&edit.local()).await? != text {
                return Err("localChanged".into());
            }
            writable(app, &edit.files)?;
            crate::audit::record(
                db,
                crate::audit::Event::FileChange,
                edit.files.profile.get().map(|p| p.id.as_str()),
            )
            .await;
            remote::replace(
                &cli,
                &edit.path,
                text,
                stamp.to_owned(),
                meta,
                LIMIT,
                || {
                    if edit.stop.is_cancelled() {
                        return Err("closed".into());
                    }
                    writable(app, &edit.files)
                },
            )
            .await
        }
        .await;
        let _ = timeout(Duration::from_secs(2), cli.close()).await;
        result
    };
    timeout(Duration::from_secs(60), work)
        .await
        .map_err(|_| "timeout")?
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

async fn watch(app: AppHandle, db: Storage, edit: Arc<Edit>) {
    loop {
        tokio::select! {
            _ = edit.stop.cancelled() => return,
            _ = sleep(POLL) => {}
        }
        let mut local = edit.state.lock().await;
        if local.lease.is_none() {
            return;
        }
        let text = match drafts::read_local(&edit.local()).await {
            Ok(text) => text,
            Err(reason) => {
                local.observed = None;
                edit.publish(&app, "localError", true, Some(reason), local.saved_at);
                continue;
            }
        };
        let hash = format!("{:x}:", Sha256::digest(text.as_bytes()));
        let dirty = !local.stamp.starts_with(&hash);
        if edit.files.stop.is_cancelled() {
            local.observed = None;
            edit.publish(&app, "offline", dirty, None, local.saved_at);
            continue;
        }
        if unlocked(&app).is_err() {
            local.observed = None;
            edit.publish(&app, "locked", dirty, None, local.saved_at);
            continue;
        }
        if let Some(reason) = local.blocked.clone() {
            if edit.retry.swap(false, Ordering::Relaxed) {
                if reason == "storage"
                    && drafts::mark_synced(&db, &edit.key, &edit.dir, &edit.name, &local.stamp)
                        .await
                        .is_err()
                {
                    edit.publish(&app, "error", dirty, Some(reason), local.saved_at);
                    continue;
                }
                local.blocked = None;
                local.observed = None;
            } else {
                let status = if reason.split('|').next() == Some("changed") {
                    "conflict"
                } else {
                    "error"
                };
                edit.publish(&app, status, dirty, Some(reason), local.saved_at);
                continue;
            }
        }
        edit.retry.store(false, Ordering::Relaxed);
        if !dirty {
            local.observed = None;
            edit.publish(
                &app,
                if local.saved_at.is_some() {
                    "synced"
                } else {
                    "editing"
                },
                false,
                None,
                local.saved_at,
            );
            continue;
        }
        // Editors may truncate, replace or briefly remove a file during a save.
        // Wait for two matching snapshots before modifying the server.
        if local.observed.as_deref() != Some(hash.as_str()) {
            local.observed = Some(hash);
            edit.publish(&app, "pending", true, None, local.saved_at);
            continue;
        }
        edit.publish(&app, "syncing", true, None, local.saved_at);
        match upload(&app, &db, &edit, &local.stamp, text).await {
            Ok(doc) => {
                local.stamp = doc.stamp;
                local.observed = None;
                local.saved_at = Some(now_ms());
                if drafts::mark_synced(&db, &edit.key, &edit.dir, &edit.name, &local.stamp)
                    .await
                    .is_err()
                {
                    local.blocked = Some("storage".into());
                    edit.publish(&app, "error", false, local.blocked.clone(), local.saved_at);
                } else {
                    edit.publish(&app, "synced", false, None, local.saved_at);
                }
            }
            Err(reason) => {
                local.observed = None;
                if reason == "localChanged" || reason == "local" {
                    edit.publish(&app, "pending", true, None, local.saved_at);
                } else if reason == "locked" || reason == "closed" {
                    edit.publish(
                        &app,
                        if reason == "locked" {
                            "locked"
                        } else {
                            "offline"
                        },
                        true,
                        None,
                        local.saved_at,
                    );
                } else {
                    let status = if reason.split('|').next() == Some("changed") {
                        "conflict"
                    } else {
                        "error"
                    };
                    local.blocked = Some(reason.clone());
                    edit.publish(&app, status, true, Some(reason), local.saved_at);
                }
            }
        }
    }
}

#[tauri::command]
pub fn external_edit_retry(edits: State<'_, ExternalEdits>, token: String) -> Result {
    let edit = edits.get(&token)?;
    if edit.files.stop.is_cancelled() {
        return Err("closed".into());
    }
    edit.retry.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub async fn external_edit_reopen(
    edits: State<'_, ExternalEdits>,
    token: String,
    editor: Choice,
) -> Result {
    let edit = edits.get(&token)?;
    let local = edit.state.lock().await;
    if local.lease.is_none() {
        return Err("stale".into());
    }
    let program = editor.resolve()?;
    drafts::read_local(&edit.local()).await?;
    launch(&editor, &program, &edit.local())
}

#[tauri::command]
pub async fn external_edit_finish(
    app: AppHandle,
    db: State<'_, Storage>,
    edits: State<'_, ExternalEdits>,
    token: String,
) -> Result<bool> {
    let edit = edits.get(&token)?;
    let mut local = edit.state.lock().await;
    if local.lease.is_none() {
        return Err("stale".into());
    }
    let stamp = local.stamp.clone();
    match drafts::finish_active(
        &db,
        &edit.key,
        &edit.dir,
        &edit.name,
        &stamp,
        &mut local.copy_removed,
    )
    .await
    {
        Ok(retained) => {
            edit.stop.cancel();
            drop(local.lease.take());
            let _ = std::fs::remove_file(edit.dir.join("active"));
            let _ = std::fs::remove_dir(&edit.dir);
            edits.entries.lock().map_err(|_| "busy")?.remove(&token);
            let _ = app.emit("external-edits-changed", ());
            Ok(retained)
        }
        Err(reason) => {
            local.blocked = Some(reason.clone());
            edit.publish(&app, "error", true, Some(reason.clone()), local.saved_at);
            Err(reason)
        }
    }
}
