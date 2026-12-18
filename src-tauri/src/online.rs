//! GitHub Releases is the only production update source. The Tauri updater
//! verifies both the installer bytes and the version bound to their signature.
use crate::{
    maintenance::{self, Maintenance, SetupPreview},
    session::Result,
};
use reqwest::{redirect::Policy, Client, Response, Url};
use serde::Serialize;
use serde_json::Value;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const REPO: &str = "pdbe361-png/TideTerm";
const TARGET: &str = "windows-x86_64";
const MANIFEST_LIMIT: usize = 128 * 1024;
const HISTORY_LIMIT: usize = 4 * 1024 * 1024;
const INSTALLER_LIMIT: usize = 256 * 1024 * 1024;

#[derive(Clone)]
struct Source {
    web: String,
    api: String,
    test_key: Option<String>,
}

impl Source {
    fn production() -> Self {
        Self {
            web: "https://github.com".into(),
            api: "https://api.github.com".into(),
            test_key: None,
        }
    }

    fn load() -> Result<Self> {
        #[cfg(debug_assertions)]
        if let Some(directory) = std::env::var_os("TIDETERM_TEST_DIR") {
            let file = std::path::PathBuf::from(directory).join("online-source.json");
            if file.exists() {
                let bytes = std::fs::read(file).map_err(|_| "format")?;
                let raw: Value = serde_json::from_slice(&bytes).map_err(|_| "format")?;
                let base = raw["baseUrl"].as_str().ok_or("format")?;
                let url = Url::parse(base).map_err(|_| "format")?;
                if url.scheme() != "http"
                    || url.host_str() != Some("127.0.0.1")
                    || url.port().is_none()
                    || url.path() != "/"
                    || url.query().is_some()
                    || url.fragment().is_some()
                    || !url.username().is_empty()
                    || url.password().is_some()
                {
                    return Err("source".into());
                }
                let base = url.origin().ascii_serialization();
                return Ok(Self {
                    web: base.clone(),
                    api: base,
                    test_key: Some(raw["publicKey"].as_str().ok_or("format")?.to_owned()),
                });
            }
        }
        Ok(Self::production())
    }

    fn latest_url(&self) -> String {
        format!("{}/{REPO}/releases/latest/download/latest.json", self.web)
    }

    fn manifest_url(&self, version: &str) -> String {
        format!(
            "{}/{REPO}/releases/download/v{version}/latest.json",
            self.web
        )
    }

    fn setup_url(&self, version: &str) -> String {
        format!(
            "{}/{REPO}/releases/download/v{version}/{}",
            self.web,
            setup_name(version)
        )
    }

    fn redirect_allowed(&self, url: &Url) -> bool {
        if !url.username().is_empty() || url.password().is_some() {
            return false;
        }
        if self.test_key.is_some() {
            return url.origin().ascii_serialization() == self.web;
        }
        url.scheme() == "https"
            && url.port_or_known_default() == Some(443)
            && matches!(
                url.host_str(),
                Some(
                    "github.com"
                        | "api.github.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                        | "github-releases.githubusercontent.com"
                )
            )
    }

