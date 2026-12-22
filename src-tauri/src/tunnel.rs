use crate::{
    batch_plan::TemplateRef,
    session::{Id, Result, Sessions},
    sftp::Files,
    ssh::Client,
    storage::Storage,
};
use russh::{client, ChannelOpenFailure};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    future::Future,
    net::{IpAddr, Ipv4Addr},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::Relaxed},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{OwnedSemaphorePermit, Semaphore},
    task::JoinHandle,
    time::timeout,
};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

const LOOPBACK: &str = "127.0.0.1";
const LIMIT: usize = 16;
const CLIENTS_PER_TUNNEL: usize = 16;
const CLIENTS_PER_SESSION: usize = 64;
const DEADLINE: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Local,
    Remote,
    Dynamic,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Spec {
    pub mode: Mode,
    pub listen_port: u16,
    pub target_host: String,
    pub target_port: u16,
}
impl Spec {
    pub fn validate(&self) -> Result {
        if self.mode == Mode::Dynamic {
            if self.target_host.is_empty() && self.target_port == 0 {
                return Ok(());
            }
        } else if self.target_port != 0 && crate::proxy::address(&self.target_host).is_ok() {
            return Ok(());
        }
        Err("invalid".into())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Restore {
    pub template: TemplateRef,
    pub route: String,
    pub port: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    id: String,
    spec: Spec,
    bound_port: u16,
    template: Option<TemplateRef>,
    name: Option<String>,
    restore: Option<Restore>,
    status: &'static str,
    clients: usize,
    sent: u64,
    received: u64,
    failures: u64,
    last_error: Option<String>,
}

struct Runtime {
    id: String,
    spec: Spec,
    bound_port: u16,
    template: Option<TemplateRef>,
    name: Option<String>,
    restore: Option<Restore>,
    stop: CancellationToken,
    tracker: TaskTracker,
    permits: Arc<Semaphore>,
    shared_permits: Arc<Semaphore>,
    clients: AtomicUsize,
    sent: AtomicU64,
    received: AtomicU64,
    failures: AtomicU64,
    listener_failed: AtomicBool,
    last_error: Mutex<Option<String>>,
}

struct ClientSlot {
    runtime: Arc<Runtime>,
    _local: OwnedSemaphorePermit,
    _session: OwnedSemaphorePermit,
}
impl Drop for ClientSlot {
    fn drop(&mut self) {
        self.runtime.clients.fetch_sub(1, Relaxed);
    }
}

impl Runtime {
    fn info(&self) -> Info {
        Info {
            id: self.id.clone(),
            spec: self.spec.clone(),
            bound_port: self.bound_port,
            template: self.template.clone(),
            name: self.name.clone(),
            restore: self.restore.clone(),
            status: if self.stop.is_cancelled() {
                "stopped"
            } else {
                "listening"
            },
            clients: self.clients.load(Relaxed),
            sent: self.sent.load(Relaxed),
            received: self.received.load(Relaxed),
            failures: self.failures.load(Relaxed),
            last_error: self.last_error.lock().ok().and_then(|v| v.clone()),
        }
    }

    fn fail(&self, reason: String) {
        self.failures.fetch_add(1, Relaxed);
        if let Ok(mut error) = self.last_error.lock() {
            *error = Some(reason);
        }
    }

    fn spawn<F, Fut>(self: &Arc<Self>, task: F)
    where
        F: FnOnce(Arc<Runtime>) -> Fut + Send + 'static,
        Fut: Future<Output = Result> + Send + 'static,
    {
        if self.stop.is_cancelled() {
            return;
        }
        let slots = self.permits.clone().try_acquire_owned().and_then(|local| {
            self.shared_permits
                .clone()
                .try_acquire_owned()
                .map(|session| (local, session))
        });
        let Ok((local, session)) = slots else {
            self.fail("tunnelLimit".into());
            return;
        };
        self.clients.fetch_add(1, Relaxed);
        let runtime = self.clone();
        let permit = ClientSlot {
            runtime: runtime.clone(),
            _local: local,
            _session: session,
        };
        self.tracker.spawn(async move {
            let _permit = permit;
            let stop = runtime.stop.clone();
            tokio::select! {
                biased;
                _ = stop.cancelled() => {}
                result = task(runtime.clone()) => {
                    if let Err(error) = result {
                        runtime.fail(error);
                    }
                }
            }
        });
    }

    async fn drain(&self) {
        self.stop.cancel();
        self.tracker.close();
        self.tracker.wait().await;
    }
}

// Each gateway has no registry. Only the final target can open a registered,
// remote forwarding channel, and only from a loopback peer.
#[derive(Clone, Default)]
pub struct RemoteRegistry(Arc<Mutex<HashMap<u16, Arc<Runtime>>>>);
impl RemoteRegistry {
    pub fn incoming(
        &self,
        channel: crate::ssh::Shell,
        address: &str,
        port: u32,
        origin: &str,
        origin_port: u32,
        reply: client::ChannelOpenHandle,
    ) {
        if address != LOOPBACK
            || !origin.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
            || !(1..=65535).contains(&origin_port)
        {
            return; // Dropping the reply rejects the channel open.
        }
        let Ok(port) = u16::try_from(port) else {
            return;
        };
        let Ok(routes) = self.0.lock() else { return };
        let Some(runtime) = routes.get(&port) else {
            return;
        };
        runtime.spawn(move |runtime| async move {
            let host = crate::proxy::address(&runtime.spec.target_host)?.host();
            let local = timeout(
                DEADLINE,
                TcpStream::connect((host.as_str(), runtime.spec.target_port)),
            )
            .await;
            let socket = match local {
                Ok(Ok(socket)) => socket,
                _ => {
                    reply.reject(ChannelOpenFailure::ConnectFailed).await;
                    return Err("tunnelTarget".into());
                }
            };
            let _ = socket.set_nodelay(true);
            reply.accept().await;
            pipe(channel.into_stream(), socket, &runtime).await
        });
    }

    fn insert(&self, runtime: Arc<Runtime>) -> Result {
        use std::collections::hash_map::Entry;
        match self.0.lock().map_err(|_| "busy")?.entry(runtime.bound_port) {
            Entry::Occupied(_) => Err("tunnelUnknown".into()),
            Entry::Vacant(slot) => {
                slot.insert(runtime);
                Ok(())
            }
        }
    }

    fn remove(&self, port: u16) {
        if let Ok(mut routes) = self.0.lock() {
            routes.remove(&port);
        }
    }
}

struct Running {
    runtime: Arc<Runtime>,
    worker: Option<JoinHandle<()>>,
}
impl Running {
    async fn close(self) {
        self.runtime.stop.cancel();
        if let Some(worker) = self.worker {
            let _ = worker.await;
        }
        self.runtime.drain().await;
    }
}

pub struct Manager {
    running: tokio::sync::Mutex<HashMap<String, Running>>,
    shared_permits: Arc<Semaphore>,
    pub remote: RemoteRegistry,
}
impl Default for Manager {
    fn default() -> Self {
        Self {
            running: Default::default(),
            shared_permits: Arc::new(Semaphore::new(CLIENTS_PER_SESSION)),
            remote: RemoteRegistry::default(),
        }
    }
}

// A dropped or ambiguous global request cannot prove that the server stopped
// listening. Terminate this SSH transport so the listener belongs to a closed session.
struct RemoteChange(Option<CancellationToken>);
impl RemoteChange {
    fn done(&mut self) {
        self.0.take();
    }
}
impl Drop for RemoteChange {
    fn drop(&mut self) {
        if let Some(token) = self.0.take() {
            token.cancel();
        }
    }
}

impl Manager {
    async fn list(&self) -> Vec<Info> {
        let rows = self.running.lock().await;
        let mut infos: Vec<_> = rows.values().map(|r| r.runtime.info()).collect();
        infos.sort_by_key(|r| (r.bound_port, r.id.clone()));
        infos
    }

    async fn start(
        &self,
        files: &Files,
        id: String,
        spec: Spec,
        template: Option<crate::tunnel_catalog::Template>,
        route: Option<String>,
    ) -> Result<Info> {
        files.allow_write()?;
        spec.validate()?;
        let ssh = files.transport()?;
        let mut rows = self.running.lock().await;
        if files.stop.is_cancelled() || ssh.is_closed() {
            return Err("closed".into());
        }
        if rows.len() >= LIMIT {
            return Err("tunnelLimit".into());
        }
        if rows.contains_key(&id)
            || template.as_ref().is_some_and(|selected| {
                rows.values().any(|r| {
                    r.runtime
                        .template
                        .as_ref()
                        .is_some_and(|t| t.id == selected.id)
                })
            })
        {
            return Err("tunnelAlready".into());
        }
        if spec.mode == Mode::Remote
            && spec.listen_port != 0
            && rows.values().any(|r| {
                r.runtime.spec.mode == Mode::Remote && r.runtime.bound_port == spec.listen_port
            })
        {
            return Err("remoteBind".into());
        }
        let mut remote_change = RemoteChange(None);
        let (bound_port, listener) = if spec.mode == Mode::Remote {
            remote_change.0 = Some(files.route_failed.clone());
            let response = tokio::select! {
                _ = files.stop.cancelled() => return Err("closed".into()),
                response = timeout(DEADLINE, ssh.tcpip_forward(LOOPBACK, spec.listen_port.into())) => response,
            };
            let port = match response {
                Ok(Ok(port)) => port,
                Ok(Err(russh::Error::RequestDenied)) => {
                    remote_change.done();
                    return Err("remoteBind".into());
                }
                _ => return Err("tunnelUnknown".into()),
            };
            let bound = if spec.listen_port == 0 {
                u16::try_from(port)
                    .ok()
                    .filter(|p| *p != 0)
                    .ok_or("tunnelUnknown")?
            } else if port == 0 || port == u32::from(spec.listen_port) {
                spec.listen_port
            } else {
                return Err("tunnelUnknown".into());
            };
            (bound, None)
        } else {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, spec.listen_port))
                .await
                .map_err(|_| "bind")?;
            let port = listener.local_addr().map_err(|_| "bind")?.port();
            (port, Some(listener))
        };
        let reference = template.as_ref().map(|t| TemplateRef {
            id: t.id.clone(),
            rev: t.rev,
        });
        let restore = match (template.as_ref(), route, reference.as_ref()) {
            (Some(t), Some(route), Some(reference)) if t.auto_restore => Some(Restore {
                template: reference.clone(),
                route,
                port: bound_port,
            }),
            _ => None,
        };
        let runtime = Arc::new(Runtime {
            id: id.clone(),
            spec,
            bound_port,
            template: reference,
            name: template.map(|t| t.name),
            restore,
            stop: files.stop.child_token(),
            tracker: TaskTracker::new(),
            permits: Arc::new(Semaphore::new(CLIENTS_PER_TUNNEL)),
            shared_permits: self.shared_permits.clone(),
            clients: AtomicUsize::new(0),
            sent: AtomicU64::new(0),
            received: AtomicU64::new(0),
            failures: AtomicU64::new(0),
            listener_failed: AtomicBool::new(false),
            last_error: Mutex::new(None),
        });
        if runtime.stop.is_cancelled() {
            return Err("closed".into());
        }
        let worker = if let Some(listener) = listener {
            Some(tokio::spawn(serve(listener, ssh, runtime.clone())))
        } else {
            self.remote.insert(runtime.clone())?;
            remote_change.done();
            None
        };
        let info = runtime.info();
        rows.insert(id, Running { runtime, worker });
        Ok(info)
    }

