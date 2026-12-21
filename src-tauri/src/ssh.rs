use crate::{
    session::{Event, Input, RecoveryCheck, Result, Sink, Stream},
    storage::{Profile, Storage},
};
use russh::{
    client::{self, KeyboardInteractiveAuthResponse as Interactive},
    keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate},
    ChannelMsg,
};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{sync::oneshot, time::timeout};
use tokio_util::sync::CancellationToken;

type Answer = Option<Vec<String>>;
type Pending = Option<(String, oneshot::Sender<Answer>)>;
#[derive(Clone, Default)]
pub struct Replies(Arc<Mutex<Pending>>);
impl Replies {
    pub fn respond(&self, request: &str, answers: Answer) -> Result {
        let mut p = self.0.lock().map_err(|_| "busy")?;
        if p.as_ref().is_none_or(|(r, _)| r != request) {
            return Err("stale".into());
        }
        p.take()
            .ok_or("stale")?
            .1
            .send(answers)
            .map_err(|_| "stale".into())
    }
    pub fn clear(&self) {
        if let Ok(mut pending) = self.0.lock() {
            pending.take();
        }
    }
}
#[derive(Clone)]
struct Dialog {
    endpoint: String,
    sink: std::sync::Weak<dyn Fn(Event) -> Result + Send + Sync>,
    replies: Replies,
    stop: CancellationToken,
}
impl Dialog {
    async fn ask(
        &self,
        kind: &str,
        detail: String,
        fields: Vec<(String, bool)>,
    ) -> Result<Vec<String>> {
        let request = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        *self.replies.0.lock().map_err(|_| "busy")? = Some((request.clone(), tx));
        let sink = self.sink.upgrade().ok_or("closed")?;
        sink(Event::Prompt {
            endpoint: self.endpoint.clone(),
            request,
            kind: kind.into(),
            detail,
            fields,
        })?;
        drop(sink);
        tokio::select! {
            _=self.stop.cancelled()=>Err("cancel".into()),
            v=timeout(Duration::from_secs(120),rx)=>v.map_err(|_|"timeout")?.map_err(|_|"cancel")?.ok_or_else(||"cancel".into())
        }
    }
}

pub struct Client {
    host: String,
    port: u16,
    store: Storage,
    dialog: Dialog,
    error: Arc<Mutex<Option<String>>>,
    fingerprint: Arc<Mutex<Option<String>>>,
}

pub struct VerifiedHost {
    pub profile: Profile,
    fingerprint: Arc<Mutex<Option<String>>>,
}
impl VerifiedHost {
    pub fn fingerprint(&self) -> Result<String> {
        self.fingerprint
            .lock()
            .map_err(|_| "busy")?
            .clone()
            .ok_or_else(|| "stale".into())
    }
}
impl Client {
    async fn verify(&self, key: &PublicKeyOrCertificate) -> Result<bool> {
        let PublicKeyOrCertificate::PublicKey { key, .. } = key else {
            return Err("unsupportedKey".into());
        };
        let fp = key.fingerprint(HashAlg::Sha256).to_string();
        if self
            .store
            .verify_pin(&self.host, self.port, &fp, false)
            .await?
        {
            return Ok(true);
        }
        let answers = self
            .dialog
            .ask("host", format!("{}  {}", key.algorithm(), fp), vec![])
            .await?;
        if answers.first().is_none_or(|a| a != "trust") {
            return Err("cancel".into());
        }
        self.store
            .verify_pin(&self.host, self.port, &fp, true)
            .await
    }
}
impl client::Handler for Client {
    type Error = russh::Error;
    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        match self.verify(key).await {
            Ok(v) => {
                if v {
                    if let PublicKeyOrCertificate::PublicKey { key, .. } = key {
                        if let Ok(mut fingerprint) = self.fingerprint.lock() {
                            *fingerprint = Some(key.fingerprint(HashAlg::Sha256).to_string());
                        }
                    }
                }
                Ok(v)
            }
            Err(e) => {
                if let Ok(mut v) = self.error.lock() {
                    *v = Some(e)
                }
                Ok(false)
            }
        }
    }
}

fn transport_error(error: &russh::Error) -> bool {
    matches!(
        error,
        russh::Error::Disconnect
            | russh::Error::HUP
            | russh::Error::ConnectionTimeout
            | russh::Error::KeepaliveTimeout
            | russh::Error::InactivityTimeout
            | russh::Error::SendError
            | russh::Error::IO(_)
            | russh::Error::Elapsed(_)
    )
}
fn auth_error(error: russh::Error) -> &'static str {
    if transport_error(&error) {
        "network"
    } else {
        "auth"
    }
}
fn shell_error(error: russh::Error) -> &'static str {
    if transport_error(&error) {
        "network"
    } else {
        "shell"
    }
}

