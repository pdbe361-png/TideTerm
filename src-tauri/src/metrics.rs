use crate::session::{Id, Result, Sessions};
use russh::ChannelMsg;
use std::time::Duration;
use tauri::State;
use tokio::time::timeout;

// No parameters from the webview. Report totals only, not processes, interfaces or mount names.
const SAMPLE: &str = r#"export LC_ALL=C
awk '/^cpu / {for(i=2;i<=9;i++) total+=$i;printf "cpu %.0f %.0f\n",total,$5+$6; exit}' /proc/stat
awk '/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{if(t&&a!="")printf "mem %.0f %.0f\n",t,a}' /proc/meminfo
df -Pk / | awk 'NR==2{print "disk",$2,$3}'
awk 'NR>2 && $1!="lo:" {r+=$2;t+=$10}END{printf "net %.0f %.0f\n",r,t}' /proc/net/dev"#;

fn parse(data: &str) -> Result<[[u64; 2]; 4]> {
    let mut metrics = [[0; 2]; 4];
    for (i, name) in ["cpu", "mem", "disk", "net"].iter().enumerate() {
        let mut parts = data
            .lines()
            .map(str::split_whitespace)
            .find(|v| v.clone().next() == Some(*name))
            .ok_or("unsupported")?;
        parts.next();
        for item in &mut metrics[i] {
            *item = parts
                .next()
                .and_then(|v| v.parse().ok())
                .ok_or("unsupported")?
        }
        if i < 3 && (metrics[i][0] == 0 || metrics[i][1] > metrics[i][0]) {
            return Err("unsupported".into());
        }
    }
    Ok(metrics)
}

#[tauri::command]
pub async fn sample_system(s: State<'_, Sessions>, id: Id) -> Result<[[u64; 2]; 4]> {
    let files = s.files(&id)?;
    let sample = async {
        let mut ch = files
            .transport()?
            .channel_open_session()
            .await
            .map_err(|_| "exec")?;
        ch.exec(true, SAMPLE).await.map_err(|_| "exec")?;
        let mut data = Vec::new();
        while let Some(msg) = ch.wait().await {
            match msg {
                ChannelMsg::Data { data: part } => {
                    if data.len() + part.len() > 4096 {
                        return Err("limit".into());
                    }
                    data.extend_from_slice(&part);
                }
                ChannelMsg::Failure => return Err("unsupported".into()),
                ChannelMsg::Eof | ChannelMsg::Close => break,
                _ => {}
            }
        }
        parse(std::str::from_utf8(&data).map_err(|_| "unsupported")?)
    };
    tokio::select! {
      _=files.stop.cancelled()=>Err("closed".into()),
      r=timeout(Duration::from_secs(8),sample)=>r.map_err(|_|"timeout")?,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn metrics_reject_incomplete_or_invalid_data() {
        assert!(parse("cpu 1 9\nmem 1 1\ndisk 1 0\nnet 0 0").is_err());
        assert!(parse("cpu 2 1").is_err());
        assert_eq!(
            parse("cpu 5 3\nmem 4 1\ndisk 10 3\nnet 42 16").unwrap()[3],
            [42, 16]
        )
    }
}
