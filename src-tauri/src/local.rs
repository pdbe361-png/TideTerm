use crate::session::{Input, Result, Stream, CHUNK};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, PtySize};
use serde::Deserialize;
use std::{
    env,
    io::{Read, Write},
    path::PathBuf,
};
use tokio::{
    sync::mpsc,
    task::{spawn_blocking, JoinHandle},
};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalShell {
    PowerShell,
    Cmd,
    Wsl,
}

impl LocalShell {
    fn command(&self) -> Result<CommandBuilder> {
        let system = PathBuf::from(env::var_os("SystemRoot").ok_or("local")?).join("System32");
        let (exe, args): (&str, &[&str]) = match self {
            Self::PowerShell => (
                r"WindowsPowerShell\v1.0\powershell.exe",
                &["-NoLogo", "-NoProfile"],
            ),
            Self::Cmd => ("cmd.exe", &["/D"]),
            Self::Wsl => ("wsl.exe", &["--cd", "~"]),
        };
        let path = system.join(exe);
        if !path.is_file() {
            return Err("local".into());
        }
        let mut cmd = CommandBuilder::new(path);
        cmd.args(args);
        cmd.env("TERM", "xterm-256color");
        if let Some(home) = env::var_os("USERPROFILE") {
            cmd.cwd(home)
        }
        #[cfg(debug_assertions)]
        if let Some(dir) = env::var_os("TIDETERM_TEST_DIR") {
            cmd.cwd(dir);
            if matches!(self, Self::Wsl) {
                // Exercise the installed default distro without reading or writing login files or history.
                cmd.args([
                    "--exec",
                    "/usr/bin/env",
                    "HISTFILE=/dev/null",
                    "bash",
                    "--noprofile",
                    "--norc",
                    "-i",
                ]);
            }
        }
        Ok(cmd)
    }
}

struct Guard(Option<Box<dyn ChildKiller + Send + Sync>>);
impl Drop for Guard {
    fn drop(&mut self) {
        if let Some(killer) = self.0.as_mut() {
            let _ = killer.kill();
        }
    }
}
struct Local {
    guard: Guard,
    exit: JoinHandle<std::io::Result<portable_pty::ExitStatus>>,
    input: mpsc::Sender<Input>,
    output: mpsc::Receiver<Vec<u8>>,
}
fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn start(shell: LocalShell) -> Result<Local> {
    let cmd = shell.command()?;
    let pair = native_pty_system()
        .openpty(size(100, 30))
        .map_err(|_| "local")?;
    let master = pair.master;
    let mut reader = master.try_clone_reader().map_err(|_| "local")?;
    let mut writer = master.take_writer().map_err(|_| "local")?;
    let mut child = pair.slave.spawn_command(cmd).map_err(|_| "local")?;
    let guard = Guard(Some(child.clone_killer()));
    drop(pair.slave);
    let (tx, output) = mpsc::channel(8);
    let (input, mut rx) = mpsc::channel(8);
    // ConPTY uses blocking handles. Reading must continue while ClosePseudoConsole drains.
    spawn_blocking(move || {
        let mut buf = vec![0; CHUNK];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            if !tx.is_closed() {
                let _ = tx.blocking_send(buf[..n].to_vec());
            }
        }
    });
    spawn_blocking(move || {
        while let Some(value) = rx.blocking_recv() {
            match value {
                Input::Data(bytes) => {
                    if writer.write_all(&bytes).is_err() {
                        break;
                    }
                }
                Input::Resize(cols, rows) => {
                    let _ = master.resize(size(cols, rows));
                }
            }
        }
        drop(writer);
        drop(master);
    });
    let exit = spawn_blocking(move || child.wait());
    Ok(Local {
        guard,
        exit,
        input,
        output,
    })
}

pub async fn run(shell: LocalShell, stream: &mut Stream) -> Result {
    let Local {
        mut guard,
        mut exit,
        input,
        mut output,
    } = spawn_blocking(move || start(shell))
        .await
        .map_err(|_| "local")??;
    stream.phase("online")?;
    let mut pending = None;
    let result = loop {
        tokio::select! {
            result=&mut exit=>break result.map_err(|_|"local")?.map_err(|_|"local")?,
            bytes=output.recv()=>match bytes{
                Some(buf)=>stream.output(&buf).await?,
                None=>break exit.await.map_err(|_|"local")?.map_err(|_|"local")?,
            },
            msg=stream.input.recv(),if pending.is_none()=>{
                let Some(msg)=msg else{return Ok(())};
                pending=Some(msg);
            },
            slot=input.reserve(),if pending.is_some()=>{
                slot.map_err(|_|"local")?.send(pending.take().ok_or("local")?);
            }
        }
    };
    guard.0 = None;
    // Closing the master releases the final screen updates and EOF.
    drop(input);
    while let Some(buf) = output.recv().await {
        stream.output(&buf).await?;
    }
    if !result.success() {
        return Err("localExit".into());
    }
    Ok(())
}
