use crate::{
    actions::valid,
    session::{Id, Result, Sessions},
};
use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, State};
use tokio::io::AsyncReadExt;
const MAX_TOTAL: u64 = 128 * 1024 * 1024;
const MAX_FILE: u64 = 32 * 1024 * 1024;
const MAX_LINES: usize = 500;
#[derive(Deserialize)]
pub struct Search {
    root: String,
    query: String,
    recursive: bool,
    sensitive: bool,
    filter: String,
    encoding: String,
}
#[derive(Serialize)]
struct Hit {
    path: String,
    line: usize,
    text: String,
    offset: u64,
    encoding: String,
    matched: String,
}
#[derive(Serialize, Default)]
pub struct Page {
    hits: Vec<Hit>,
    skips: Vec<(String, &'static str)>,
    checked: usize,
    skipped: usize,
    filtered: usize,
    limited: bool,
    bytes: u64,
    count: usize,
}
impl Page {
    fn skip(&mut self, path: &str, reason: &'static str) {
        self.skipped += 1;
        if self.skipped <= 80 {
            self.skips.push((path.to_owned(), reason))
        }
    }
    fn send(&mut self, events: &Channel<Page>) -> Result {
        events
            .send(Page {
                hits: std::mem::take(&mut self.hits),
                skips: std::mem::take(&mut self.skips),
                ..*self
            })
            .map_err(|_| "closed".into())
    }
}

fn glob(pattern: &str, name: &str) -> bool {
    let pat: Vec<_> = pattern.chars().collect();
    let src: Vec<_> = name.chars().collect();
    let (mut i, mut j, mut star, mut from) = (0, 0, None, 0);
    while i < src.len() {
        if j < pat.len() && pat[j] == '*' {
            star = Some(j);
            j += 1;
            from = i;
        } else if j < pat.len() && (pat[j] == '?' || pat[j] == src[i]) {
            j += 1;
            i += 1;
        } else if let Some(back) = star {
            from += 1;
            i = from;
            j = back + 1;
        } else {
            return false;
        }
    }
    pat[j..].iter().all(|c| *c == '*')
}

fn decode(buf: &[u8], encoding: &str, last: bool) -> Result<(String, usize)> {
    let (text, used) = if encoding == "utf8" {
        let n = match std::str::from_utf8(buf) {
            Ok(_) => buf.len(),
            Err(e) if !last && e.error_len().is_none() => e.valid_up_to(),
            _ => return Err("binary".into()),
        };
        (
            std::str::from_utf8(&buf[..n])
                .map_err(|_| "binary")?
                .to_owned(),
            n,
        )
    } else {
        if last && !buf.len().is_multiple_of(2) {
            return Err("binary".into());
        }
        let mut units: Vec<_> = buf
            .as_chunks::<2>()
            .0
            .iter()
            .map(|v| {
                if encoding == "le" {
                    u16::from_le_bytes([v[0], v[1]])
                } else {
                    u16::from_be_bytes([v[0], v[1]])
                }
            })
            .collect();
        if !last && units.last().is_some_and(|n| (0xd800..=0xdbff).contains(n)) {
            units.pop();
        }
        (
            String::from_utf16(&units).map_err(|_| "binary")?,
            units.len() * 2,
        )
    };
    if text.contains('\0') {
        return Err("binary".into());
    }
    Ok((text, used))
}
fn width(text: &str, encoding: &str) -> u64 {
    if encoding == "utf8" {
        text.len() as u64
    } else {
        text.encode_utf16().count() as u64 * 2
    }
}
fn locate(text: &str, word: &str, sensitive: bool) -> Option<usize> {
    if sensitive {
        return text.find(word);
    }
    let lower = text.to_lowercase();
    let index = lower.find(word)?;
    if text.is_ascii() {
        return Some(index);
    }
    let mut offset = 0;
    for (pos, ch) in text.char_indices() {
        if offset >= index {
            return Some(pos);
        }
        offset += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
    }
    None
}

async fn content(
    cli: &SftpSession,
    path: &str,
    req: &Search,
    word: &str,
    out: &mut Page,
    events: &Channel<Page>,
) -> Result {
    let meta = cli.symlink_metadata(path).await.map_err(|_| "read")?;
    if !meta.is_regular() {
        return Err("special".into());
    }
    let mut file = cli.open(path).await.map_err(|_| "read")?;
    let size = meta.len();
    let cap = size.min(MAX_FILE).min(MAX_TOTAL - out.bytes);
    let (mut line, mut found, mut offset) = (1usize, false, 0u64);
    let mut buf = vec![0u8; 65540];
    let mut suffix = String::new();
    let mut pending = 0;
    let mut encoding = req.encoding.as_str();
    let mut read = 0;
    while read < cap {
        let amount = (cap - read).min(65536) as usize;
        file.read_exact(&mut buf[pending..pending + amount])
            .await
            .map_err(|_| "read")?;
        read += amount as u64;
        out.bytes += amount as u64;
        let data = &buf[..pending + amount];
        if encoding == "auto" {
            encoding = if data.starts_with(&[0xff, 0xfe]) {
                "le"
            } else if data.starts_with(&[0xfe, 0xff]) {
                "be"
            } else {
                "utf8"
            }
        }
        let (decoded, used) = decode(data, encoding, read == size)?;
        for piece in decoded.split_inclusive('\n') {
            let end = piece.ends_with('\n');
            if !found {
                let start = offset - width(&suffix, encoding);
                suffix.push_str(piece);
                if let Some(pos) = locate(&suffix, word, req.sensitive) {
                    let from = suffix[..pos]
                        .char_indices()
                        .rev()
                        .nth(59)
                        .map_or(0, |(i, _)| i);
                    let preview = suffix[from..]
                        .trim_end_matches(['\r', '\n'])
                        .chars()
                        .take(340)
                        .collect();
                    out.hits.push(Hit {
                        path: path.to_owned(),
                        line,
                        text: preview,
                        offset: start + width(&suffix[..pos], encoding),
                        encoding: encoding.into(),
                        matched: suffix[pos..]
                            .chars()
                            .take(req.query.chars().count())
                            .collect(),
                    });
                    out.count += 1;
                    found = true;
                    if out.count >= MAX_LINES {
                        out.limited = true;
                        return Ok(());
                    }
                    if out.hits.len() >= 32 {
                        out.send(events)?
                    }
                }
                if !end {
                    if let Some((i, _)) = suffix.char_indices().rev().nth(255) {
                        suffix.drain(..i);
                    }
                }
            }
            offset += width(piece, encoding);
            if end {
                found = false;
                line += 1;
                suffix.clear()
            }
        }
        pending = pending + amount - used;
        buf.copy_within(used..used + pending, 0);
        if read.is_multiple_of(2097152) {
            out.send(events)?
        }
    }
    if cap < size {
        out.limited = true;
        out.skip(path, "已截断")
    }
    Ok(())
}

async fn search(cli: &SftpSession, req: Search, events: Channel<Page>) -> Result<usize> {
    if req.query.trim().is_empty()
        || req.query.chars().count() > 256
        || req.query.chars().any(char::is_control)
        || req.filter.chars().count() > 256
        || !matches!(req.encoding.as_str(), "utf8" | "le" | "be" | "auto")
        || !(req.root == "/" || valid(&req.root))
    {
        return Err("invalid".into());
    }
    let word = if req.sensitive {
        req.query.clone()
    } else {
        req.query.to_lowercase()
    };
    let filter = req.filter.to_lowercase();
    let patterns: Vec<_> = filter
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let mut pending = std::collections::VecDeque::from([(req.root.clone(), 0)]);
    let mut out = Page::default();
    let mut visited = 0;
    'walk: while let Some((dir, depth)) = pending.pop_front() {
        if !cli.canonicalize(dir.clone()).await.is_ok_and(|v| v == dir) {
            out.skip(&dir, "链接或路径不可用");
            continue;
        }
        let Ok(entries) = cli.read_dir(dir.clone()).await else {
            out.skip(&dir, "目录无法读取");
            continue;
        };
        for e in entries {
            let name = e.file_name();
            if name == "." || name == ".." {
                continue;
            }
            visited += 1;
            if visited > 25000
                || out.bytes >= MAX_TOTAL
                || out.checked >= 5000
                || out.count >= MAX_LINES
            {
                out.limited = true;
                break 'walk;
            }
            let path = format!("{}/{}", dir.trim_end_matches('/'), name);
            if name.contains('/') || !valid(&path) {
                out.skip(&path, "路径异常");
                continue;
            }
            if e.file_type().is_dir() {
                if req.recursive {
                    if depth < 32 {
                        pending.push_back((path, depth + 1))
                    } else {
                        out.limited = true;
                        out.skip(&path, "目录层数超限")
                    }
                }
                continue;
            }
            if !e.file_type().is_file() || name.contains(".tideterm-") && name.ends_with(".part") {
                out.skip(&path, "链接或特殊文件");
                continue;
            }
            let lower = name.to_lowercase();
            if !patterns.is_empty() && !patterns.iter().any(|p| glob(p, &lower)) {
                out.filtered += 1;
                continue;
            }
            out.checked += 1;
            match content(cli, &path, &req, &word, &mut out, &events).await {
                Ok(()) => {}
                Err(e) if e == "closed" => return Err(e),
                Err(e) => out.skip(
                    &path,
                    if e == "binary" {
                        "二进制或编码不符"
                    } else {
                        "读取失败或文件变化"
                    },
                ),
            }
            if out.checked.is_multiple_of(32) || out.count == 1 && !out.hits.is_empty() {
                out.send(&events)?;
            }
        }
    }
    out.send(&events)?;
    Ok(out.count)
}

