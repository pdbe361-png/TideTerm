use crate::{
    drafts, file_state,
    local_editor::Choice,
    remote::{self, Document, EXTERNAL_LIMIT as LIMIT},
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
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

const MAX_EDITS: usize = 16;
const POLL: Duration = Duration::from_millis(650);
const FULL_SCAN_INTERVAL: Duration = Duration::from_secs(10);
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
    target: Id,
    files: Arc<Files>,
    lease: Option<File>,
    stamp: String,
    signature: Option<LocalSignature>,
    scanned_at: Instant,
    dirty: bool,
    observed: Option<String>,
    blocked: Option<String>,
    saved_at: Option<u64>,
    copy_removed: bool,
}

#[derive(PartialEq, Eq)]
struct LocalSignature {
    len: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
}

async fn local_signature(path: &Path) -> Option<LocalSignature> {
    let folder = tokio::fs::symlink_metadata(path.parent()?).await.ok()?;
    let file = tokio::fs::symlink_metadata(path).await.ok()?;
    if !folder.is_dir()
        || crate::browse::linked(&folder)
        || !file.is_file()
        || crate::browse::linked(&file)
    {
        return None;
    }
    Some(LocalSignature {
        len: file.len(),
        modified: file.modified().ok()?,
        created: file.created().ok(),
    })
}