    async fn stop_one(&self, files: &Files, id: &str) -> Result {
        let mut rows = self.running.lock().await;
        let Some(running) = rows.remove(id) else {
            return Ok(());
        };
        running.runtime.stop.cancel();
        let result = async {
            if running.runtime.spec.mode != Mode::Remote {
                return Ok(());
            }
            let port = running.runtime.bound_port;
            self.remote.remove(port);
            if files.stop.is_cancelled() {
                return Ok(());
            }
            let mut change = RemoteChange(Some(files.route_failed.clone()));
            let ssh = files.transport()?;
            let response = tokio::select! {
                _ = files.stop.cancelled() => return Err("closed".into()),
                response = timeout(DEADLINE, ssh.cancel_tcpip_forward(LOOPBACK, port.into())) => response,
            };
            if matches!(response, Ok(Ok(()))) {
                change.done();
                Ok(())
            } else {
                Err("tunnelUnknown".into())
            }
        }.await;
        running.close().await;
        result
    }

    pub async fn close_all(&self) -> Vec<Restore> {
        let mut rows = self.running.lock().await;
        let mut recovery = Vec::new();
        for (_, running) in rows.drain() {
            if !running.runtime.listener_failed.load(Relaxed) {
                if let Some(restore) = &running.runtime.restore {
                    recovery.push(restore.clone());
                }
            }
            if running.runtime.spec.mode == Mode::Remote {
                self.remote.remove(running.runtime.bound_port);
            }
            running.close().await;
        }
        recovery
    }
}