    fn client(&self) -> Result<Client> {
        // Updater's Rustls backend uses Ring. These bounded native requests use
        // the same certificate validation and the user's configured proxy.
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            #[allow(deprecated)]
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let source = self.clone();
        let mut builder = Client::builder()
            .user_agent(concat!("TideTerm/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(30))
            .redirect(Policy::custom(move |attempt| {
                if attempt.previous().len() >= 6 || !source.redirect_allowed(attempt.url()) {
                    attempt.error("untrusted release redirect")
                } else {
                    attempt.follow()
                }
            }));
        if self.test_key.is_some() {
            builder = builder.no_proxy();
        }
        builder.build().map_err(|_| "network".into())
    }
}

fn canonical_version(value: &str) -> Option<[u32; 3]> {
    let number = crate::release::version(value)?;
    (value == display_version(number) && number.iter().all(|n| *n <= u16::MAX as u32))
        .then_some(number)
}

fn display_version(number: [u32; 3]) -> String {
    format!("{}.{}.{}", number[0], number[1], number[2])
}

fn setup_name(version: &str) -> String {
    format!("TideTerm_{version}_x64-setup.exe")
}

fn note_text(value: &Value) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(12000)
        .collect()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseInfo {
    version: String,
    notes: String,
    date: Option<String>,
}

fn manifest_details(raw: &Value, source: &Source) -> Result<ReleaseInfo> {
    let version = raw["version"].as_str().ok_or("format")?;
    canonical_version(version).ok_or("format")?;
    let platform = &raw["platforms"][TARGET];
    if platform["url"].as_str() != Some(source.setup_url(version).as_str()) {
        return Err("source".into());
    }
    let signature = platform["signature"].as_str().ok_or("format")?;
    if signature.is_empty() || signature.len() > 4096 {
        return Err("signature".into());
    }
    Ok(ReleaseInfo {
        version: version.to_owned(),
        notes: note_text(&raw["notes"]),
        date: raw["pub_date"].as_str().map(str::to_owned),
    })
}

fn restore(app: &AppHandle, source: &Source, raw: Value, version: &str) -> Result<Update> {
    let details = manifest_details(&raw, source)?;
    if details.version != version {
        return Err("stale".into());
    }
    let target = version.to_owned();
    // The command has already checked the allowed direction against the actual
    // running and registered versions. This comparator admits just the selected tag.
    let mut builder = app
        .updater_builder()
        .target(TARGET)
        .version_comparator(move |_, release| release.version.to_string() == target);
    if let Some(key) = &source.test_key {
        builder = builder.pubkey(key);
    }
    let update = builder
        .build()
        .map_err(|_| "format")?
        .restore_update(raw)
        .map_err(|_| "format")?
        .ok_or("format")?;
    if update.download_url.as_str() != source.setup_url(version) {
        return Err("source".into());
    }
    Ok(update)
}

async fn read_body(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err("large".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
        if bytes.len() + chunk.len() > limit {
            return Err("large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn json_at(client: &Client, url: String, limit: usize) -> Result<Option<Value>> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .timeout(Duration::from_secs(25))
        .send()
        .await
        .map_err(|_| "network")?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err("network".into());
    }
    let bytes = read_body(response, limit).await?;
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| "format".into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    baseline: String,
    available: bool,
    release: Option<ReleaseInfo>,
}

#[tauri::command]
pub async fn online_check(app: AppHandle) -> Result<Check> {
    let source = Source::load()?;
    let client = source.client()?;
    let baseline = maintenance::online_baseline(false);
    let raw = json_at(&client, source.latest_url(), MANIFEST_LIMIT).await?;
    let release = if let Some(raw) = raw {
        let details = manifest_details(&raw, &source)?;
        restore(&app, &source, raw, &details.version)?;
        Some(details)
    } else {
        None
    };
    let available = release
        .as_ref()
        .and_then(|item| canonical_version(&item.version))
        .is_some_and(|target| target > baseline);
    Ok(Check {
        baseline: display_version(baseline),
        available,
        release,
    })
}

fn historical_release(raw: &Value, baseline: [u32; 3]) -> Option<ReleaseInfo> {
    if raw["draft"].as_bool() != Some(false) || raw["prerelease"].as_bool() != Some(false) {
        return None;
    }
    let version = raw["tag_name"].as_str()?.strip_prefix('v')?;
    if canonical_version(version)? >= baseline {
        return None;
    }
    let installer = setup_name(version);
    let signature = format!("{installer}.sig");
    let assets = raw["assets"].as_array()?;
    for required in ["latest.json", installer.as_str(), signature.as_str()] {
        if !assets.iter().any(|asset| {
            asset["name"].as_str() == Some(required) && asset["state"].as_str() == Some("uploaded")
        }) {
            return None;
        }
    }
    Some(ReleaseInfo {
        version: version.to_owned(),
        notes: note_text(&raw["body"]),
        date: raw["published_at"].as_str().map(str::to_owned),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    baseline: String,
    releases: Vec<ReleaseInfo>,
    more: bool,
}

#[tauri::command]
pub async fn online_history(page: u32) -> Result<History> {
    if !(1..=100).contains(&page) {
        return Err("format".into());
    }
    let source = Source::load()?;
    let client = source.client()?;
    let baseline = maintenance::online_baseline(true);
    let url = format!(
        "{}/repos/{REPO}/releases?per_page=30&page={page}",
        source.api
    );
    let raw = json_at(&client, url, HISTORY_LIMIT)
        .await?
        .unwrap_or(Value::Array(Vec::new()));
    let items = raw.as_array().ok_or("format")?;
    let mut releases: Vec<_> = items
        .iter()
        .filter_map(|raw| historical_release(raw, baseline))
        .collect();
    releases.sort_by_key(|release| std::cmp::Reverse(canonical_version(&release.version)));
    Ok(History {
        baseline: display_version(baseline),
        releases,
        more: items.len() == 30 && page < 100,
    })
}

#[derive(Default)]
pub struct OnlineState(Mutex<Option<(Uuid, CancellationToken)>>);

struct DownloadLease<'a> {
    state: &'a OnlineState,
    id: Uuid,
    cancel: CancellationToken,
}

impl<'a> DownloadLease<'a> {
    fn start(state: &'a OnlineState, id: Uuid) -> Result<Self> {
        let mut active = state.0.lock().map_err(|_| "maintenance")?;
        if active.is_some() {
            return Err("busy".into());
        }
        let cancel = CancellationToken::new();
        *active = Some((id, cancel.clone()));
        Ok(Self { state, id, cancel })
    }
}

impl Drop for DownloadLease<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.state.0.lock() {
            if active.as_ref().is_some_and(|(id, _)| *id == self.id) {
                *active = None;
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    stage: &'static str,
    received: u64,
    total: Option<u64>,
}

fn progress(
    channel: &Channel<Progress>,
    stage: &'static str,
    received: u64,
    total: Option<u64>,
) -> Result<()> {
    channel
        .send(Progress {
            stage,
            received,
            total,
        })
        .map_err(|_| "cancelled".into())
}

fn check_direction(version: &str, rollback: bool, baseline: [u32; 3]) -> Result<()> {
    let target = canonical_version(version).ok_or("format")?;
    if (rollback && target < baseline) || (!rollback && target > baseline) {
        Ok(())
    } else {
        Err("direction".into())
    }
}

async fn fetch_installer(
    app: &AppHandle,
    source: &Source,
    version: &str,
    rollback: bool,
    channel: &Channel<Progress>,
) -> Result<(Update, Vec<u8>)> {
    let client = source.client()?;
    progress(channel, "manifest", 0, None)?;
    let manifest_url = if rollback {
        let url = format!("{}/repos/{REPO}/releases/tags/v{version}", source.api);
        let release = json_at(&client, url, HISTORY_LIMIT)
            .await?
            .ok_or("unavailable")?;
        let info = historical_release(&release, maintenance::online_baseline(true))
            .ok_or("unavailable")?;
        if info.version != version {
            return Err("stale".into());
        }
        source.manifest_url(version)
    } else {
        source.latest_url()
    };
    let raw = json_at(&client, manifest_url, MANIFEST_LIMIT)
        .await?
        .ok_or("unavailable")?;
    let update = restore(app, source, raw, version)?;
    let mut response = client
        .get(update.download_url.clone())
        .header(reqwest::header::ACCEPT, "application/octet-stream")
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|_| "network")?;
    if !response.status().is_success() {
        return Err("network".into());
    }
    let total = response.content_length();
    if total.is_some_and(|size| size == 0 || size > INSTALLER_LIMIT as u64) {
        return Err("large".into());
    }
    let mut bytes = Vec::new();
    progress(channel, "downloading", 0, total)?;
    let mut last = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
        if bytes.len() + chunk.len() > INSTALLER_LIMIT {
            return Err("large".into());
        }
        bytes.extend_from_slice(&chunk);
        if last.elapsed() >= Duration::from_millis(100) {
            progress(channel, "downloading", bytes.len() as u64, total)?;
            last = Instant::now();
        }
    }
    if bytes.is_empty() || total.is_some_and(|size| size != bytes.len() as u64) {
        return Err("network".into());
    }
    progress(
        channel,
        "verifying",
        bytes.len() as u64,
        Some(bytes.len() as u64),
    )?;
    Ok((update, bytes))
}

#[tauri::command]
pub async fn online_download(
    app: AppHandle,
    online: State<'_, OnlineState>,
    maintenance: State<'_, Maintenance>,
    operation: Uuid,
    version: String,
    rollback: bool,
    channel: Channel<Progress>,
) -> Result<SetupPreview> {
    if app.state::<crate::lock::Security>().locked() {
        return Err("locked".into());
    }
    let baseline = maintenance::online_baseline(rollback);
    check_direction(&version, rollback, baseline)?;
    let lease = DownloadLease::start(&online, operation)?;
    let source = Source::load()?;
    let (update, bytes) = tokio::select! {
        _ = lease.cancel.cancelled() => Err("cancelled".into()),
        result = fetch_installer(&app, &source, &version, rollback, &channel) => result,
    }?;
    let bytes = tokio::task::spawn_blocking(move || {
        update.verify(&bytes).map_err(|_| "signature")?;
        Ok::<_, String>(bytes)
    })
    .await
    .map_err(|_| "signature")??;
    if lease.cancel.is_cancelled() {
        return Err("cancelled".into());
    }
    if app.state::<crate::lock::Security>().locked() {
        return Err("locked".into());
    }
    if maintenance::online_baseline(rollback) != baseline {
        return Err("stale".into());
    }
    maintenance
        .stage_online(bytes, version, rollback, &lease.cancel)
        .await
}

#[tauri::command]
pub fn online_cancel(online: State<'_, OnlineState>, operation: Uuid) -> Result<bool> {
    let active = online.0.lock().map_err(|_| "maintenance")?;
    if let Some((id, cancel)) = active.as_ref() {
        if *id == operation {
            cancel.cancel();
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn manifest(version: &str) -> Value {
        json!({
            "version": version,
            "platforms": {TARGET: {
                "url": Source::production().setup_url(version),
                "signature": "signature"
            }}
        })
    }

    #[test]
    fn fixed_version_and_source() {
        let source = Source::production();
        assert!(manifest_details(&manifest("1.0.5"), &source).is_ok());
        for bad in ["v1.0.5", "1.00.5", "1.0.5-rc", "1.0.65536", "../1.0.5"] {
            assert!(manifest_details(&manifest(bad), &source).is_err());
        }
        let mut raw = manifest("1.0.5");
        raw["platforms"][TARGET]["url"] = json!("https://example.com/TideTerm_1.0.5_x64-setup.exe");
        assert!(manifest_details(&raw, &source).is_err());
        assert!(source.redirect_allowed(
            &Url::parse("https://release-assets.githubusercontent.com/asset").unwrap()
        ));
        for bad in [
            "http://github.com/",
            "https://github.com:8443/",
            "https://github.com.evil.test/",
            "https://abc@github.com/",
        ] {
            assert!(!source.redirect_allowed(&Url::parse(bad).unwrap()));
        }
    }

    #[test]
    fn history_and_direction() {
        let mut raw = json!({
            "tag_name": "v1.0.4", "draft": false, "prerelease": false,
            "assets": [
                {"name": "latest.json", "state": "uploaded"},
                {"name": "TideTerm_1.0.4_x64-setup.exe", "state": "uploaded"},
                {"name": "TideTerm_1.0.4_x64-setup.exe.sig", "state": "uploaded"}
            ]
        });
        assert!(historical_release(&raw, [1, 0, 5]).is_some());
        assert!(historical_release(&raw, [1, 0, 4]).is_none());
        raw["prerelease"] = json!(true);
        assert!(historical_release(&raw, [1, 0, 5]).is_none());
        raw["prerelease"] = json!(false);
        raw["assets"][0]["state"] = json!("new");
        assert!(historical_release(&raw, [1, 0, 5]).is_none());
        assert!(check_direction("1.0.6", false, [1, 0, 5]).is_ok());
        assert!(check_direction("1.0.4", false, [1, 0, 5]).is_err());
        assert!(check_direction("1.0.4", true, [1, 0, 5]).is_ok());
        assert!(check_direction("1.0.5", true, [1, 0, 5]).is_err());
    }

    // The release workflow supplies the actual build folder to this test after
    // packaging. The same Minisign implementation is used by the Tauri updater.
    #[test]
    fn signed_release_artifact() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use minisign_verify::{PublicKey, Signature};
        let Some(directory) = std::env::var_os("TIDETERM_RELEASE_DIR") else {
            return;
        };
        let directory = std::path::PathBuf::from(directory);
        let raw: Value =
            serde_json::from_slice(&std::fs::read(directory.join("latest.json")).unwrap()).unwrap();
        let details = manifest_details(&raw, &Source::production()).unwrap();
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let pubkey = config["plugins"]["updater"]["pubkey"].as_str().unwrap();
        let public =
            PublicKey::decode(&String::from_utf8(STANDARD.decode(pubkey).unwrap()).unwrap())
                .unwrap();
        let encoded = raw["platforms"][TARGET]["signature"].as_str().unwrap();
        let signature =
            Signature::decode(&String::from_utf8(STANDARD.decode(encoded).unwrap()).unwrap())
                .unwrap();
        let package = std::fs::read(directory.join(setup_name(&details.version))).unwrap();
        public.verify(&package, &signature, true).unwrap();
        let version_field = signature
            .trusted_comment()
            .split('\t')
            .find_map(|field| field.strip_prefix("version:"));
        assert_eq!(version_field, Some(details.version.as_str()));
    }
}
