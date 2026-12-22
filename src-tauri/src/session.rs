use crate::ssh::Replies;
use crate::storage::{Profile, Storage};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
};
use tokio::{
    sync::{mpsc, watch},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

use crate::diagnostics::{record, Record};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;
static OUTPUT_PEAK: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub fn output_peak() -> u64 {
    OUTPUT_PEAK.load(Ordering::Relaxed)
}
const HIGH: u64 = 512 * 1024;
const LOW: u64 = 128 * 1024;
pub const CHUNK: usize = 32 * 1024;
pub type Result<T = ()> = std::result::Result<T, String>;

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Id {
    pub tab_id: String,
    pub connection_id: String,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Prompt {
        endpoint: String,
        request: String,
        kind: String,
        detail: String,
        fields: Vec<(String, bool)>,
    },
    Output {
        end: u64,
        data: Vec<u8>,
    },
    State {
        phase: String,
        reason: String,
        retry: bool,
    },
    Route {
        jump: Option<Box<Profile>>,
        hops: Vec<Profile>,
    },
    RouteProgress {
        index: usize,
    },
    TunnelRecovery {
        tunnels: Vec<crate::tunnel::Restore>,
        retry: bool,
    },
    Health {
        elapsed: u64,
        misses: u8,
    },
    Size {
        cols: u16,
        rows: u16,
    },
}

#[derive(Deserialize)]
pub struct RecoveryCheck {
    pub saved: bool,
    pub jump: Option<Box<Profile>>,
    #[serde(default)]
    pub hops: Option<Vec<Profile>>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Target {
    Echo,
    Local {
        shell: crate::local::LocalShell,
    },
    Ssh {
        profile: Box<Profile>,
        recovery: Option<Box<RecoveryCheck>>,
        #[serde(default, rename = "readOnly")]
        read_only: bool,
    },
}

pub enum Input {
    Data(Vec<u8>),
    Resize(u16, u16),
}
pub type Sink = Arc<dyn Fn(Event) -> Result + Send + Sync>;
pub struct Stream {
    pub input: mpsc::Receiver<Input>,
    pub sink: Sink,
    pub(crate) out: OutputState,
}
pub(crate) struct OutputState {
    ack: watch::Receiver<u64>,
    sent: u64,
    published: Arc<AtomicU64>,
    files: Arc<crate::sftp::Files>,
}
impl OutputState {
    // The offset counts bytes, not IPC messages. Acknowledgements travel independently.
    pub(crate) async fn write(&mut self, sink: &Sink, buf: &[u8]) -> Result {
        for piece in buf.chunks(CHUNK) {
            if self.sent.saturating_sub(*self.ack.borrow()) + piece.len() as u64 > HIGH {
                while self.sent.saturating_sub(*self.ack.borrow_and_update()) > LOW {
                    self.ack.changed().await.map_err(|_| "closed")?;
                }
            }
            self.sent += piece.len() as u64;
            self.published.store(self.sent, Ordering::Release);
            OUTPUT_PEAK.fetch_max(
                self.sent.saturating_sub(*self.ack.borrow()),
                Ordering::Relaxed,
            );
            if let Ok(mut capture) = self.files.log_capture.try_lock() {
                if let Some(feed) = capture.as_mut() {
                    feed.push(piece);
                }
            }
            sink(Event::Output {
                end: self.sent,
                data: piece.to_vec(),
            })?;
        }
        Ok(())
    }
    pub(crate) fn pressure(&self) -> impl Fn() -> bool + 'static {
        let published = self.published.clone();
        let ack = self.ack.clone();
        move || {
            published
                .load(Ordering::Acquire)
                .saturating_sub(*ack.borrow())
                > HIGH - CHUNK as u64
        }
    }
}
impl Stream {
    pub fn phase(&self, phase: &str) -> Result {
        if phase == "online" {
            record(Record::Online)
        }
        (self.sink)(Event::State {
            phase: phase.into(),
            reason: String::new(),
            retry: false,
        })
    }
    pub async fn output(&mut self, buf: &[u8]) -> Result {
        self.out.write(&self.sink, buf).await
    }
    async fn echo(&mut self) -> Result {
        self.phase("online")?;
        self.output(b"\x1b[1;36mTideTerm\x1b[0m  /  ").await?;
        let intro = crate::locale::text(
            "中文回显  \x1b[32m●\x1b[0m  UTF-8\r\n\r\n",
            "Local echo  \x1b[32m●\x1b[0m  UTF-8\r\n\r\n",
        );
        self.output(&intro.as_bytes()[..1]).await?;
        self.output(&intro.as_bytes()[1..]).await?;
        self.output(crate::locale::text(
            "这是本地回显终端，输入的内容不会执行。\r\n\r\n左侧新建 SSH 连接，右上角「本地终端」可打开 PowerShell、CMD 和 WSL。\r\n\x1b[90m按 Enter 换行，Ctrl+L 清屏，默认 Ctrl+Shift+F 查找。\x1b[0m\r\n\r\n\x1b[32m❯\x1b[0m ",
            "This is a local echo terminal. Input is displayed without executing.\r\n\r\nCreate an SSH session on the left, or open PowerShell, CMD, or WSL from Local terminal.\r\n\x1b[90mEnter for newline, Ctrl+L to clear, Ctrl+Shift+F to find.\x1b[0m\r\n\r\n\x1b[32m❯\x1b[0m "
        ).as_bytes()).await?;
        while let Some(msg) = self.input.recv().await {
            match msg {
                Input::Resize(cols, rows) => (self.sink)(Event::Size { cols, rows })?,
                Input::Data(data) => {
                    let mut text = Vec::new();
                    for byte in data {
                        match byte {
                            b'\r' => text.extend_from_slice(b"\r\n\x1b[32m> \x1b[0m"),
                            0x7f | 8 => text.extend_from_slice(b"\x08 \x08"),
                            12 => text.extend_from_slice(b"\x1b[2J\x1b[H"),
                            4 => text.extend_from_slice(b"^D"),
                            b => text.push(b),
                        }
                    }
                    self.output(&text).await?;
                }
            }
        }
        Ok(())
    }
}

struct Entry {
    files: Arc<crate::sftp::Files>,
    replies: Replies,
    id: Id,
    input: mpsc::Sender<Input>,
    ack: watch::Sender<u64>,
    cancel: CancellationToken,
    task: JoinHandle<()>,
    published: Arc<AtomicU64>,
}
impl Drop for Entry {
    fn drop(&mut self) {
        self.files.stop.cancel();
        self.cancel.cancel();
        self.replies.clear();
    }
}

type Registry = Mutex<HashMap<String, Entry>>;

struct WorkerGuard {
    entries: Weak<Registry>,
    id: Id,
    workers: Arc<AtomicUsize>,
    sink: Sink,
    stop: CancellationToken,
    completed: bool,
}
impl WorkerGuard {
    fn retire(&self) -> bool {
        let removed = self.entries.upgrade().and_then(|entries| {
            let mut map = entries.lock().ok()?;
            if map.get(&self.id.tab_id).is_some_and(|e| e.id == self.id) {
                map.remove(&self.id.tab_id)
            } else {
                None
            }
        });
        // Entry destruction cancels only this generation, outside the map lock.
        let owned = removed.is_some();
        drop(removed);
        owned
    }
}
impl Drop for WorkerGuard {
    fn drop(&mut self) {
        let cancelled = self.stop.is_cancelled();
        let owned = self.retire();
        self.workers.fetch_sub(1, Ordering::Relaxed);
        if owned && !cancelled && !self.completed {
            record(Record::Error);
            // An unwinding worker must not bring down other terminal tasks.
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                (self.sink)(Event::State {
                    phase: "offline".into(),
                    reason: "worker".into(),
                    retry: false,
                })
            }));
        }
    }
}

