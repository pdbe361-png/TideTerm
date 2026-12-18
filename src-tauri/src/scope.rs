//! Independent data locations. The existing default location and credential
//! namespace stay compatible with all earlier versions.
use crate::session::Result;
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use tauri::State;

#[derive(Clone, Default)]
pub struct Options {
    pub portable: bool,
    pub name: String,
    pub entry: Option<String>,
}

fn valid_name(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 32
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    !matches!(
        lower.as_str(),
        "con"
            | "prn"
            | "aux"
            | "nul"
            | "com1"
            | "com2"
            | "com3"
            | "com4"
            | "com5"
            | "com6"
            | "com7"
            | "com8"
            | "com9"
            | "lpt1"
            | "lpt2"
            | "lpt3"
            | "lpt4"
            | "lpt5"
            | "lpt6"
            | "lpt7"
            | "lpt8"
            | "lpt9"
    )
}

impl Options {
    pub fn parse() -> Result<Self> {
        let mut options = Self::default();
        let mut args = std::env::args().skip(1).peekable();
        while let Some(flag) = args.next() {
            match flag.as_str() {
                "--portable" => options.portable = true,
                "--profile" => {
                    let name = args.next().ok_or("profile")?;
                    if !valid_name(&name) {
                        return Err("profile".into());
                    }
                    options.name = name.to_ascii_lowercase();
                }
                "--tideterm-window" => {
                    options.entry = Some(if args.peek().is_some_and(|s| !s.starts_with("--")) {
                        args.next().unwrap_or_default()
                    } else {
                        String::new()
                    })
                }
                _ => {}
            }
        }
        Ok(options)
    }
    pub fn isolated(&self) -> bool {
        self.portable || !self.name.is_empty()
    }
    fn directory(&self, default: &Path) -> std::io::Result<(PathBuf, PathBuf)> {
        let base = if self.portable {
            std::env::current_exe()?
                .parent()
                .ok_or_else(|| std::io::Error::other("portable path"))?
                .join("TideTerm-data")
        } else {
            default.to_path_buf()
        };
        let directory = if self.name.is_empty() {
            base.clone()
        } else {
            base.join("profiles").join(&self.name)
        };
        Ok((base, directory))
    }
    pub fn early_webview_directory(&self) -> std::io::Result<Option<PathBuf>> {
        if !self.isolated() {
            return Ok(None);
        }
        #[cfg(debug_assertions)]
        if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
            return Ok(None);
        }
        let default = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .ok_or_else(|| std::io::Error::other("local app data"))?
            .join("local.tideterm.desktop");
        let (_, directory) = self.directory(&default)?;
        prepare(&directory)?;
        Ok(Some(directory.join("webview")))
    }
    pub fn args_for(&self, child: &mut Command) {
        if self.portable {
            child.arg("--portable");
        }
        if !self.name.is_empty() {
            child.arg("--profile").arg(&self.name);
        }
    }
}

fn prepare(directory: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(directory)?;
    // A profile must not redirect into another profile through a reparse point.
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        for component in [Some(directory), directory.parent()].into_iter().flatten() {
            if std::fs::symlink_metadata(component)?.file_attributes() & 0x400 != 0 {
                return Err(std::io::Error::other(
                    "profile directory is a reparse point",
                ));
            }
        }
    }
    Ok(())
}

pub struct Scope {
    pub options: Options,
    default: PathBuf,
    base: PathBuf,
    directory: PathBuf,
}
impl Scope {
    pub fn new(options: Options, default: &Path) -> std::io::Result<Self> {
        let (base, directory) = options.directory(default)?;
        if options.isolated() {
            prepare(&base)?;
            prepare(&directory)?;
        }
        Ok(Self {
            options,
            default: default.to_owned(),
            base,
            directory,
        })
    }
    pub fn directory(&self) -> &Path {
        &self.directory
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    portable: bool,
    name: String,
    directory: String,
    profiles: Vec<String>,
    version: &'static str,
}

#[tauri::command]
pub fn scope_info(scope: State<'_, Scope>) -> Info {
    let mut profiles = std::fs::read_dir(scope.base.join("profiles"))
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let entry = entry.ok()?;
            if !entry.file_type().ok()?.is_dir() {
                return None;
            }
            let name = entry.file_name().into_string().ok()?;
            valid_name(&name).then_some(name)
        })
        .collect::<Vec<_>>();
    profiles.sort();
    Info {
        portable: scope.options.portable,
        name: scope.options.name.clone(),
        directory: scope.directory.to_string_lossy().into_owned(),
        profiles,
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
pub fn open_scope(scope: State<'_, Scope>, portable: bool, name: String) -> Result<u32> {
    if !name.is_empty() && !valid_name(&name) {
        return Err("profile".into());
    }
    let name = name.to_ascii_lowercase();
    if portable == scope.options.portable && name == scope.options.name {
        return Err("same".into());
    }
    let options = Options {
        portable,
        name,
        entry: None,
    };
    let target = Scope::new(options.clone(), &scope.default).map_err(|_| "profile")?;
    if options.isolated() {
        tempfile::Builder::new()
            .prefix(".tideterm-write-")
            .tempfile_in(target.directory())
            .map_err(|_| "profile")?;
    }
    let mut child = Command::new(std::env::current_exe().map_err(|_| "window")?);
    child.env_remove("WEBVIEW2_USER_DATA_FOLDER");
    options.args_for(&mut child);
    crate::window::test_child(&mut child);
    child
        .spawn()
        .map(|child| child.id())
        .map_err(|_| "window".into())
}

#[cfg(test)]
mod tests {
    #[test]
    fn valid_profile_names() {
        for value in [
            "",
            "..",
            "../escape",
            "a/b",
            "a\\b",
            "c:",
            "CON",
            "Lpt1",
            "bad name",
        ] {
            assert!(!super::valid_name(value));
        }
        assert!(super::valid_name("production_1"));
        assert!(super::valid_name("dev-02"));
    }
}
