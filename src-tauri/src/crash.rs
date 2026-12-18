use crate::{
    organizer::{Detail, Item},
    protection,
    session::Result,
    storage::Storage,
};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::State;
use uuid::Uuid;

pub struct Windows {
    folder: PathBuf,
    id: Uuid,
    guard: Mutex<Option<File>>,
}
#[derive(serde::Serialize)]
pub struct Pending {
    key: String,
    layout: Detail,
}
fn validate(detail: Detail) -> Result<Detail> {
    if !matches!(detail, Detail::Layout { .. }) {
        return Err("layout".into());
    }
    let item = Item {
        id: Uuid::nil().to_string(),
        name: "window".into(),
        rev: 1,
        detail,
    };
    item.validate()?;
    Ok(item.detail)
}
fn lock(path: &Path) -> Result<File> {
    let f = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|_| "storage")?;
    f.try_lock().map_err(|_| "busy")?;
    Ok(f)
}
impl Windows {
    pub fn new(base: &Path) -> Self {
        let folder = base.join("windows");
        let id = Uuid::new_v4();
        let guard = fs::create_dir_all(&folder)
            .ok()
            .and_then(|_| lock(&folder.join(format!("{id}.lock"))).ok());
        Self {
            folder,
            id,
            guard: Mutex::new(guard),
        }
    }
    fn data(&self, id: Uuid) -> PathBuf {
        self.folder.join(format!("{id}.layout"))
    }
    fn marker(&self, id: Uuid) -> PathBuf {
        self.folder.join(format!("{id}.lock"))
    }
    pub fn finish(&self) {
        if let Ok(mut guard) = self.guard.lock() {
            if guard.is_none() {
                return;
            }
            let _ = fs::remove_file(self.data(self.id));
            guard.take();
            let _ = fs::remove_file(self.marker(self.id));
        }
    }
    fn save(&self, layout: Option<Detail>) -> Result {
        let _guard = self.guard.lock().map_err(|_| "busy")?;
        if _guard.is_none() {
            return Err("closed".into());
        }
        let path = self.data(self.id);
        let Some(layout) = layout else {
            return match fs::remove_file(path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                _ => Err("storage".into()),
            };
        };
        let data = serde_json::to_vec(&validate(layout)?).map_err(|_| "layout")?;
        let sealed =
            protection::seal(&format!("window:{}", self.id), &data).map_err(|_| "storage")?;
        let mut t = tempfile::NamedTempFile::new_in(&self.folder).map_err(|_| "storage")?;
        t.write_all(&sealed).map_err(|_| "storage")?;
        t.as_file().sync_all().map_err(|_| "storage")?;
        t.persist(path).map_err(|_| "storage")?;
        Ok(())
    }
    fn pending(&self) -> Result<Vec<Pending>> {
        let mut files = Vec::new();
        for entry in fs::read_dir(&self.folder).map_err(|_| "storage")?.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("lock") {
                continue;
            }
            let Some(id) = path
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|v| Uuid::parse_str(v).ok())
            else {
                continue;
            };
            if id == self.id {
                continue;
            }
            let Ok(guard) = lock(&path) else { continue };
            let data = self.data(id);
            if !data.exists() {
                drop(guard);
                let _ = fs::remove_file(path);
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&data) else {
                continue;
            };
            if !meta.is_file() || meta.len() > 256 * 1024 {
                continue;
            }
            files.push((meta.modified().ok(), id, guard));
        }
        files.sort_unstable_by_key(|v| std::cmp::Reverse(v.0));
        let mut list = Vec::new();
        for (_, id, guard) in files {
            let path = self.data(id);
            if list.len() >= 8 {
                if fs::remove_file(path).is_ok() {
                    drop(guard);
                    let _ = fs::remove_file(self.marker(id));
                }
                continue;
            }
            let Some(layout) = fs::read(path)
                .ok()
                .and_then(|v| protection::open(&format!("window:{id}"), &v).ok())
                .and_then(|v| serde_json::from_slice(&v).ok())
                .and_then(|l| validate(l).ok())
            else {
                continue;
            };
            list.push(Pending {
                key: id.to_string(),
                layout,
            })
        }
        Ok(list)
    }
    fn forget(&self, key: &str) -> Result {
        let id = Uuid::parse_str(key).map_err(|_| "invalid")?;
        if id == self.id {
            return Err("busy".into());
        }
        let path = self.marker(id);
        let guard = lock(&path)?;
        fs::remove_file(self.data(id)).map_err(|_| "stale")?;
        drop(guard);
        let _ = fs::remove_file(path);
        Ok(())
    }
}
#[tauri::command]
pub async fn checkpoint_window(
    state: State<'_, Windows>,
    db: State<'_, Storage>,
    layout: Option<Detail>,
) -> Result {
    if let Some(Detail::Layout { tabs, .. }) = &layout {
        let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM profiles")
            .fetch_all(&db.db)
            .await
            .map_err(|_| "storage")?;
        if tabs
            .iter()
            .filter_map(|s| s.strip_prefix("ssh:").or_else(|| s.strip_prefix("ssh-ro:")))
            .any(|key| !ids.iter().any(|v| v == key))
        {
            return Err("stale".into());
        }
    }
    state.save(layout)
}
#[tauri::command]
pub async fn pending_windows(
    state: State<'_, Windows>,
    dismiss: Option<String>,
) -> Result<Vec<Pending>> {
    if let Some(key) = dismiss {
        state.forget(&key)?;
    }
    state.pending()
}
#[cfg(all(windows, test))]
#[test]
fn t117_live_clean_unclean() {
    let temp = tempfile::tempdir().unwrap();
    let a = Windows::new(temp.path());
    let b = Windows::new(temp.path());
    let layout = || Detail::Layout {
        tabs: vec!["cmd".into()],
        active: 0,
        split: vec![],
        axis: "vertical".into(),
        ratio: 50,
        secondary: None,
    };
    a.save(Some(layout())).unwrap();
    assert!(b.pending().unwrap().is_empty());
    a.finish();
    assert!(b.pending().unwrap().is_empty());
    assert!(a.save(Some(layout())).is_err());
    let c = Windows::new(temp.path());
    assert!(c.save(Some(Detail::Script { body: "no".into() })).is_err());
    c.save(Some(layout())).unwrap();
    drop(c);
    let list = b.pending().unwrap();
    assert_eq!(list.len(), 1);
    b.forget(&list[0].key).unwrap();
    assert!(b.pending().unwrap().is_empty());
    b.finish();
}