#[tauri::command]
pub async fn search_files(
    s: State<'_, Sessions>,
    id: Id,
    token: String,
    request: Search,
    events: Channel<Page>,
) -> Result<usize> {
    let files = s.files(&id)?;
    crate::sync::scan(&files, token, async {
        let cli = files.connect().await?;
        let result = search(&cli, request, events).await;
        let _ = cli.close().await;
        result
    })
    .await
}

#[tauri::command]
pub async fn search_context(
    s: State<'_, Sessions>,
    id: Id,
    path: String,
    offset: u64,
    encoding: String,
    matched: String,
) -> Result<String> {
    if !matches!(encoding.as_str(), "le" | "be") {
        return Err("invalid".into());
    }
    let files = s.files(&id)?;
    let work = async {
        let cli = files.connect().await?;
        crate::actions::parent(&cli, &path).await?;
        let meta = cli
            .symlink_metadata(path.clone())
            .await
            .map_err(|_| "read")?;
        if !meta.is_regular() || offset >= meta.len() {
            return Err("changed".into());
        }
        let mut file = cli.open(path).await.map_err(|_| "read")?;
        crate::resume::seek(&mut file, offset).await?;
        let mut buf = vec![0u8; (meta.len() - offset).min(65536) as usize];
        file.read_exact(&mut buf).await.map_err(|_| "read")?;
        let (text, _) = decode(&buf, &encoding, false)?;
        if !text.starts_with(&matched) {
            return Err("changed".into());
        }
        Ok(text)
    };
    tokio::select! {_=files.stop.cancelled()=>Err("closed".into()),res=tokio::time::timeout(std::time::Duration::from_secs(30),work)=>res.map_err(|_|"timeout")?}
}
#[test]
fn t132_decoding() {
    assert!(glob("log-?.*", "log-a.txt"));
    assert!(!glob("*.log", "example.log.bak"));
    assert_eq!(
        decode("中".as_bytes().get(..2).unwrap(), "utf8", false)
            .unwrap()
            .1,
        0
    );
    assert_eq!(decode(&[0xd8, 0x3d], "be", false).unwrap().1, 0);
    assert!(decode(&[0x3d, 0xd8], "le", true).is_err());
    assert_eq!(decode(&[0x4e, 0x2d], "be", true).unwrap().0, "中");
    assert_eq!(locate("İ你好X", "x", false), Some(8));
}