async fn copy_count(
    mut input: impl AsyncRead + Unpin,
    mut output: impl AsyncWrite + Unpin,
    count: &AtomicU64,
) -> std::io::Result<()> {
    let mut buffer = vec![0; 16 * 1024];
    loop {
        let size = input.read(&mut buffer).await?;
        if size == 0 {
            return output.shutdown().await;
        }
        output.write_all(&buffer[..size]).await?;
        count.fetch_add(size as u64, Relaxed);
    }
}
async fn pipe(
    listener: impl AsyncRead + AsyncWrite + Unpin,
    target: impl AsyncRead + AsyncWrite + Unpin,
    runtime: &Runtime,
) -> Result {
    let (rx, tx) = tokio::io::split(listener);
    let (dest_rx, dest_tx) = tokio::io::split(target);
    tokio::try_join!(
        copy_count(rx, dest_tx, &runtime.sent),
        copy_count(dest_rx, tx, &runtime.received),
    )
    .map(|_| ())
    .map_err(|_| "tunnelIo".into())
}

async fn socks_reply(socket: &mut TcpStream, code: u8) -> Result {
    socket
        .write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0])
        .await
        .map_err(|_| "tunnelIo".into())
}
async fn socks_target(socket: &mut TcpStream) -> Result<(String, u16)> {
    let mut header = [0; 2];
    socket
        .read_exact(&mut header)
        .await
        .map_err(|_| "tunnelIo")?;
    if header[0] != 5 || header[1] == 0 {
        return Err("tunnelProtocol".into());
    }
    let mut methods = vec![0; header[1] as usize];
    socket
        .read_exact(&mut methods)
        .await
        .map_err(|_| "tunnelIo")?;
    if !methods.contains(&0) {
        let _ = socket.write_all(&[5, 255]).await;
        return Err("tunnelProtocol".into());
    }
    socket.write_all(&[5, 0]).await.map_err(|_| "tunnelIo")?;
    let mut request = [0; 4];
    socket
        .read_exact(&mut request)
        .await
        .map_err(|_| "tunnelIo")?;
    if request[0] != 5 || request[2] != 0 || request[1] != 1 {
        let _ = socks_reply(socket, 7).await;
        return Err("tunnelProtocol".into());
    }
    match crate::proxy::socks_address(socket, request[3]).await {
        Ok((address, port)) if port != 0 => Ok((address.host(), port)),
        _ => {
            let _ = socks_reply(socket, 8).await;
            Err("tunnelProtocol".into())
        }
    }
}

