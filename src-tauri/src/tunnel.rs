use crate::{
    session::{Id, Result, Sessions},
    ssh::Client,
};
use russh::client::Handle;
use std::{sync::Arc, time::Duration};
use tauri::State;
use tokio::{
    io::copy_bidirectional,
    net::TcpListener,
    task::{JoinHandle, JoinSet},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

pub struct Forward {
    stop: CancellationToken,
    worker: JoinHandle<()>,
}
impl Forward {
    pub async fn close(self) {
        self.stop.cancel();
        let _ = self.worker.await;
    }
}

async fn serve(
    listener: TcpListener,
    ssh: Arc<Handle<Client>>,
    host: String,
    port: u16,
    stop: CancellationToken,
) {
    let mut clients = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _=stop.cancelled()=>break,
            Some(_)=clients.join_next(),if !clients.is_empty()=>{},
            connection=listener.accept(),if clients.len()<16=>{
                let Ok((mut socket,origin))=connection else {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue
                };
                let transport=ssh.clone();
                let host=host.clone();
                clients.spawn(async move{
                    let channel=timeout(Duration::from_secs(15), transport.channel_open_direct_tcpip(host,u32::from(port),"127.0.0.1",u32::from(origin.port()))).await;
                    if let Ok(Ok(channel))=channel {
                        let mut stream=channel.into_stream();
                        let _=copy_bidirectional(&mut socket,&mut stream).await;
                    }
                });
            }
        }
    }
    drop(listener);
    clients.shutdown().await;
}

#[tauri::command]
pub async fn start_forward(
    s: State<'_, Sessions>,
    db: State<'_, crate::storage::Storage>,
    id: Id,
    local: u16,
    host: String,
    port: u16,
) -> Result<u16> {
    if host.is_empty()
        || host.len() > 255
        || port == 0
        || host.contains(|c: char| c.is_control() || c.is_whitespace() || "/\\@".contains(c))
    {
        return Err("invalid".into());
    }
    let files = s.files(&id)?;
    files.allow_write()?;
    let ssh = files.transport()?;
    let mut slot = files.forward.lock().await;
    if slot.is_some() {
        return Err("busy".into());
    }
    // The webview cannot choose the listening interface.
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, local))
        .await
        .map_err(|_| "bind")?;
    let bound = listener.local_addr().map_err(|_| "bind")?.port();
    let stop = files.stop.child_token();
    if stop.is_cancelled() {
        return Err("closed".into());
    }
    let worker = tokio::spawn(serve(listener, ssh, host, port, stop.clone()));
    *slot = Some(Forward { stop, worker });
    crate::audit::record(
        &db,
        crate::audit::Event::TunnelOpen,
        files.profile.get().map(|p| p.id.as_str()),
    )
    .await;
    Ok(bound)
}
#[tauri::command]
pub async fn stop_forward(s: State<'_, Sessions>, id: Id) -> Result {
    s.files(&id)?.stop_forward().await;
    Ok(())
}