#[derive(Default)]
pub struct Sessions {
    entries: Arc<Registry>,
    store: Option<Storage>,
    workers: Arc<AtomicUsize>,
    shutting_down: AtomicBool,
}
impl Sessions {
    pub fn new(store: Storage) -> Self {
        Self {
            store: Some(store),
            ..Default::default()
        }
    }
    pub fn idle_transfer_channels(&self) -> usize {
        self.entries.lock().map_or(0, |entries| {
            entries
                .values()
                .map(|entry| entry.files.idle_transfer_channels())
                .sum()
        })
    }
    pub fn stop_all(&self) {
        if let Ok(mut entries) = self.entries.lock() {
            // Dropping each entry cancels its file and terminal workers.
            entries.clear();
        }
    }
    pub async fn shutdown(&self) -> Result<bool> {
        let mut entries = {
            let mut map = self.entries.lock().map_err(|_| "busy")?;
            self.shutting_down.store(true, Ordering::Relaxed);
            map.drain().map(|(_, entry)| entry).collect::<Vec<_>>()
        };
        // Cancel the whole window at once. Individual transport and transfer
        // cleanup then execute in parallel before the WebView is destroyed.
        for entry in &entries {
            entry.files.stop.cancel();
            entry.cancel.cancel();
            entry.replies.clear();
        }
        let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
        let mut clean = true;
        for entry in &mut entries {
            match tokio::time::timeout_at(deadline, &mut entry.task).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => clean = false,
                Err(_) => {
                    clean = false;
                    entry.task.abort();
                }
            }
            if tokio::time::timeout_at(deadline, entry.files.wait_idle())
                .await
                .is_err()
            {
                clean = false;
            }
        }
        if !clean {
            record(Record::Error);
        }
        Ok(clean)
    }
    pub fn reply(&self, id: &Id, request: &str, answers: Option<Vec<String>>) -> Result {
        let m = self.entries.lock().map_err(|_| "busy")?;
        let entry = m.get(&id.tab_id).filter(|e| e.id == *id).ok_or("stale")?;
        entry.replies.respond(request, answers)
    }
    pub fn open(&self, id: Id, target: Target, sink: Sink) -> Result {
        let mut map = self.entries.lock().map_err(|_| "busy")?;
        if self.shutting_down.load(Ordering::Relaxed) {
            return Err("closed".into());
        }
        if map.contains_key(&id.tab_id) {
            return Err("duplicate".into());
        }
        let (tx, rx) = mpsc::channel(64);
        let (ack, observed) = watch::channel(0u64);
        let cancel = CancellationToken::new();
        let stop = cancel.clone();
        let store = self.store.clone();
        let replies = Replies::default();
        let read_only = matches!(
            &target,
            Target::Ssh {
                read_only: true,
                ..
            }
        );
        let files = Arc::new(crate::sftp::Files::new(read_only));
        files
            .ssh_requested
            .store(matches!(&target, Target::Ssh { .. }), Ordering::Release);
        let worker_files = files.clone();
        let published = Arc::new(AtomicU64::new(0));
        let counter = published.clone();
        let worker_replies = replies.clone();
        self.workers.fetch_add(1, Ordering::Relaxed);
        let mut guard = WorkerGuard {
            entries: Arc::downgrade(&self.entries),
            id: id.clone(),
            workers: self.workers.clone(),
            sink: sink.clone(),
            stop: stop.clone(),
            completed: false,
        };
        let task = tokio::spawn(async move {
            record(Record::Open);
            let mut stream = Stream {
                input: rx,
                sink: sink.clone(),
                out: OutputState {
                    ack: observed,
                    sent: 0,
                    published: counter,
                    files: worker_files.clone(),
                },
            };
            let result = tokio::select! {
                biased;
                _=stop.cancelled()=>None,
                result=async{match target {
                    Target::Echo=>stream.echo().await,
                    Target::Local{shell}=>crate::local::run(shell,&mut stream).await,
                    Target::Ssh{profile,recovery,..}=>crate::ssh::connect(*profile,recovery.map(|r| *r),store.ok_or("storage")?,worker_replies.clone(),stop.clone(),worker_files.clone(),&mut stream).await
                }}=>Some(result),
            };
            stream.input.close();
            worker_replies.clear();
            worker_files.stop.cancel();
            let tunnels = worker_files.stop_forward().await;
            worker_files.close_transfer_pool().await;
            // A running transfer may still be writing its verified checkpoint.
            // Allow that checkpoint to settle before advertising disconnection.
            if tokio::time::timeout(Duration::from_secs(5), worker_files.wait_idle())
                .await
                .is_err()
            {
                record(Record::Error);
            }
            guard.completed = true;
            let owned = guard.retire();
            let Some(result) = result else { return };
            let reason = result.err().unwrap_or_default();
            record(match reason.as_str() {
                "" | "cancel" => Record::Close,
                "network" => Record::Network,
                "auth" | "key" => Record::Authentication,
                "changed" => Record::FingerprintChanged,
                _ => Record::Error,
            });
            if owned {
                let retry = matches!(reason.as_str(), "network" | "proxyNetwork");
                if worker_files.profile.get().is_some() {
                    let _ = sink(Event::TunnelRecovery {
                        tunnels: if retry { tunnels } else { Vec::new() },
                        retry,
                    });
                }
                let _ = sink(Event::State {
                    phase: "offline".into(),
                    retry,
                    reason,
                });
            }
        });
        map.insert(
            id.tab_id.clone(),
            Entry {
                files,
                replies,
                id,
                input: tx,
                ack,
                cancel,
                task,
                published,
            },
        );
        Ok(())
    }
    pub async fn write(&self, id: &Id, data: Input) -> Result {
        if let Input::Data(buf) = &data {
            if buf.len() > CHUNK {
                return Err("tooLarge".into());
            }
        }
        let tx = {
            let entries = self.entries.lock().map_err(|_| "busy")?;
            let entry = entries
                .get(&id.tab_id)
                .filter(|e| e.id == *id)
                .ok_or("stale")?;
            if matches!(data, Input::Data(_)) {
                entry.files.allow_write()?;
            }
            entry.input.clone()
        };
        tx.send(data).await.map_err(|_| "closed".into())
    }
    pub fn acknowledge(&self, id: &Id, end: u64) -> Result {
        let map = self.entries.lock().map_err(|_| "busy")?;
        if let Some(e) = map.get(&id.tab_id).filter(|e| e.id == *id) {
            if end > e.published.load(Ordering::Acquire) {
                return Err("order".into());
            }
            e.ack.send_if_modified(|v| {
                if end > *v {
                    *v = end;
                    true
                } else {
                    false
                }
            });
        }
        Ok(())
    }
    pub async fn close(&self, id: &Id) -> Result {
        let entry = {
            let mut map = self.entries.lock().map_err(|_| "busy")?;
            if map.get(&id.tab_id).is_none_or(|e| e.id != *id) {
                return Ok(());
            }
            map.remove(&id.tab_id).ok_or("stale")?
        };
        let mut entry = entry;
        record(Record::Close);
        entry.files.stop.cancel();
        entry.cancel.cancel();
        entry.files.stop_forward().await;
        (&mut entry.task).await.map_err(|_| "worker".to_string())?;
        Ok(())
    }
    pub fn files(&self, id: &Id) -> Result<Arc<crate::sftp::Files>> {
        let m = self.entries.lock().map_err(|_| "busy")?;
        Ok(m.get(&id.tab_id)
            .filter(|e| e.id == *id)
            .ok_or("stale")?
            .files
            .clone())
    }
    pub fn probe(&self) -> Result {
        for e in self.entries.lock().map_err(|_| "busy")?.values() {
            if e.files.profile.get().is_some() && !e.task.is_finished() {
                e.files.probe.notify_one()
            }
        }
        Ok(())
    }
    pub fn backlog(&self) -> (usize, u64) {
        let Ok(entries) = self.entries.lock() else {
            return (0, 0);
        };
        entries.values().fold((0, 0), |(input, output), entry| {
            (
                input + entry.input.max_capacity() - entry.input.capacity(),
                output
                    + entry
                        .published
                        .load(Ordering::Relaxed)
                        .saturating_sub(*entry.ack.borrow()),
            )
        })
    }
    pub fn count(&self) -> usize {
        self.workers.load(Ordering::Relaxed)
    }
    pub fn registered(&self) -> usize {
        self.entries.lock().map(|m| m.len()).unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn id(c: &str) -> Id {
        Id {
            tab_id: "a".into(),
            connection_id: c.into(),
        }
    }
    fn channel() -> (Sink, mpsc::UnboundedReceiver<Event>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (
            Arc::new(move |ev| tx.send(ev).map_err(|_| "gone".into())),
            rx,
        )
    }
    #[tokio::test]
    async fn t01_split_order_resize_close_reopen() {
        let sessions = Sessions::default();
        let (send, mut rx) = channel();
        let old = id("old");
        sessions.open(old.clone(), Target::Echo, send).unwrap();
        for x in ["a", "中", "z"] {
            sessions
                .write(&old, Input::Data(x.as_bytes().to_vec()))
                .await
                .unwrap()
        }
        sessions.write(&old, Input::Resize(105, 29)).await.unwrap();
        let mut all = Vec::new();
        let mut split = false;
        loop {
            match rx.recv().await.unwrap() {
                Event::Output { end, data } => {
                    split |= std::str::from_utf8(&data).is_err();
                    all.extend(data);
                    assert_eq!(all.len() as u64, end)
                }
                Event::Size { cols, rows } => {
                    assert_eq!((cols, rows), (105, 29));
                    break;
                }
                _ => {}
            }
        }
        let text = String::from_utf8(all).unwrap();
        assert!(
            split
                && text.contains("中文回显")
                && text.contains("\x1b[32m")
                && text.ends_with("a中z")
        );
        sessions.close(&old).await.unwrap();
        assert!(rx.recv().await.is_none());
        let (send, _rx) = channel();
        sessions.open(id("new"), Target::Echo, send).unwrap();
        sessions.close(&old).await.unwrap();
        assert!(sessions.write(&old, Input::Data(vec![4])).await.is_err());
        assert_eq!(sessions.count(), 1);
        sessions.close(&id("new")).await.unwrap();
        assert_eq!(sessions.count(), 0);
    }
    #[tokio::test]
    async fn slow_reader_does_not_prevent_close() {
        let sessions = Sessions::default();
        let (send, _rx) = channel();
        let i = id("load");
        sessions.open(i.clone(), Target::Echo, send).unwrap();
        for _ in 0..20 {
            sessions
                .write(&i, Input::Data(vec![b'X'; CHUNK]))
                .await
                .unwrap()
        }
        tokio::time::timeout(std::time::Duration::from_secs(2), sessions.close(&i))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(sessions.count(), 0);
    }
    #[tokio::test]
    async fn t160_acknowledgements_cannot_advance_beyond_published_bytes() {
        let sessions = Sessions::default();
        let (send, mut rx) = channel();
        let id = id("ack");
        sessions.open(id.clone(), Target::Echo, send).unwrap();
        loop {
            if let Some(Event::Output { end, .. }) = rx.recv().await {
                assert!(sessions.acknowledge(&id, u64::MAX).is_err());
                sessions.acknowledge(&id, end).unwrap();
                // Duplicate and old acknowledgements never rewind the offset.
                sessions.acknowledge(&id, 0).unwrap();
                let map = sessions.entries.lock().unwrap();
                assert_eq!(*map.get(&id.tab_id).unwrap().ack.borrow(), end);
                break;
            }
        }
        sessions.close(&id).await.unwrap();
    }
    #[tokio::test]
    async fn t162_shutdown_cancels_one_registry_and_blocks_new_work() {
        let first = Sessions::default();
        let second = Sessions::default();
        let (send, _rx) = channel();
        let a = id("a");
        let mut b = id("b");
        b.tab_id = "b".into();
        first.open(a.clone(), Target::Echo, send.clone()).unwrap();
        first.open(b, Target::Echo, send.clone()).unwrap();
        second.open(a.clone(), Target::Echo, send.clone()).unwrap();
        for _ in 0..20 {
            first
                .write(&a, Input::Data(vec![b'X'; CHUNK]))
                .await
                .unwrap();
        }
        assert!(first.shutdown().await.unwrap());
        assert_eq!((first.registered(), first.count()), (0, 0));
        assert!(first.open(a.clone(), Target::Echo, send).is_err());
        assert_eq!((second.registered(), second.count()), (1, 1));
        second.write(&a, Input::Data(vec![4])).await.unwrap();
        second.close(&a).await.unwrap();
    }
    #[tokio::test]
    async fn t159_finished_worker_releases_registry_and_does_not_touch_next_generation() {
        let sessions = Sessions::default();
        let (send, rx) = channel();
        drop(rx);
        let old = id("failed");
        sessions.open(old.clone(), Target::Echo, send).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while sessions.count() != 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(sessions.registered(), 0);
        let (send, _rx) = channel();
        let new = id("new");
        sessions.open(new.clone(), Target::Echo, send).unwrap();
        sessions.close(&old).await.unwrap();
        assert_eq!(sessions.registered(), 1);
        assert!(sessions.write(&old, Input::Data(vec![4])).await.is_err());
        sessions.close(&new).await.unwrap();
        assert_eq!(sessions.registered(), 0);
        assert_eq!(sessions.count(), 0);
    }
}