struct Edit {
    key: String,
    scope: String,
    path: String,
    dir: PathBuf,
    name: String,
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
    restore: Option<bool>,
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
        let local = existing.state.lock().await;
        if local.target != id || local.files.stop.is_cancelled() {
            return Err("editOffline".into());
        }
        if local.lease.is_none() {
            return Err("stale".into());
        }
        writable(&app, &files)?;
        drafts::read_local(&existing.local()).await?;
        launch(&editor, &program, &existing.local())?;
        return existing.view();
    }
    let retained = drafts::retained(&db, &key).await?;
    if retained.is_some() && restore != Some(true) {
        return Err("draftAvailable".into());
    }
    if retained.is_none() && restore == Some(true) {
        return Err("stale".into());
    }
    let doc = read_remote(&files, &path).await?;
    writable(&app, &files)?;
    let profile = files.profile.get().ok_or("closed")?;
    let label = format!("{}@{}:{}", profile.user, profile.host, profile.port);
    let name = crate::local_editor::copy_name(&path);
    let (lease, dir, rollback) = if let Some(draft) = &retained {
        let (lease, dir, record) = drafts::register_restored(&db, &key, &name, draft)
            .await?
            .into_parts();
        (lease, dir, Some(record))
    } else {
        let (lease, dir, _) = drafts::register(&db, &scope, &path, &doc.stamp, &name).await?;
        (lease, dir, None)
    };
    let baseline = retained
        .as_ref()
        .map_or_else(|| doc.stamp.clone(), |draft| draft.stamp.clone());
    let contents = retained
        .as_ref()
        .map_or(doc.text.as_str(), |draft| draft.text.as_str());
    let conflict = baseline != doc.stamp;
    let encoding = crate::text_encoding::Encoding::from_stamp(&baseline);
    let dirty = !baseline.starts_with(&crate::text_encoding::hash_for_stamp(
        &baseline, contents, LIMIT,
    )?);
    let file = dir.path().join(&name);
    let opened = async {
        tokio::fs::write(&file, encoding.encode(contents, true, LIMIT)?)
            .await
            .map_err(|_| "local")?;
        writable(&app, &files)?;
        launch(&editor, &program, &file)
    }
    .await;
    if let Err(reason) = opened {
        drop(lease);
        if dir.close().is_ok() {
            if let Some((previous, registered)) = rollback {
                let _ = drafts::rollback_restored(&db, &key, previous, registered).await;
            } else {
                let _ = drafts::remove(&db, &key).await;
            }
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
        status: if conflict {
            "conflict"
        } else if dirty {
            "pending"
        } else {
            "editing"
        },
        dirty,
        reason: conflict.then(|| "changed".into()),
        saved_at: None,
    };
    let edit = Arc::new(Edit {
        key,
        scope,
        path,
        dir,
        name,
        state: tokio::sync::Mutex::new(LocalState {
            target: id,
            files,
            lease: Some(lease),
            stamp: baseline,
            signature: None,
            scanned_at: Instant::now(),
            dirty,
            observed: None,
            blocked: conflict.then(|| "changed".into()),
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
    files: &Files,
    stamp: &str,
    text: String,
) -> Result<Document> {
    let _permit = UPLOADS.acquire().await.map_err(|_| "closed")?;
    if edit.stop.is_cancelled() {
        return Err("closed".into());
    }
    writable(app, files)?;
    if drafts::read_local(&edit.local()).await? != text {
        return Err("localChanged".into());
    }
    if file_state::scope(files, db).await? != edit.scope {
        return Err("stale".into());
    }
    let work = async {
        let cli = files.connect().await?;
        let result = async {
            crate::actions::parent(&cli, &edit.path).await?;
            let (doc, meta) = remote::read(&cli, &edit.path, LIMIT).await?;
            if doc.stamp != stamp {
                return Err("changed".into());
            }
            if drafts::read_local(&edit.local()).await? != text {
                return Err("localChanged".into());
            }
            writable(app, files)?;
            crate::audit::record(
                db,
                crate::audit::Event::FileChange,
                files.profile.get().map(|p| p.id.as_str()),
            )
            .await;
            let history = crate::editor_versions::record(
                db,
                files,
                &edit.path,
                None,
                &doc.stamp,
                &doc.text,
                doc.encoding,
            )
            .await
            .is_ok();
            let mut saved = remote::replace(
                &cli,
                &edit.path,
                text,
                stamp.to_owned(),
                doc.encoding,
                meta,
                LIMIT,
                || {
                    if edit.stop.is_cancelled() {
                        return Err("closed".into());
                    }
                    writable(app, files)
                },
            )
            .await?;
            saved.history_saved = Some(history);
            Ok(saved)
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
        let offline = local.files.stop.is_cancelled();
        let locked = unlocked(&app).is_err();
        let retry = edit.retry.load(Ordering::Relaxed);
        let needs_upload_snapshot =
            !offline && !locked && (retry || local.dirty && local.blocked.is_none());
        let signature = local_signature(&edit.local()).await;
        // Idle files only need metadata polling. Full periodic reads also
        // catch edits that preserve file size and modification time.
        let scanned = if !needs_upload_snapshot
            && signature.is_some()
            && signature == local.signature
            && local.scanned_at.elapsed() < FULL_SCAN_INTERVAL
        {
            None
        } else {
            let text = match drafts::read_local(&edit.local()).await {
                Ok(text) => text,
                Err(reason) => {
                    local.signature = None;
                    local.dirty = true;
                    local.observed = None;
                    edit.publish(&app, "localError", true, Some(reason), local.saved_at);
                    continue;
                }
            };
            let hash = match crate::text_encoding::hash_for_stamp(&local.stamp, &text, LIMIT) {
                Ok(hash) => hash,
                Err(reason) => {
                    local.dirty = true;
                    local.observed = None;
                    edit.publish(&app, "localError", true, Some(reason), local.saved_at);
                    continue;
                }
            };
            local.dirty = !local.stamp.starts_with(&hash);
            local.signature = signature;
            local.scanned_at = Instant::now();
            Some((text, hash))
        };
        let dirty = local.dirty;
        if offline {
            local.observed = None;
            edit.publish(&app, "offline", dirty, None, local.saved_at);
            continue;
        }
        if locked {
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
        let Some((text, hash)) = scanned else {
            continue;
        };
        // Editors may truncate, replace or briefly remove a file during a save.
        // Wait for two matching snapshots before modifying the server.
        if local.observed.as_deref() != Some(hash.as_str()) {
            local.observed = Some(hash);
            edit.publish(&app, "pending", true, None, local.saved_at);
            continue;
        }
        edit.publish(&app, "syncing", true, None, local.saved_at);
        match upload(&app, &db, &edit, &local.files, &local.stamp, text).await {
            Ok(doc) => {
                local.stamp = doc.stamp;
                local.signature = None;
                local.dirty = false;
                local.observed = None;
                local.saved_at = Some(now_ms());
                if drafts::mark_synced(&db, &edit.key, &edit.dir, &edit.name, &local.stamp)
                    .await
                    .is_err()
                {
                    local.blocked = Some("storage".into());
                    edit.publish(&app, "error", false, local.blocked.clone(), local.saved_at);
                } else {
                    edit.publish(
                        &app,
                        "synced",
                        false,
                        (doc.history_saved == Some(false)).then(|| "historyStorage".into()),
                        local.saved_at,
                    );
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
pub async fn external_edit_retry(edits: State<'_, ExternalEdits>, token: String) -> Result {
    let edit = edits.get(&token)?;
    let local = edit.state.lock().await;
    if local.files.stop.is_cancelled() || local.lease.is_none() {
        return Err("closed".into());
    }
    edit.retry.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub async fn external_edit_rebind(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    db: State<'_, Storage>,
    edits: State<'_, ExternalEdits>,
    token: String,
    id: Id,
) -> Result<EditView> {
    let edit = edits.get(&token)?;
    let files = sessions.files(&id)?;
    writable(&app, &files)?;
    if file_state::scope(&files, &db).await? != edit.scope {
        return Err("stale".into());
    }
    let mut local = edit.state.lock().await;
    if local.lease.is_none() || (!local.files.stop.is_cancelled() && local.target != id) {
        return Err("busy".into());
    }
    let doc = read_remote(&files, &edit.path).await?;
    let text = drafts::read_local(&edit.local()).await?;
    writable(&app, &files)?;
    let dirty = !local
        .stamp
        .starts_with(&crate::text_encoding::hash_for_stamp(
            &local.stamp,
            &text,
            LIMIT,
        )?);
    let conflict = local.stamp != doc.stamp;
    local.files = files;
    local.target = id.clone();
    local.signature = None;
    local.dirty = dirty;
    local.observed = None;
    local.blocked = if conflict {
        Some("changed".into())
    } else {
        local.blocked.take().filter(|reason| reason == "storage")
    };
    if let Ok(mut view) = edit.view.lock() {
        view.target = id;
    }
    edit.publish(
        &app,
        if conflict {
            "conflict"
        } else if dirty {
            "pending"
        } else {
            "editing"
        },
        dirty,
        local.blocked.clone(),
        local.saved_at,
    );
    let _ = app.emit("external-edits-changed", ());
    edit.view()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditComparison {
    remote: String,
    local: String,
    remote_stamp: String,
    local_hash: String,
}

#[tauri::command]
pub async fn external_edit_compare(
    app: AppHandle,
    db: State<'_, Storage>,
    edits: State<'_, ExternalEdits>,
    token: String,
) -> Result<EditComparison> {
    let edit = edits.get(&token)?;
    let local = edit.state.lock().await;
    if local.lease.is_none() {
        return Err("stale".into());
    }
    writable(&app, &local.files)?;
    if file_state::scope(&local.files, &db).await? != edit.scope {
        return Err("stale".into());
    }
    let doc = read_remote(&local.files, &edit.path).await?;
    let text = drafts::read_local(&edit.local()).await?;
    writable(&app, &local.files)?;
    Ok(EditComparison {
        remote: doc.text,
        remote_stamp: doc.stamp,
        local_hash: format!("{:x}", Sha256::digest(text.as_bytes())),
        local: text,
    })
}

#[tauri::command]
pub async fn external_edit_accept(
    app: AppHandle,
    db: State<'_, Storage>,
    edits: State<'_, ExternalEdits>,
    token: String,
    remote_stamp: String,
    local_hash: String,
) -> Result<EditView> {
    let edit = edits.get(&token)?;
    let mut local = edit.state.lock().await;
    if local.lease.is_none() {
        return Err("stale".into());
    }
    writable(&app, &local.files)?;
    let text = drafts::read_local(&edit.local()).await?;
    if format!("{:x}", Sha256::digest(text.as_bytes())) != local_hash {
        return Err("localChanged".into());
    }
    if file_state::scope(&local.files, &db).await? != edit.scope {
        return Err("stale".into());
    }
    let current = read_remote(&local.files, &edit.path).await?;
    if current.stamp != remote_stamp {
        return Err("changed".into());
    }
    edit.publish(&app, "syncing", true, None, local.saved_at);
    let result = if current.text == text {
        Ok(current)
    } else {
        upload(&app, &db, &edit, &local.files, &remote_stamp, text).await
    };
    match result {
        Ok(doc) => {
            local.stamp = doc.stamp;
            local.signature = None;
            local.dirty = false;
            local.observed = None;
            local.saved_at = Some(now_ms());
            local.blocked = None;
            if drafts::mark_synced(&db, &edit.key, &edit.dir, &edit.name, &local.stamp)
                .await
                .is_err()
            {
                local.blocked = Some("storage".into());
                edit.publish(&app, "error", false, local.blocked.clone(), local.saved_at);
                return Err("storage".into());
            }
            edit.publish(&app, "synced", false, None, local.saved_at);
            edit.view()
        }
        Err(reason) => {
            local.observed = None;
            local.blocked = Some(reason.clone());
            edit.publish(
                &app,
                if reason.split('|').next() == Some("changed") {
                    "conflict"
                } else {
                    "error"
                },
                true,
                Some(reason.clone()),
                local.saved_at,
            );
            Err(reason)
        }
    }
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
