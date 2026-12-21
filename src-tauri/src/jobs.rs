use crate::{
    organizer::{Detail, Item},
    session::{Id, Result, Sessions},
    storage::Storage,
};
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use tauri::State;
use tokio::time::{timeout, Duration};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Job {
    Deploy { id: String, rev: i64 },
    Docker { action: Action, object: String },
    Systemd { action: Action, object: String },
    Multiplexer { tool: Multiplexer },
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Multiplexer {
    Tmux,
    Screen,
}
impl Job {
    fn changes_remote(&self) -> bool {
        match self {
            Self::Deploy { .. } => true,
            Self::Docker { action, .. } | Self::Systemd { action, .. } => {
                matches!(action, Action::Start | Action::Stop | Action::Restart)
            }
            Self::Multiplexer { .. } => false,
        }
    }
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    List,
    Logs,
    Start,
    Stop,
    Restart,
}
fn control(docker: bool, action: Action, object: &str) -> Result<String> {
    if matches!(action, Action::List) && object.is_empty() {
        return Ok(if docker{"docker ps -a --no-trunc --format '{{.ID}}\\t{{.Names}}\\t{{.State}}\\t{{.Image}}'"}
          else{"LC_ALL=C SYSTEMD_COLORS=0 systemctl list-units --type=service --all --no-legend --no-pager --plain --full"}.into());
    }
    let valid = if docker {
        object.len() == 64 && object.bytes().all(|c| c.is_ascii_hexdigit())
    } else {
        object.len() <= 255
            && object.ends_with(".service")
            && object
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && object
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.-@:".contains(&c))
    };
    if !valid {
        return Err("invalid".into());
    }
    let verb = match action {
        Action::List => return Err("invalid".into()),
        Action::Logs => {
            return Ok(if docker {
                format!("docker logs --tail 80 {object}")
            } else {
                format!("journalctl --no-pager -n 80 -u {object}")
            })
        }
        Action::Start => "start",
        Action::Stop => "stop",
        Action::Restart => "restart",
    };
    Ok(if docker {
        format!("docker {verb} {object}")
    } else {
        format!("systemctl --no-ask-password {verb} {object}")
    })
}
#[derive(Serialize)]
pub struct Outcome {
    pub status: Option<u32>,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
}
const LIMIT: usize = 128 * 1024;
pub(crate) fn push(out: &mut Vec<u8>, data: &[u8], truncated: &mut bool) {
    let len = data.len().min(LIMIT - out.len());
    out.extend_from_slice(&data[..len]);
    *truncated |= len < data.len()
}
async fn plan(store: &Storage, job: Job) -> Result<(String, Vec<u8>, u64)> {
    match job {
        Job::Docker { action, object } => Ok((control(true, action, &object)?, vec![], 60)),
        Job::Systemd { action, object } => Ok((control(false, action, &object)?, vec![], 60)),
        Job::Multiplexer { tool } => Ok((match tool {
            Multiplexer::Tmux => "LC_ALL=C tmux list-sessions -F '#{session_name}\t#{session_attached}\t#{session_windows}'",
            Multiplexer::Screen => "LC_ALL=C screen -ls",
        }.into(), vec![], 15)),
        Job::Deploy { id, rev } => {
            let raw: String = sqlx::query_scalar("SELECT body FROM organizer WHERE id=? AND rev=?")
                .bind(id)
                .bind(rev)
                .fetch_optional(&store.db)
                .await
                .map_err(|_| "storage")?
                .ok_or("stale")?;
            let item: Item = serde_json::from_str(&raw).map_err(|_| "invalid")?;
            item.validate()?;
            let Detail::Script { body } = item.detail else {
                return Err("invalid".into());
            };
            let mut text = body.replace("\r\n", "\n");
            if !text.ends_with('\n') {
                text.push('\n')
            }
            Ok(("sh -se".to_owned(), text.into_bytes(), 300))
        }
    }
}
#[tauri::command]
pub async fn stop_job(s: State<'_, Sessions>, id: Id, run: String) -> Result {
    let files = s.files(&id)?;
    let slot = files.job.lock().await;
    if let Some((_, token)) = slot.as_ref().filter(|(key, _)| *key == run) {
        if token.is_cancelled() {
            return Ok(());
        }
        token.cancel();
        return Ok(());
    }
    Err("stale".into())
}
#[tauri::command]
pub async fn run_job(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    run: String,
    job: Job,
) -> Result<Outcome> {
    if uuid::Uuid::parse_str(&run).is_err() {
        return Err("invalid".into());
    }
    let files = s.files(&id)?;
    if job.changes_remote() {
        files.allow_write()?;
        crate::audit::record(
            &db,
            crate::audit::Event::JobChange,
            files.profile.get().map(|p| p.id.as_str()),
        )
        .await;
    }
    let token = files.stop.child_token();
    {
        let mut slot = files.job.lock().await;
        if slot.is_some() {
            return Err("busy".into());
        }
        *slot = Some((run, token.clone()));
    }
    let execution = async {
        let (cmd, stdin, seconds) = plan(&db, job).await?;
        let mut ch = timeout(
            Duration::from_secs(12),
            files.transport()?.channel_open_session(),
        )
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "exec")?;
        let transfer = async {
            if token.is_cancelled() {
                return Err("cancelled".to_string());
            }
            ch.exec(true, cmd.into_bytes()).await.map_err(|_| "exec")?;
            if !stdin.is_empty() {
                ch.data_bytes(stdin).await.map_err(|_| "exec")?;
            }
            ch.eof().await.map_err(|_| "exec")?;
            let (mut out, mut err, mut truncated, mut status) =
                (Vec::new(), Vec::new(), false, None);
            while let Some(msg) = ch.wait().await {
                match msg {
                    ChannelMsg::Data { data } => push(&mut out, &data, &mut truncated),
                    ChannelMsg::ExtendedData { data, .. } => push(&mut err, &data, &mut truncated),
                    ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                    ChannelMsg::Failure => return Err("exec".to_string()),
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
            Ok(Outcome {
                status,
                stdout: String::from_utf8_lossy(&out).into_owned(),
                stderr: String::from_utf8_lossy(&err).into_owned(),
                truncated,
            })
        };
        let outcome = tokio::select! {
            biased;
            _=token.cancelled()=>Err("cancelled".into()),
            result=timeout(Duration::from_secs(seconds),transfer)=>result.map_err(|_|"timeout".to_string()).and_then(|r|r)
        };
        let _ = timeout(Duration::from_secs(1), ch.close()).await;
        outcome
    };
    let result = tokio::select! {
        _=files.stop.cancelled()=>Err("closed".into()),
        result=execution=>result
    };
    files.job.lock().await.take();
    result
}
pub type Running = tokio::sync::Mutex<Option<(String, CancellationToken)>>;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resource_names_and_actions() {
        for name in [
            "",
            "-f.service",
            "a b.service",
            "bad\nname.service",
            "demo.timer",
        ] {
            assert!(control(false, Action::Restart, name).is_err());
        }
        assert!(control(true, Action::Start, "abc").is_err());
        assert!(control(false, Action::List, "orders.service").is_err());
        assert_eq!(
            control(false, Action::Logs, "orders@main.service").unwrap(),
            "journalctl --no-pager -n 80 -u orders@main.service"
        );
        let id = "a".repeat(64);
        assert_eq!(
            control(true, Action::Restart, &id).unwrap(),
            format!("docker restart {id}")
        );
    }
    #[test]
    fn bounded_output_continues_draining() {
        let mut buffer = vec![];
        let mut truncated = false;
        push(&mut buffer, &vec![b'a'; LIMIT], &mut truncated);
        assert!(!truncated);
        push(&mut buffer, b"next", &mut truncated);
        assert!(truncated);
        assert_eq!(buffer.len(), LIMIT);
    }
}