async fn local_client(
    mut socket: TcpStream,
    origin_port: u16,
    ssh: Arc<client::Handle<Client>>,
    runtime: Arc<Runtime>,
) -> Result {
    let _ = socket.set_nodelay(true);
    let dynamic = runtime.spec.mode == Mode::Dynamic;
    let (host, port) = if dynamic {
        timeout(DEADLINE, socks_target(&mut socket))
            .await
            .map_err(|_| "tunnelProtocol")??
    } else {
        (
            crate::proxy::address(&runtime.spec.target_host)?.host(),
            runtime.spec.target_port,
        )
    };
    let channel = timeout(
        DEADLINE,
        ssh.channel_open_direct_tcpip(host, port.into(), LOOPBACK, origin_port.into()),
    )
    .await;
    let channel = match channel {
        Ok(Ok(channel)) => channel,
        _ => {
            if dynamic {
                let _ = socks_reply(&mut socket, 5).await;
            }
            return Err("tunnelTarget".into());
        }
    };
    if dynamic {
        socks_reply(&mut socket, 0).await?;
    }
    pipe(socket, channel.into_stream(), &runtime).await
}

async fn serve(listener: TcpListener, ssh: Arc<client::Handle<Client>>, runtime: Arc<Runtime>) {
    loop {
        tokio::select! {
            biased;
            _ = runtime.stop.cancelled() => break,
            connection = listener.accept() => match connection {
                Ok((socket, origin)) => {
                    let ssh = ssh.clone();
                    runtime.spawn(move |runtime| local_client(socket, origin.port(), ssh, runtime));
                }
                Err(_) => {
                    runtime.fail("bind".into());
                    runtime.listener_failed.store(true, Relaxed);
                    runtime.stop.cancel();
                    break;
                }
            }
        }
    }
    drop(listener);
}

