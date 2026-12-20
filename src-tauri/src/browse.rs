use crate::session::Result;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tokio::fs;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    pub size: u64,
    pub special: bool,
    pub size_known: bool,
    pub modified: Option<u64>,
    pub permissions: Option<u32>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub owner: Option<String>,
    pub group: Option<String>,
    pub symlink: bool,
    pub readonly: Option<bool>,
}

#[derive(Serialize)]
pub struct Listing {
    pub path: String,
    pub parent: Option<String>,
    pub items: Vec<Entry>,
}

pub fn linked(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

pub fn path_text(p: &Path) -> Result<String> {
    p.to_str().map(str::to_owned).ok_or_else(|| "path".into())
}

#[tauri::command]
pub async fn choose_directory() -> Option<String> {
    let selected = rfd::AsyncFileDialog::new().pick_folder().await?;
    selected.path().to_str().map(str::to_owned)
}

#[tauri::command]
pub async fn ls_local(path: PathBuf) -> Result<Listing> {
    if !path.is_absolute() {
        return Err("path".into());
    }
    let base = fs::symlink_metadata(&path).await.map_err(|_| "local")?;
    if !base.is_dir() || linked(&base) {
        return Err("special".into());
    }
    let mut dir = fs::read_dir(&path).await.map_err(|_| "local")?;
    let mut items = Vec::new();
    while let Some(entry) = dir.next_entry().await.map_err(|_| "local")? {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Ok(meta) = fs::symlink_metadata(entry.path()).await else {
            items.push(Entry {
                name,
                special: true,
                ..Entry::default()
            });
            continue;
        };
        #[cfg(unix)]
        let (permissions, uid, gid) = {
            use std::os::unix::fs::MetadataExt;
            (Some(meta.mode()), Some(meta.uid()), Some(meta.gid()))
        };
        #[cfg(not(unix))]
        let (permissions, uid, gid) = (None, None, None);
        let item = Entry {
            name,
            dir: meta.is_dir(),
            size: meta.len(),
            special: linked(&meta) || !(meta.is_file() || meta.is_dir()),
            size_known: true,
            modified: meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs()),
            symlink: linked(&meta),
            readonly: Some(meta.permissions().readonly()),
            permissions,
            uid,
            gid,
            ..Entry::default()
        };
        items.push(item);
    }
    items.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.cmp(&b.name)));
    Ok(Listing {
        path: path_text(&path)?,
        parent: path.parent().map(path_text).transpose()?,
        items,
    })
}
