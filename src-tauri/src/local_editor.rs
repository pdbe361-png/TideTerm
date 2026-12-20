use crate::session::Result;
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    Notepad,
    Vscode,
    NotepadPlusPlus,
    Custom,
}

#[derive(Default, Deserialize)]
pub struct Choice {
    pub kind: Kind,
    #[serde(default)]
    pub path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Available {
    notepad: bool,
    vscode: bool,
    notepad_plus_plus: bool,
}

fn executable(path: &Path) -> bool {
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|part| part.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        if !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        {
            return false;
        }
    }
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file() && !crate::browse::linked(&meta))
}

fn installed(folder: &str, file: &str) -> Option<PathBuf> {
    let local = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .map(|base| base.join("Programs"));
    let roots = local.into_iter().chain(
        ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
            .into_iter()
            .filter_map(env::var_os)
            .map(PathBuf::from),
    );
    for root in roots {
        let path = root.join(folder).join(file);
        if executable(&path) {
            return Some(path);
        }
    }
    for directory in env::split_paths(&env::var_os("PATH").unwrap_or_default()) {
        let direct = directory.join(file);
        if executable(&direct) {
            return Some(direct);
        }
        // The VS Code installer usually adds its bin directory, containing code.cmd.
        if directory
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("bin"))
        {
            if let Some(parent) = directory.parent() {
                let path = parent.join(file);
                if executable(&path) {
                    return Some(path);
                }
            }
        }
    }
    None
}

impl Choice {
    pub fn resolve(&self) -> Result<PathBuf> {
        let candidate = match self.kind {
            Kind::Notepad => env::var_os("SystemRoot")
                .map(PathBuf::from)
                .map(|root| root.join("System32").join("notepad.exe")),
            Kind::Vscode => installed("Microsoft VS Code", "Code.exe"),
            Kind::NotepadPlusPlus => installed("Notepad++", "notepad++.exe"),
            Kind::Custom => Some(PathBuf::from(&self.path)),
        };
        candidate
            .filter(|path| executable(path))
            .ok_or_else(|| "editorUnavailable".into())
    }

    pub fn launch(&self, program: &Path, file: &Path) -> Result<()> {
        self.launch_file(program, file, false)
    }

    pub fn launch_shared(&self, program: &Path, file: &Path) -> Result<()> {
        self.launch_file(program, file, true)
    }

    fn launch_file(&self, program: &Path, file: &Path, reuse: bool) -> Result<()> {
        let mut command = Command::new(program);
        if matches!(self.kind, Kind::Vscode) {
            command.arg(if reuse {
                "--reuse-window"
            } else {
                "--new-window"
            });
        }
        command.arg(file).spawn().map_err(|_| "editorLaunch")?;
        Ok(())
    }
}

#[tauri::command]
pub fn local_editors() -> Available {
    Available {
        notepad: Choice::default().resolve().is_ok(),
        vscode: installed("Microsoft VS Code", "Code.exe").is_some(),
        notepad_plus_plus: installed("Notepad++", "notepad++.exe").is_some(),
    }
}

#[tauri::command]
pub async fn choose_local_editor() -> Result<Option<String>> {
    let selected = rfd::AsyncFileDialog::new()
        .add_filter("Executable", &["exe"])
        .pick_file()
        .await;
    selected
        .map(|file| {
            if !executable(file.path()) {
                return Err("editorUnavailable".into());
            }
            crate::browse::path_text(file.path())
        })
        .transpose()
}

pub fn valid_copy_name(name: &str) -> bool {
    crate::plan::safe_name(name)
        && name.encode_utf16().count() <= 120
        && !name.eq_ignore_ascii_case("active")
}

pub fn copy_name(remote: &str) -> String {
    let name = remote.rsplit('/').next().unwrap_or("");
    // VS Code treats workspace descriptors passed on its command line as workspaces.
    if name.to_ascii_lowercase().ends_with(".code-workspace") {
        return "draft.json".into();
    }
    if valid_copy_name(name) {
        return name.into();
    }
    let extension = name.rsplit_once('.').map(|(_, ext)| ext);
    if let Some(ext) = extension.filter(|ext| {
        !ext.is_empty() && ext.len() <= 12 && ext.bytes().all(|byte| byte.is_ascii_alphanumeric())
    }) {
        return format!("draft.{ext}");
    }
    "draft.txt".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_copy_names_keep_valid_names_and_safe_extensions() {
        for (remote, expected) in [
            ("/etc/nginx/site.conf", "site.conf"),
            ("/etc/.env", ".env"),
            ("/app/配置 file.yaml", "配置 file.yaml"),
            ("/app/active", "draft.txt"),
            ("/app/CON.json", "draft.json"),
            ("/app/bad:name.py", "draft.py"),
            ("/app/settings.code-workspace", "draft.json"),
            ("/app/..", "draft.txt"),
        ] {
            assert_eq!(copy_name(remote), expected);
            assert!(valid_copy_name(expected));
        }
        assert_eq!(copy_name(&format!("/{}.js", "x".repeat(200))), "draft.js");
    }

    #[test]
    fn custom_program_requires_an_existing_absolute_regular_exe() {
        let directory = tempfile::tempdir().unwrap();
        let exe = directory.path().join("Sample editor.EXE");
        let script = directory.path().join("Sample editor.cmd");
        fs::write(&exe, b"fixture").unwrap();
        fs::write(&script, b"fixture").unwrap();
        for path in [
            script,
            directory.path().join("missing.exe"),
            PathBuf::from("relative.exe"),
        ] {
            assert!(Choice {
                kind: Kind::Custom,
                path: path.to_string_lossy().into_owned()
            }
            .resolve()
            .is_err());
        }
        assert_eq!(
            Choice {
                kind: Kind::Custom,
                path: exe.to_string_lossy().into_owned()
            }
            .resolve()
            .unwrap(),
            exe
        );
    }
}