async fn open(
    files: &Files,
    db: &Storage,
    id: String,
    spec: Spec,
    selected: Option<crate::tunnel_catalog::Template>,
    route: Option<String>,
) -> Result<Info> {
    let info = files
        .tunnels
        .start(files, id, spec, selected, route)
        .await?;
    crate::audit::record(
        db,
        crate::audit::Event::TunnelOpen,
        files.profile.get().map(|p| p.id.as_str()),
    )
    .await;
    Ok(info)
}

#[tauri::command]
pub async fn tunnel_list(s: State<'_, Sessions>, id: Id) -> Result<Vec<Info>> {
    Ok(s.files(&id)?.tunnels.list().await)
}

#[tauri::command]
pub async fn tunnel_start(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    spec: Option<Spec>,
    template: Option<TemplateRef>,
) -> Result<Info> {
    let files = s.files(&id)?;
    let identity = crate::ssh_route::checked_route(&db, &files, template.is_some()).await?;
    let (spec, selected) = match (spec, template) {
        (Some(spec), None) => (spec, None),
        (None, Some(reference)) => {
            let selected =
                crate::tunnel_catalog::get(&db, &identity.profile.id, &reference).await?;
            (selected.spec.clone(), Some(selected))
        }
        _ => return Err("invalid".into()),
    };
    open(
        &files,
        &db,
        uuid::Uuid::new_v4().to_string(),
        spec,
        selected,
        Some(identity.stamp()),
    )
    .await
}

#[tauri::command]
pub async fn tunnel_restore(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    restore: Restore,
) -> Result<Info> {
    let files = s.files(&id)?;
    files.allow_write()?;
    let identity = crate::ssh_route::checked_route(&db, &files, true).await?;
    let route = identity.stamp();
    if route != restore.route {
        return Err("stale".into());
    }
    let selected = crate::tunnel_catalog::get(&db, &identity.profile.id, &restore.template).await?;
    let mut spec = selected.spec.clone();
    if !selected.auto_restore
        || restore.port == 0
        || (spec.listen_port != 0 && spec.listen_port != restore.port)
    {
        return Err("stale".into());
    }
    // Even when the template originally picked a dynamic port, reconnect to
    // the same listener. A conflict is reported instead of moving it silently.
    spec.listen_port = restore.port;
    open(
        &files,
        &db,
        uuid::Uuid::new_v4().to_string(),
        spec,
        Some(selected),
        Some(route),
    )
    .await
}

#[tauri::command]
pub async fn tunnel_stop(s: State<'_, Sessions>, id: Id, tunnel: String) -> Result {
    let files = s.files(&id)?;
    files.tunnels.stop_one(&files, &tunnel).await
}

// Existing command names are retained for older callers.
#[tauri::command]
pub async fn start_forward(
    s: State<'_, Sessions>,
    db: State<'_, Storage>,
    id: Id,
    local: u16,
    host: String,
    port: u16,
) -> Result<u16> {
    let files = s.files(&id)?;
    crate::ssh_route::checked_route(&db, &files, false).await?;
    let spec = Spec {
        mode: Mode::Local,
        listen_port: local,
        target_host: host,
        target_port: port,
    };
    Ok(open(&files, &db, "legacy".into(), spec, None, None)
        .await?
        .bound_port)
}

#[tauri::command]
pub async fn stop_forward(s: State<'_, Sessions>, id: Id) -> Result {
    let files = s.files(&id)?;
    files.tunnels.stop_one(&files, "legacy").await
}