#[cfg(windows)]
async fn login_agent(
    handle: &mut client::Handle<Client>,
    username: &str,
    dialog: &Dialog,
) -> Result<bool> {
    use russh::keys::agent::{client::AgentClient, AgentIdentity};

    let pipe = std::ffi::OsString::from(r"\\.\pipe\openssh-ssh-agent");
    #[cfg(debug_assertions)]
    let pipe = if std::env::var_os("TIDETERM_TEST_DIR").is_some() {
        std::env::var_os("TIDE_TEST_AGENT_PIPE").unwrap_or(pipe)
    } else {
        pipe
    };
    let mut agent = timeout(
        Duration::from_secs(5),
        AgentClient::connect_named_pipe(pipe),
    )
    .await
    .map_err(|_| "agent")?
    .map_err(|_| "agent")?;
    if let Some(binding) = handle.agent_session_binding() {
        match timeout(Duration::from_secs(5), agent.bind_session(binding, false)).await {
            // Older agents can decline this optional extension. A destination-
            // constrained key still requires the agent itself to approve signing.
            Ok(Ok(()) | Err(russh::keys::Error::AgentFailure)) => {}
            _ => return Err("agent".into()),
        }
    }
    let identities = timeout(Duration::from_secs(5), agent.request_identities())
        .await
        .map_err(|_| "agent")?
        .map_err(|_| "agent")?;
    let keys: Vec<_> = identities
        .into_iter()
        .filter_map(|identity| match identity {
            AgentIdentity::PublicKey { key, .. } => Some(key),
            AgentIdentity::Certificate { .. } => None,
        })
        .collect();
    if keys.is_empty() || keys.len() > 32 {
        return Err("agent".into());
    }
    // Offer one explicit identity; cycling through all keys can expend a host's
    // authentication attempts and disclose unrelated identities.
    let selected = if keys.len() == 1 {
        0
    } else {
        let detail = keys
            .iter()
            .enumerate()
            .map(|(i, key)| {
                format!(
                    "{} · {} · {}",
                    i + 1,
                    key.algorithm(),
                    key.fingerprint(HashAlg::Sha256)
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        dialog
            .ask(
                "agent",
                detail,
                vec![(crate::locale::text("密钥序号", "Key number").into(), true)],
            )
            .await?
            .first()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .and_then(|n| n.checked_sub(1))
            .ok_or("agentSelection")?
    };
    let key = keys.get(selected).ok_or("agentSelection")?.clone();
    let hash = handle
        .best_supported_rsa_hash()
        .await
        .map_err(|_| "network")?
        .flatten();
    timeout(
        Duration::from_secs(30),
        handle.authenticate_publickey_with(username, key, hash, &mut agent),
    )
    .await
    .map_err(|_| "agent")?
    .map(|result| result.success())
    .map_err(|error| match error {
        russh::AgentAuthError::Send(_) => "network".into(),
        russh::AgentAuthError::Key(_) => "agent".into(),
    })
}

#[cfg(not(windows))]
async fn login_agent(_: &mut client::Handle<Client>, _: &str, _: &Dialog) -> Result<bool> {
    Err("agent".into())
}

async fn login(
    handle: &mut client::Handle<Client>,
    p: &Profile,
    dialog: &Dialog,
    store: &Storage,
) -> Result {
    let username = p.user.as_str();
    use crate::storage::SecretOp;
    let mut new_secret = None;
    let ok = match p.auth.as_str() {
        "agent" => login_agent(handle, username, dialog).await?,
        "interactive" => {
            let mut r = handle
                .authenticate_keyboard_interactive_start(username, None)
                .await
                .map_err(auth_error)?;
            let mut rounds = 0;
            loop {
                match r {
                    Interactive::Success => break true,
                    Interactive::Failure { .. } => break false,
                    Interactive::InfoRequest {
                        instructions,
                        prompts,
                        ..
                    } => {
                        rounds += 1;
                        if rounds > 12 || prompts.len() > 12 {
                            return Err("auth".into());
                        }
                        let result = if prompts.is_empty() {
                            vec![]
                        } else {
                            dialog
                                .ask(
                                    "interactive",
                                    instructions.chars().take(512).collect(),
                                    prompts
                                        .into_iter()
                                        .map(|p| (p.prompt.chars().take(128).collect(), p.echo))
                                        .collect(),
                                )
                                .await?
                        };
                        r = handle
                            .authenticate_keyboard_interactive_respond(result)
                            .await
                            .map_err(auth_error)?;
                    }
                }
            }
        }
        mode => {
            let is_key = mode == "key";
            let title = if is_key {
                crate::locale::text(
                    "私钥口令（未加密可留空）",
                    "Private key passphrase (leave blank if unencrypted)",
                )
            } else {
                crate::locale::text("密码", "Password")
            };
            let secret = if let Some(value) = store.vault(p, SecretOp::Read).await? {
                value
            } else {
                let value = dialog
                    .ask(mode, String::new(), vec![(title.into(), false)])
                    .await?
                    .pop()
                    .ok_or("cancel")?;
                if p.remember && !value.is_empty() {
                    new_secret = Some(value.clone())
                }
                value
            };
            if is_key {
                let path = p.key_path.clone();
                let key = tokio::task::spawn_blocking(move || {
                    load_secret_key(
                        path,
                        if secret.is_empty() {
                            None
                        } else {
                            Some(secret.as_str())
                        },
                    )
                })
                .await
                .map_err(|_| "key")?
                .map_err(|_| "key")?;
                let hash = handle
                    .best_supported_rsa_hash()
                    .await
                    .map_err(|_| "network")?
                    .flatten();
                handle
                    .authenticate_publickey(
                        username,
                        PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                    )
                    .await
                    .map_err(auth_error)?
                    .success()
            } else {
                handle
                    .authenticate_password(username, secret)
                    .await
                    .map_err(auth_error)?
                    .success()
            }
        }
    };
    if !ok {
        if p.remember && matches!(p.auth.as_str(), "key" | "password") {
            store.vault(p, SecretOp::Delete).await?;
        }
        return Err("auth".into());
    }
    if let Some(value) = new_secret {
        store.vault(p, SecretOp::Save(value)).await?;
    }
    Ok(())
}

pub type Shell = russh::Channel<client::Msg>;
async fn confirmed(ch: &mut Shell, stream: &mut Stream) -> Result {
    loop {
        match ch.wait().await {
            Some(ChannelMsg::Success) => return Ok(()),
            Some(ChannelMsg::Failure | ChannelMsg::Close | ChannelMsg::Eof) => {
                return Err("shell".into())
            }
            None => return Err("network".into()),
            Some(ChannelMsg::Data { data }) => stream.output(&data).await?,
            _ => {}
        }
    }
}
async fn dial(p: &Profile) -> Result<tokio::net::TcpStream> {
    let address = (p.host.as_str(), p.port);
    let tcp = timeout(
        Duration::from_secs(12),
        tokio::net::TcpStream::connect(address),
    )
    .await
    .map_err(|_| "network")?
    .map_err(|_| "network")?;
    let _ = tcp.set_nodelay(true);
    Ok(tcp)
}
async fn authenticate<S>(
    tcp: S,
    p: &Profile,
    store: Storage,
    mut dialog: Dialog,
    stream: &mut Stream,
    role: &str,
) -> Result<(client::Handle<Client>, VerifiedHost)>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let error = Arc::new(Mutex::new(None));
    let fingerprint = Arc::new(Mutex::new(None));
    dialog.endpoint = format!("{} · {}@{}:{}", role, p.user, p.host, p.port);
    let h = Client {
        host: p.host.clone(),
        port: p.port,
        store: store.clone(),
        dialog: dialog.clone(),
        error: error.clone(),
        fingerprint: fingerprint.clone(),
    };
    let cfg = client::Config {
        keepalive_interval: Some(Duration::from_secs(25)),
        keepalive_max: 3,
        channel_buffer_size: 32,
        ..Default::default()
    };
    stream.phase("verifying")?;
    let mut handle = timeout(
        Duration::from_secs(145),
        client::connect_stream(Arc::new(cfg), tcp, h),
    )
    .await
    .map_err(|_| "network")?
    .map_err(|failure| {
        error
            .lock()
            .ok()
            .and_then(|mut e| e.take())
            .unwrap_or_else(|| {
                if transport_error(&failure) {
                    "network".into()
                } else {
                    "handshake".into()
                }
            })
    })?;
    stream.phase("auth")?;
    timeout(
        Duration::from_secs(240),
        login(&mut handle, p, &dialog, &store),
    )
    .await
    .map_err(|_| "timeout")??;
    let verified = VerifiedHost {
        profile: p.clone(),
        fingerprint,
    };
    verified.fingerprint()?;
    Ok((handle, verified))
}
#[tauri::command]
pub fn probe_connections(s: tauri::State<'_, crate::session::Sessions>) -> Result {
    s.probe()
}

// A rejected global request is still a live, authenticated SSH transport.
// Run independently of PTY reads so renderer backpressure never stalls probes.
async fn monitor(
    handle: &client::Handle<Client>,
    files: &crate::sftp::Files,
    sink: Sink,
    pressured: impl Fn() -> bool,
) -> Result {
    let fast = cfg!(debug_assertions)
        && std::env::var_os("TIDETERM_TEST_DIR").is_some()
        && std::env::var_os("TIDE_TEST_PROBE").is_some();
    let mut misses = 0;
    loop {
        let interval = if fast {
            Duration::from_millis(600)
        } else {
            Duration::from_secs(if misses == 0 { 25 } else { 4 })
        };
        tokio::select! {_=tokio::time::sleep(interval)=>{},_=files.probe.notified()=>{}}
        let start = std::time::Instant::now();
        let deadline = if fast {
            Duration::from_millis(350)
        } else {
            Duration::from_secs(10)
        };
        let res = timeout(
            deadline,
            handle.send_global_request("keepalive@openssh.com", &[], true),
        )
        .await;
        match res {
            Ok(Ok(_) | Err(russh::Error::RequestDenied)) => misses = 0,
            Ok(Err(_)) => return Err("network".into()),
            // A saturated local receiver can also block the SSH actor from
            // processing probe replies. Re-assess after the parser drains.
            Err(_) if pressured() => continue,
            Err(_) => misses += 1,
        }
        sink(Event::Health {
            elapsed: start.elapsed().as_millis() as u64,
            misses,
        })?;
        if misses >= 2 {
            return Err("network".into());
        }
    }
}

fn recovery_route(
    mut profile: Profile,
    check: Option<RecoveryCheck>,
    profiles: &[Profile],
) -> Result<(Profile, Option<Profile>)> {
    if check.as_ref().is_some_and(|r| r.saved) {
        let saved = profiles
            .iter()
            .find(|p| p.id == profile.id)
            .ok_or("recoveryChanged")?;
        if saved.blocked || !profile.same_login(saved) {
            return Err("recoveryChanged".into());
        }
        profile = saved.clone();
    }
    let jump = if profile.jump_id.is_empty() {
        None
    } else {
        Some(
            profiles
                .iter()
                .find(|p| {
                    p.id == profile.jump_id
                        && p.id != profile.id
                        && p.jump_id.is_empty()
                        && p.validate().is_ok()
                })
                .cloned()
                .ok_or(if check.is_some() {
                    "recoveryChanged"
                } else {
                    "jump"
                })?,
        )
    };
    if let Some(expected) = check {
        let same = match (expected.jump.as_deref(), jump.as_ref()) {
            (None, None) => true,
            (Some(before), Some(after)) => before.same_login(after),
            _ => false,
        };
        if !same {
            return Err("recoveryChanged".into());
        }
    }
    Ok((profile, jump))
}

pub async fn connect(
    p: Profile,
    recovery: Option<RecoveryCheck>,
    store: Storage,
    replies: Replies,
    stop: CancellationToken,
    files: Arc<crate::sftp::Files>,
    stream: &mut Stream,
) -> Result {
    p.validate()?;
    // Resolve once in the worker, using the actual jump profile selected for
    // the transport. A different window may have edited it after UI preflight.
    let profiles = if !p.jump_id.is_empty() || recovery.as_ref().is_some_and(|r| r.saved) {
        crate::storage::list(&store).await?
    } else {
        Vec::new()
    };
    let (p, jump) = recovery_route(p, recovery, &profiles)?;
    (stream.sink)(Event::Route {
        jump: jump.clone().map(Box::new),
    })?;
    stream.phase("queued")?;
    let permit = store
        .permits
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| "closed")?;
    stream.phase("connecting")?;
    let dialog = Dialog {
        sink: Arc::downgrade(&stream.sink),
        replies,
        stop,
        endpoint: String::new(),
    };
    // Keep the gateway alive while its direct-tcpip channel carries the second SSH transport.
    let mut gateway = None;
    let mut verified_jump = None;
    let (handle, verified_target) = if let Some(jump) = jump {
        let (hop, verified) = authenticate(
            dial(&jump).await?,
            &jump,
            store.clone(),
            dialog.clone(),
            stream,
            crate::locale::text("跳板机", "Jump host"),
        )
        .await?;
        stream.phase("connecting")?;
        let ch = timeout(
            Duration::from_secs(15),
            hop.channel_open_direct_tcpip(p.host.clone(), u32::from(p.port), "127.0.0.1", 0),
        )
        .await
        .map_err(|_| "network")?
        .map_err(|e| {
            if transport_error(&e) {
                "network"
            } else {
                "jump"
            }
        })?;
        gateway = Some(hop);
        verified_jump = Some(verified);
        authenticate(
            ch.into_stream(),
            &p,
            store,
            dialog,
            stream,
            crate::locale::text("目标主机", "Target host"),
        )
        .await?
    } else {
        authenticate(
            dial(&p).await?,
            &p,
            store,
            dialog,
            stream,
            crate::locale::text("服务器", "Server"),
        )
        .await?
    };
    stream.phase("shell")?;
    let ch = timeout(Duration::from_secs(20), async {
        let mut ch = handle.channel_open_session().await.map_err(shell_error)?;
        ch.request_pty(true, "xterm-256color", 100, 30, 0, 0, &[])
            .await
            .map_err(shell_error)?;
        confirmed(&mut ch, stream).await?;
        ch.request_shell(true).await.map_err(shell_error)?;
        confirmed(&mut ch, stream).await?;
        Ok::<_, String>(ch)
    })
    .await
    .map_err(|_| "network")??;
    let handle = Arc::new(handle);
    let _ = files.profile.set(p);
    let _ = files.verified_route.set((verified_target, verified_jump));
    files.attach(&handle);
    drop(permit);
    stream.phase("online")?;
    // Input, renderer backpressure, and health progress independently. Waiting
    // for an output acknowledgement must not prevent a heartbeat or Ctrl+C.
    let (mut reader, writer) = ch.split();
    let input = &mut stream.input;
    let output = &mut stream.out;
    let pressured = output.pressure();
    let sink = &stream.sink;
    let send_input = async {
        while let Some(message) = input.recv().await {
            match message {
                Input::Data(bytes) => writer.data_bytes(bytes).await.map_err(|_| "network")?,
                Input::Resize(cols, rows) => writer
                    .window_change(cols.into(), rows.into(), 0, 0)
                    .await
                    .map_err(|_| "network")?,
            }
        }
        Ok::<_, String>(())
    };
    let receive_output = async {
        loop {
            match reader.wait().await {
                Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                    output.write(sink, &data).await?
                }
                Some(ChannelMsg::Eof | ChannelMsg::Close) => break,
                None => return Err("network".into()),
                _ => {}
            }
        }
        Ok::<_, String>(())
    };
    let result = tokio::select! {
        result = monitor(&handle, &files, sink.clone(), pressured) => result,
        result = send_input => result,
        result = receive_output => result,
    };
    let _ = timeout(
        Duration::from_secs(1),
        handle.disconnect(russh::Disconnect::ByApplication, "", ""),
    )
    .await;
    if let Some(hop) = gateway {
        let _ = timeout(
            Duration::from_secs(1),
            hop.disconnect(russh::Disconnect::ByApplication, "", ""),
        )
        .await;
    }
    result
}

