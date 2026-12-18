//! Explicit, read-only release lookup and local package verification.
use crate::session::Result;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tokio::io::AsyncReadExt;

const RELEASES_API: &str = "https://api.github.com/repos/pdbe361-png/TideTerm/releases/latest";

#[derive(Serialize)]
pub struct Update {
    available: bool,
    version: Option<String>,
}

fn version(value: &str) -> Option<[u32; 3]> {
    let pieces = value
        .trim_start_matches('v')
        .split('.')
        .map(str::parse::<u32>)
        .collect::<std::result::Result<Vec<_>, _>>()
        .ok()?;
    pieces.try_into().ok()
}

fn parse_update(body: &str, status: &str) -> Result<Update> {
    if status == "404" {
        return Ok(Update {
            available: false,
            version: None,
        });
    }
    if status != "200" {
        return Err("network".into());
    }
    let raw: serde_json::Value = serde_json::from_str(body).map_err(|_| "format")?;
    let tag = raw["tag_name"].as_str().ok_or("format")?;
    if tag.len() > 32 {
        return Err("format".into());
    }
    let candidate = version(tag).ok_or("format")?;
    let current = version(env!("CARGO_PKG_VERSION")).ok_or("format")?;
    Ok(Update {
        available: candidate > current,
        version: Some(tag.trim_start_matches('v').to_owned()),
    })
}

#[tauri::command]
pub async fn check_release() -> Result<Update> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        let body = std::fs::read_to_string(PathBuf::from(dir).join("release-fixture.json"))
            .map_err(|_| "network")?;
        return parse_update(&body, "200");
    }
    tokio::task::spawn_blocking(|| {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let system = std::env::var_os("SystemRoot")
                .map(PathBuf::from)
                .ok_or("network")?;
            let output = std::process::Command::new(system.join("System32").join("curl.exe"))
                .args([
                    "--disable",
                    "--silent",
                    "--show-error",
                    "--proto",
                    "=https",
                    "--connect-timeout",
                    "4",
                    "--max-time",
                    "9",
                    "--max-filesize",
                    "262144",
                    "--header",
                    "Accept: application/vnd.github+json",
                    "--user-agent",
                    concat!("TideTerm/", env!("CARGO_PKG_VERSION")),
                    "--write-out",
                    "\n%{http_code}",
                    RELEASES_API,
                ])
                .creation_flags(0x08000000)
                .output()
                .map_err(|_| "network")?;
            if !output.status.success() || output.stdout.len() > 262149 {
                return Err("network".into());
            }
            let text = String::from_utf8(output.stdout).map_err(|_| "format")?;
            let (body, status) = text.rsplit_once('\n').ok_or("format")?;
            parse_update(body, status.trim())
        }
        #[cfg(not(windows))]
        Err("unavailable".into())
    })
    .await
    .map_err(|_| "network")?
}

#[derive(Serialize)]
pub struct Verification {
    name: String,
    sha256: String,
    matched: bool,
}

#[tauri::command]
pub async fn verify_release(
    expected: String,
    test_path: Option<String>,
) -> Result<Option<Verification>> {
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid".into());
    }
    #[cfg(debug_assertions)]
    let path = if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
        test_path.map(PathBuf::from)
    } else {
        None
    };
    #[cfg(not(debug_assertions))]
    let path: Option<PathBuf> = {
        let _ = test_path;
        None
    };
    let path = match path {
        Some(path) => path,
        None => match rfd::AsyncFileDialog::new()
            .add_filter("TideTerm package", &["exe", "zip"])
            .pick_file()
            .await
        {
            Some(file) => file.path().to_owned(),
            None => return Ok(None),
        },
    };
    let mut file = tokio::fs::File::open(&path).await.map_err(|_| "file")?;
    let metadata = file.metadata().await.map_err(|_| "file")?;
    const LIMIT: u64 = 1024 * 1024 * 1024;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return Err("file".into());
    }
    let mut digest = Sha256::new();
    let mut total = 0u64;
    let mut buffer = vec![0u8; 128 * 1024];
    loop {
        let size = file.read(&mut buffer).await.map_err(|_| "file")?;
        if size == 0 {
            break;
        }
        total += size as u64;
        if total > LIMIT {
            return Err("file".into());
        }
        digest.update(&buffer[..size]);
    }
    let sha256 = format!("{:x}", digest.finalize());
    Ok(Some(Verification {
        name: path
            .file_name()
            .and_then(|v| v.to_str())
            .unwrap_or("package")
            .into(),
        matched: sha256.eq_ignore_ascii_case(&expected),
        sha256,
    }))
}
