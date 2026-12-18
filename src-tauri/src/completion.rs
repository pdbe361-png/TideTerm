//! Read-only completion permissions live only on one authenticated transport.
use crate::{
    session::{Id, Result, Sessions},
    sftp::Files,
};
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Mutex, time::Duration};
use tauri::State;
use tokio::{sync::Semaphore, time::timeout};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Commands,
    Paths,
    Containers,
    Services,
}
#[derive(Serialize, Debug)]
pub struct Candidate {
    name: String,
    kind: &'static str,
}
struct Grant {
    key: String,
    allowed: HashSet<Source>,
    cancel: CancellationToken,
}
#[derive(Default)]
pub struct Gate {
    current: Mutex<Option<Grant>>,
    busy: tokio::sync::Mutex<()>,
}
impl Gate {
    fn replace(&self, stop: &CancellationToken, sources: Vec<Source>) -> Result<String> {
        let mut slot = self.current.lock().map_err(|_| "busy")?;
        if let Some(previous) = slot.take() {
            previous.cancel.cancel()
        }
        if sources.is_empty() {
            return Ok(String::new());
        }
        let key = Uuid::new_v4().to_string();
        *slot = Some(Grant {
            key: key.clone(),
            allowed: sources.into_iter().collect(),
            cancel: stop.child_token(),
        });
        Ok(key)
    }
    fn token(&self, key: &str, source: Source) -> Result<CancellationToken> {
        self.current
            .lock()
            .map_err(|_| "busy")?
            .as_ref()
            .filter(|g| g.key == key && g.allowed.contains(&source) && !g.cancel.is_cancelled())
            .map(|g| g.cancel.clone())
            .ok_or_else(|| "denied".into())
    }
}
#[tauri::command]
pub fn allow_hints(s: State<'_, Sessions>, id: Id, sources: Vec<Source>) -> Result<String> {
    let files = s.files(&id)?;
    if files.profile.get().is_none() || files.stop.is_cancelled() {
        return Err("closed".into());
    }
    files.hints.replace(&files.stop, sources)
}
// No user input in exec requests. Return only safe executable basenames.
const PROGRAMS: &str = r#"/bin/sh -c 'LC_ALL=C; export LC_ALL; IFS=:; set -f; set -- $PATH; set +f; unset IFS; n=0; for d do case "$d" in /*) ;; *) continue ;; esac; for f in "$d"/*; do n=$((n+1)); [ "$n" -le 8192 ] || exit 0; [ -f "$f" ] && [ -x "$f" ] || continue; b=${f##*/}; case "$b" in *[!a-zA-Z0-9_+.-]*) continue ;; esac; printf "%s\n" "$b"; done; done'"#;
const CONTAINERS: &str = r#"docker ps -a --format '{{.Names}}\t{{.State}}'"#;
const SERVICES:&str="LC_ALL=C SYSTEMD_COLORS=0 systemctl --no-pager --no-legend --plain --full list-units --type=service --all";
const MAX_BYTES: usize = 256 * 1024;
fn safe_name(name: &str) -> bool {
    name.len() <= 128
        && name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
}
fn parse(source: Source, bytes: &[u8]) -> Vec<Candidate> {
    let mut names = HashSet::new();
    let mut result = Vec::new();
    for raw in bytes.split(|b| *b == b'\n') {
        let Ok(line) = std::str::from_utf8(raw) else {
            continue;
        };
        let (name, kind) = match source {
            Source::Commands => (line, "command"),
            Source::Containers => {
                let Some((name, state)) = line.split_once('\t') else {
                    continue;
                };
                let kind = match state {
                    "running" => "running",
                    "paused" => "paused",
                    "created" | "exited" | "dead" => "stopped",
                    "restarting" | "removing" => "changing",
                    _ => continue,
                };
                (name, kind)
            }
            Source::Services => {
                let mut fields = line.split_ascii_whitespace();
                let (Some(name), Some("loaded"), Some(active), Some(_)) =
                    (fields.next(), fields.next(), fields.next(), fields.next())
                else {
                    continue;
                };
                if !name.ends_with(".service") {
                    continue;
                }
                let kind = match active {
                    "active" => "active",
                    "inactive" => "inactive",
                    "failed" => "failed",
                    "activating" | "deactivating" | "reloading" | "maintenance" => "changing",
                    _ => continue,
                };
                (name, kind)
            }
            Source::Paths => continue,
        };
        let valid = if source == Source::Services {
            safe_name(&name.replace('@', "_"))
        } else {
            safe_name(name)
        };
        if !valid || !names.insert(name) {
            continue;
        }
        result.push(Candidate {
            name: name.to_owned(),
            kind,
        });
        if result.len() >= 4096 {
            break;
        }
    }
    result
}
async fn exec(
    files: &Files,
    source: Source,
    command: &'static str,
    cancel: &CancellationToken,
) -> Result<Vec<Candidate>> {
    let handle = files.transport()?;
    let mut ch = handle.channel_open_session().await.map_err(|_| "exec")?;
    let work = async {
        ch.exec(true, command.as_bytes().to_vec())
            .await
            .map_err(|_| "exec")?;
        ch.eof().await.map_err(|_| "exec")?;
        let mut data = Vec::new();
        let mut code = None;
        let mut size = 0;
        while let Some(packet) = ch.wait().await {
            match packet {
                ChannelMsg::Data { data: part } => {
                    size += part.len();
                    if size > MAX_BYTES {
                        return Err("limit".into());
                    }
                    data.extend_from_slice(&part)
                }
                ChannelMsg::ExtendedData { data: part, .. } => {
                    size += part.len();
                    if size > MAX_BYTES {
                        return Err("limit".into());
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                ChannelMsg::Close => break,
                ChannelMsg::Failure => return Err("exec".into()),
                _ => {}
            }
        }
        if code != Some(0) {
            return Err("unavailable".into());
        }
        Ok(parse(source, &data))
    };
    let result = tokio::select! {
    biased;
    _=cancel.cancelled()=>Err("cancelled".into()),
    r=timeout(Duration::from_secs(4),work)=>r.map_err(|_|"timeout".to_string()).and_then(|v|v)
    };
    let _ = timeout(Duration::from_millis(400), ch.close()).await;
    result
}
static READERS: Semaphore = Semaphore::const_new(4);
#[tauri::command]
pub async fn read_hints(
    s: State<'_, Sessions>,
    id: Id,
    key: String,
    source: Source,
    folder: Option<String>,
) -> Result<Vec<Candidate>> {
    let files = s.files(&id)?;
    let token = files.hints.token(&key, source)?;
    let _lock = files.hints.busy.try_lock().map_err(|_| "busy")?;
    let _permit = READERS.try_acquire().map_err(|_| "busy")?;
    let read = async {
        if source == Source::Paths {
            return paths(&files, folder.as_deref().ok_or("path")?, &token).await;
        }
        if folder.is_some() {
            return Err("invalid".into());
        }
        match source {
            Source::Commands => exec(&files, source, PROGRAMS, &token).await,
            Source::Services => exec(&files, source, SERVICES, &token).await,
            Source::Containers => exec(&files, source, CONTAINERS, &token).await,
            Source::Paths => Err("path".into()),
        }
    };
    let result = timeout(Duration::from_secs(6), read)
        .await
        .map_err(|_| "timeout")??;
    if token.is_cancelled() {
        return Err("cancelled".into());
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn t122_gate() {
        let gate = Gate::default();
        let stop = CancellationToken::new();
        assert!(gate.token("", Source::Commands).is_err());
        let key = gate.replace(&stop, vec![Source::Commands]).unwrap();
        let token = gate.token(&key, Source::Commands).unwrap();
        assert!(Gate::default().token(&key, Source::Commands).is_err());
        gate.replace(&stop, vec![]).unwrap();
        assert!(token.is_cancelled());
        assert!(gate.token(&key, Source::Commands).is_err());
        let key = gate.replace(&stop, vec![Source::Commands]).unwrap();
        stop.cancel();
        assert!(gate.token(&key, Source::Commands).is_err());
    }
    #[test]
    fn t122_names() {
        let rows = parse(
            Source::Commands,
            b"safe-name\nz9\nsafe-name\nbad;sh\n-flag\n../file\nbad\x1b[2J\n\tbad\n",
        );
        assert_eq!(
            rows.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
            vec!["safe-name", "z9"]
        );
    }
}
fn hint_dir(folder: &str) -> Result<String> {
    if folder.len() > 2048
        || folder.chars().any(char::is_control)
        || folder.starts_with("//")
        || folder.split('/').any(|s| s == "." || s == "..")
    {
        return Err("path".into());
    }
    if let Some(home) = folder.strip_prefix("~/") {
        if home.starts_with('/') {
            return Err("path".into());
        }
        return Ok(if home.is_empty() {
            ".".into()
        } else {
            home.to_owned()
        });
    }
    if !folder.starts_with('/') {
        return Err("path".into());
    }
    Ok(folder.into())
}
async fn paths(files: &Files, folder: &str, cancel: &CancellationToken) -> Result<Vec<Candidate>> {
    use russh_sftp::{
        client::{error::Error, RawSftpSession},
        protocol::StatusCode,
    };
    let path = hint_dir(folder)?;
    let handle = files.transport()?;
    let channel = handle.channel_open_session().await.map_err(|_| "sftp")?;
    if cancel.is_cancelled() {
        let _ = channel.close().await;
        return Err("cancelled".into());
    }
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(|_| "sftp")?;
    let raw = RawSftpSession::new(channel.into_stream());
    let work = async {
        raw.init().await.map_err(|_| "sftp")?;
        let dir = raw.opendir(path).await.map_err(|_| "path")?.handle;
        let mut items = Vec::new();
        let mut total = 0;
        // Avoid the eager SftpSession::read_dir collector for interactive hints.
        'pages: for _ in 0..128 {
            let page = match raw.readdir(dir.clone()).await {
                Ok(page) => page,
                Err(Error::Status(e)) if e.status_code == StatusCode::Eof => break,
                Err(_) => return Err("path".into()),
            };
            if page.files.is_empty() {
                break;
            }
            for f in page.files {
                let name = f.filename.as_str();
                if name.is_empty()
                    || matches!(name, "." | "..")
                    || name.contains('/')
                    || name.len() > 255
                    || name.chars().any(char::is_control)
                {
                    continue;
                }
                let ty = f.attrs.file_type();
                if !(ty.is_file() || ty.is_dir()) {
                    continue;
                }
                total += name.len();
                if total > 128 * 1024 || items.len() >= 1024 {
                    break 'pages;
                }
                items.push(Candidate {
                    name: name.to_owned(),
                    kind: if ty.is_dir() { "dir" } else { "file" },
                });
            }
        }
        let _ = raw.close(dir).await;
        items.sort_by(|x, y| x.kind.cmp(y.kind).then(x.name.cmp(&y.name)));
        Ok(items)
    };
    let result = tokio::select! {biased;
    _=cancel.cancelled()=>Err("cancelled".into()),
    r=timeout(Duration::from_secs(4),work)=>r.map_err(|_|"timeout".to_string()).and_then(|v|v)
    };
    let _ = raw.close_session();
    result
}
#[cfg(test)]
#[test]
fn t123_folders() {
    for s in [
        "", "foo", "~/../etc", "~//etc", "//tmp", "/a/./b", "/etc\n", "/a/../x",
    ] {
        assert!(hint_dir(s).is_err())
    }
    assert_eq!(hint_dir("/var/log").unwrap(), "/var/log");
    assert_eq!(hint_dir("~/").unwrap(), ".");
    assert_eq!(hint_dir("~/中文 目录/").unwrap(), "中文 目录/");
}
#[cfg(test)]
#[test]
fn t124_docker() {
    let items=parse(Source::Containers,b"app-1\trunning\n--flag\tpaused\nbad;arg\tcreated\napp-2\texited\ninvalid\nbroken\tunknown\n");
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].kind, "running");
    assert_eq!(items[1].kind, "stopped");
    let gate = Gate::default();
    let key = gate
        .replace(&CancellationToken::new(), vec![Source::Commands])
        .unwrap();
    assert!(gate.token(&key, Source::Containers).is_err());
}
#[cfg(test)]
#[test]
fn t125_services() {
    let rows=parse(Source::Services,b"  db.service loaded active running DB\na@1.service loaded inactive dead\nfoo.service loaded failed failed\na.socket loaded active running\nb.service not-found inactive dead\nbad;cmd.service loaded active running\nmissing.service loaded active\n");
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].kind, "active");
    assert_eq!(rows[1].name, "a@1.service");
    assert_eq!(rows[2].kind, "failed");
}
#[cfg(test)]
#[test]
fn t126_limits_and_replacement() {
    let names = (0..5000).map(|i| format!("cmd-{i}\n")).collect::<String>();
    assert_eq!(parse(Source::Commands, names.as_bytes()).len(), 4096);
    let gate = Gate::default();
    let stop = CancellationToken::new();
    let old = gate.replace(&stop, vec![Source::Commands]).unwrap();
    let pending = gate.token(&old, Source::Commands).unwrap();
    let new = gate.replace(&stop, vec![Source::Paths]).unwrap();
    assert!(pending.is_cancelled());
    assert!(gate.token(&old, Source::Commands).is_err());
    assert!(gate.token(&new, Source::Commands).is_err());
    assert!(gate.token(&new, Source::Paths).is_ok());
    let _query = gate.busy.try_lock().unwrap();
    assert!(gate.busy.try_lock().is_err());
}