#[cfg(test)]
mod recovery_tests {
    use super::*;

    fn profile(id: &str, jump: &str) -> Profile {
        Profile {
            id: id.into(),
            name: id.into(),
            host: "127.0.0.1".into(),
            port: 22,
            user: "test".into(),
            auth: "password".into(),
            group: String::new(),
            key_path: String::new(),
            favorite: false,
            remember: true,
            blocked: false,
            jump_id: jump.into(),
            meta: None,
        }
    }

    #[test]
    fn t161_recovery_uses_checked_saved_target_and_actual_jump() {
        let target = profile("target", "jump");
        let jump = profile("jump", "");
        let check = || {
            Some(RecoveryCheck {
                saved: true,
                jump: Some(Box::new(jump.clone())),
            })
        };
        let mut edited = target.clone();
        edited.name = "renamed".into();
        edited.remember = false;
        let (actual, route) =
            recovery_route(target.clone(), check(), &[edited.clone(), jump.clone()]).unwrap();
        assert!(!actual.remember && actual.name == "renamed");
        assert!(route.unwrap().same_login(&jump));
        let mut redirected = jump.clone();
        redirected.port = 2222;
        assert_eq!(
            recovery_route(target.clone(), check(), &[edited.clone(), redirected])
                .err()
                .as_deref(),
            Some("recoveryChanged")
        );
        edited.user = "another".into();
        assert_eq!(
            recovery_route(target.clone(), check(), &[edited, jump.clone()])
                .err()
                .as_deref(),
            Some("recoveryChanged")
        );
        assert_eq!(
            recovery_route(target, check(), std::slice::from_ref(&jump))
                .err()
                .as_deref(),
            Some("recoveryChanged")
        );
    }
}
