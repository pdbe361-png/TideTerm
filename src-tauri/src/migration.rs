//! Portable, versioned configuration packages. Secrets are optional, encrypted
//! in transit and bound to the exact selected profile on both devices.
use crate::{
    assistant,
    backup::{self, Backup},
    organizer::Detail,
    protection, secure,
    session::Result,
    storage::{Profile, SecretOp, Storage},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, Transaction};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};
use tauri::State;
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

const FORMAT: &str = "TideTerm/config-3";
const AI_PROFILES_FORMAT: &str = "TideTerm/config-4";
const MAX_PROFILES: usize = 10000;
type Tx<'a> = Transaction<'a, Sqlite>;
fn storage(_: sqlx::Error) -> String {
    "storage".into()
}
fn format(_: serde_json::Error) -> String {
    "format".into()
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Credential {
    profile: String,
    ssh: Option<String>,
    proxy: Option<String>,
}
impl Drop for Credential {
    fn drop(&mut self) {
        self.ssh.zeroize();
        self.proxy.zeroize();
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Tunnel {
    profile: String,
    template: crate::tunnel_catalog::Template,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Extras {
    pub(crate) tunnels: Vec<Tunnel>,
    batch: Vec<crate::batch_catalog::Item>,
    deploy: Vec<crate::deploy_catalog::Template>,
    monitor: Vec<crate::monitor_archive::Preset>,
    ai: Option<assistant::Settings>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    ai_profiles: Vec<crate::assistant_profiles::ExportedProfile>,
    presets: Vec<crate::library::Preset>,
    monitor_policy: Option<crate::monitor_archive::Policy>,
    transfer_policy: Option<crate::transfer_control::Preferences>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Package {
    format: String,
    pub(crate) backup: Backup,
    pub(crate) extras: Extras,
    credentials: Vec<Credential>,
    #[serde(default)]
    pub(crate) identity_files: HashMap<String, String>,
    #[serde(default)]
    pub(crate) warnings: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ExportOptions {
    ids: Vec<String>,
    preferences: bool,
    code: bool,
    tools: bool,
    credentials: bool,
    #[serde(default)]
    sync: bool,
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct ImportOptions {
    ids: Option<Vec<String>>,
    decisions: std::collections::BTreeMap<String, String>,
    preferences: bool,
    code: bool,
    tools: bool,
    credentials: bool,
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    profiles: usize,
    ssh_credentials: usize,
    proxy_credentials: usize,
    tools: usize,
    warnings: Vec<String>,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PreviewRow {
    id: String,
    name: String,
    host: String,
    user: String,
    port: u16,
    group: String,
    jump_id: String,
    dependency: bool,
    selected: bool,
    status: String,
    action: String,
    target: String,
    can_merge: bool,
    ssh_credential: bool,
    proxy_credential: bool,
    identity_file: Option<String>,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    stamp: String,
    rows: Vec<PreviewRow>,
    added: usize,
    merged: usize,
    kept: usize,
    skipped: usize,
    ssh_credentials: usize,
    proxy_credentials: usize,
    restored_credentials: usize,
    preserved_credentials: usize,
    failed_credentials: usize,
    tools: usize,
    has_preferences: bool,
    encrypted: bool,
    has_credentials: bool,
    warnings: Vec<String>,
    snapshot: String,
}
fn closure(profiles: &[Profile], ids: &[String]) -> Result<HashSet<String>> {
    let map: HashMap<_, _> = profiles.iter().map(|p| (p.id.as_str(), p)).collect();
    if map.len() != profiles.len() || profiles.len() > MAX_PROFILES || ids.len() > MAX_PROFILES {
        return Err("format".into());
    }
    let mut selected = HashSet::new();
    for id in ids {
        let mut chain = HashSet::new();
        let mut current = id.as_str();
        while !current.is_empty() {
            if !chain.insert(current) || chain.len() > crate::ssh_route::MAX_HOPS + 1 {
                return Err("jumpCycle".into());
            }
            let p = map.get(current).ok_or("dependency")?;
            selected.insert(p.id.clone());
            current = &p.jump_id;
        }
    }
    Ok(selected)
}
fn remap_members(members: &mut Vec<String>, mapping: &HashMap<String, String>) {
    let mut seen = HashSet::new();
    *members = members
        .iter()
        .filter_map(|id| mapping.get(id))
        .filter(|id| seen.insert((*id).clone()))
        .cloned()
        .collect();
}
fn remap_items(b: &mut Backup, mapping: &HashMap<String, String>) {
    b.items.retain_mut(|item| match &mut item.detail {
        Detail::Project { members } => {
            remap_members(members, mapping);
            !members.is_empty()
        }
        Detail::Layout { tabs, .. } => {
            for key in tabs {
                let Some((prefix, id)) = key.split_once(':') else {
                    continue;
                };
                if !matches!(prefix, "ssh" | "ssh-ro") {
                    continue;
                }
                let Some(target) = mapping.get(id) else {
                    return false;
                };
                *key = format!("{prefix}:{target}");
            }
            true
        }
        Detail::Plugin { enabled, .. } => {
            *enabled = false;
            true
        }
        _ => true,
    });
}
fn remap_extras(e: &mut Extras, mapping: &HashMap<String, String>, code: bool) {
    e.tunnels.retain_mut(|t| {
        if let Some(id) = mapping.get(&t.profile) {
            t.profile = id.clone();
            t.template.auto_restore = false;
            true
        } else {
            false
        }
    });
    e.batch.retain_mut(|item| match &mut item.detail {
        crate::batch_catalog::Detail::Targets { members } => {
            remap_members(members, mapping);
            !members.is_empty()
        }
        crate::batch_catalog::Detail::Template { .. } => code,
    });
    if !code {
        e.deploy.clear();
    }
    e.deploy.retain_mut(|t| {
        remap_members(&mut t.members, mapping);
        !t.members.is_empty()
    });
    e.monitor.retain_mut(|t| {
        remap_members(&mut t.members, mapping);
        !t.members.is_empty()
    });
    if let Some(ai) = e.ai.as_mut() {
        ai.enabled = false;
    }
}
async fn read_extras(tx: &mut Tx<'_>) -> Result<Extras> {
    let mut e = Extras::default();
    let records: Vec<(String, String, i64, Vec<u8>)> =
        sqlx::query_as("SELECT profile,id,rev,body FROM tunnel_template ORDER BY id")
            .fetch_all(&mut **tx)
            .await
            .map_err(storage)?;
    for (profile, id, rev, body) in records {
        e.tunnels.push(Tunnel {
            template: crate::tunnel_catalog::decode(&profile, id, rev, body)?,
            profile,
        });
    }
    let records: Vec<(String, Vec<u8>)> =
        sqlx::query_as("SELECT id,body FROM batch_catalog ORDER BY id")
            .fetch_all(&mut **tx)
            .await
            .map_err(storage)?;
    for (id, body) in records {
        e.batch.push(crate::batch_catalog::decode(id, body)?);
    }
    let records:Vec<(String,i64,Vec<u8>)>=sqlx::query_as("SELECT t.id,t.rev,v.body FROM deploy_templates t JOIN deploy_template_versions v ON v.id=t.id AND v.rev=t.rev WHERE t.archived=0 ORDER BY t.id").fetch_all(&mut **tx).await.map_err(storage)?;
    for (id, rev, body) in records {
        e.deploy
            .push(crate::deploy_catalog::decode(&id, rev, &body)?);
    }
    let records: Vec<(String, Vec<u8>)> =
        sqlx::query_as("SELECT id,body FROM monitor_presets ORDER BY id")
            .fetch_all(&mut **tx)
            .await
            .map_err(storage)?;
    for (id, body) in records {
        let clear = Zeroizing::new(
            protection::open(&format!("monitor-preset:{id}"), &body).map_err(storage)?,
        );
        let preset: crate::monitor_archive::Preset =
            serde_json::from_slice(&clear).map_err(format)?;
        if !preset.valid() || preset.id != id {
            return Err("storage".into());
        }
        e.monitor.push(preset);
    }
    let presets: Vec<String> =
        sqlx::query_scalar("SELECT body FROM session_template ORDER BY name")
            .fetch_all(&mut **tx)
            .await
            .map_err(storage)?;
    e.presets = presets
        .iter()
        .map(|body| serde_json::from_str(body).map_err(format))
        .collect::<Result<_>>()?;
    let monitor: Option<String> =
        sqlx::query_scalar("SELECT body FROM monitor_archive_policy WHERE id=1")
            .fetch_optional(&mut **tx)
            .await
            .map_err(storage)?;
    e.monitor_policy = monitor
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(format)?;
    let transfer: Option<String> =
        sqlx::query_scalar("SELECT body FROM transfer_preferences WHERE id=1")
            .fetch_optional(&mut **tx)
            .await
            .map_err(storage)?;
    e.transfer_policy = transfer
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(format)?;
    let body: Option<String> = sqlx::query_scalar("SELECT body FROM ai_provider WHERE id=1")
        .fetch_optional(&mut **tx)
        .await
        .map_err(storage)?;
    if let Some(body) = body {
        let provider: assistant::Provider = serde_json::from_str(&body).map_err(format)?;
        provider.settings.endpoint()?;
        if crate::redaction::text(&provider.settings.base_url).1 == 0 {
            e.ai = Some(provider.settings);
        }
    }
    e.ai_profiles = crate::assistant_profiles::export(tx).await?;
    Ok(e)
}
fn tool_count(e: &Extras) -> usize {
    e.tunnels.len()
        + e.batch.len()
        + e.deploy.len()
        + e.monitor.len()
        + usize::from(e.ai.is_some())
        + e.ai_profiles.len()
        + e.presets.len()
        + usize::from(e.monitor_policy.is_some())
        + usize::from(e.transfer_policy.is_some())
}
async fn gather(store: &Storage, opts: &ExportOptions) -> Result<Package> {
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(storage)?;
    let raw: Vec<String> = sqlx::query_scalar("SELECT body FROM profiles ORDER BY rowid")
        .fetch_all(&mut *tx)
        .await
        .map_err(storage)?;
    let actual: Vec<Profile> = raw
        .iter()
        .map(|s| serde_json::from_str(s).map_err(format))
        .collect::<Result<_>>()?;
    let selected = closure(&actual, &opts.ids)?;
    if selected.is_empty() {
        return Err("invalid".into());
    }
    let mut backup = backup::snapshot_from(&mut tx, opts.code, opts.preferences).await?;
    crate::organizer::enrich_extensions(&mut tx, &mut backup.items).await?;
    if !opts.preferences {
        backup.settings = None;
        backup.terminal = None;
        backup.workspace = None;
    }
    backup.profiles.retain(|p| selected.contains(&p.id));
    let mapping = selected.iter().map(|id| (id.clone(), id.clone())).collect();
    remap_items(&mut backup, &mapping);
    let mut extras = if opts.tools {
        read_extras(&mut tx).await?
    } else {
        Extras::default()
    };
    remap_extras(&mut extras, &mapping, opts.code);
    if !opts.preferences {
        extras.transfer_policy = None;
    }
    let mut credentials = Vec::new();
    if opts.credentials {
        for p in actual.iter().filter(|p| selected.contains(&p.id)) {
            let ssh = if p.remember && p.auth == "password" && p.key_path.is_empty() {
                store.migration_secret(p, false, SecretOp::Read).await?
            } else {
                None
            };
            let proxy = if p
                .proxy
                .as_ref()
                .is_some_and(|v| v.remember && !v.user.is_empty())
            {
                store.migration_secret(p, true, SecretOp::Read).await?
            } else {
                None
            };
            if ssh.is_some() || proxy.is_some() {
                credentials.push(Credential {
                    profile: p.id.clone(),
                    ssh,
                    proxy,
                });
            }
        }
    }
    tx.commit().await.map_err(storage)?;
    Ok(Package {
        format: if extras.ai_profiles.is_empty() { FORMAT } else { AI_PROFILES_FORMAT }.into(),
        backup,
        extras,
        credentials,
        identity_files: HashMap::new(),
        warnings: Vec::new(),
    })
}
fn validate(package: &Package, encrypted: bool) -> Result {
    if !matches!(package.format.as_str(), FORMAT | AI_PROFILES_FORMAT)
        || package.format == FORMAT && !package.extras.ai_profiles.is_empty()
        || !matches!(
            package.backup.format.as_str(),
            "TideTerm/config-1" | "TideTerm/config-2"
        )
        || package.backup.profiles.len() > MAX_PROFILES
        || package
            .backup
            .profiles
            .iter()
            .any(|p| !backup::check_profile(p))
        || package.credentials.len() > MAX_PROFILES
        || !encrypted && !package.credentials.is_empty()
        || package.warnings.len() > 128
        || package.warnings.iter().any(|s| s.len() > 512)
    {
        return Err("format".into());
    }

    let all: Vec<String> = package
        .backup
        .profiles
        .iter()
        .map(|p| p.id.clone())
        .collect();
    closure(&package.backup.profiles, &all)?;
    let profiles: HashMap<_, _> = package.backup.profiles.iter().map(|p| (&p.id, p)).collect();
    let mut seen = HashSet::new();
    for c in &package.credentials {
        let p = profiles.get(&c.profile).ok_or("format")?;
        if !seen.insert(&c.profile)
            || c.ssh.is_some() && p.auth != "password"
            || c.proxy.is_some() && !p.proxy.as_ref().is_some_and(|v| !v.user.is_empty())
            || [&c.ssh, &c.proxy]
                .iter()
                .any(|v| v.as_ref().is_some_and(|s| s.len() > 4096))
            || c.ssh.is_none() && c.proxy.is_none()
        {
            return Err("format".into());
        }
    }
    for (id, path) in &package.identity_files {
        if !profiles.get(id).is_some_and(|p| p.auth == "key")
            || path.is_empty()
            || path.len() > 4096
            || path.chars().any(char::is_control)
        {
            return Err("format".into());
        }
    }
    if package.extras.tunnels.len() > MAX_PROFILES * 32
        || package.extras.batch.len() > 300
        || package.extras.deploy.len() > 100
        || package.extras.monitor.len() > 100
    {
        return Err("large".into());
    }
    for t in &package.extras.tunnels {
        t.template.validate()?;
        if !profiles.contains_key(&t.profile) {
            return Err("format".into());
        }
    }
    for item in &package.extras.batch {
        item.validate()?;
    }
    for t in &package.extras.deploy {
        t.validate()?;
    }
    for t in &package.extras.monitor {
        if !t.valid() {
            return Err("format".into());
        }
    }
    if let Some(ai) = &package.extras.ai {
        ai.endpoint()?;
    }
    if package.extras.ai_profiles.len() > crate::assistant_profiles::MAX_PROFILES as usize
        || package.extras.ai_profiles.iter().any(|profile| !profile.valid())
    {
        return Err("format".into());
    }
    let mut ai_ids = HashSet::new();
    let mut ai_names = HashSet::new();
    if package.extras.ai_profiles.iter().any(|profile|
        !ai_ids.insert(&profile.id) || !ai_names.insert(profile.name.to_lowercase()))
    {
        return Err("format".into());
    }
    if package.extras.presets.len() > 1000
        || package.extras.presets.iter().any(|t| !t.valid())
        || package.extras.monitor_policy.is_some_and(|p| !p.valid())
        || package.extras.transfer_policy.is_some_and(|p| !p.valid())
    {
        return Err("format".into());
    }
    Ok(())
}
async fn decode(text: &str, password: Option<String>, openssh: bool) -> Result<(Package, bool)> {
    if text.len() > secure::MAX_ENVELOPE {
        return Err("large".into());
    }
    if openssh {
        return Ok((crate::openssh_config::parse(text)?, false));
    }
    let encrypted = password.is_some();
    let clear = if let Some(password) = password {
        secure::decrypt(text, password).await?
    } else {
        Zeroizing::new(text.as_bytes().to_vec())
    };
    if clear.len() > secure::MAX_PLAINTEXT {
        return Err("large".into());
    }
    let json = std::str::from_utf8(&clear)
        .map_err(|_| "format")?
        .trim_start_matches('\u{feff}');
    // Legacy packages remain accepted through their original schema.
    let data: Package = match serde_json::from_str::<Package>(json) {
        Ok(data) => data,
        Err(_) => Package {
            format: FORMAT.into(),
            backup: serde_json::from_str(json).map_err(format)?,
            extras: Default::default(),
            credentials: Vec::new(),
            identity_files: HashMap::new(),
            warnings: Vec::new(),
        },
    };
    validate(&data, encrypted)?;
    Ok((data, encrypted))
}
pub(crate) fn ssh_package(
    profiles: Vec<Profile>,
    files: HashMap<String, String>,
    tunnels: Vec<(String, crate::tunnel_catalog::Template)>,
    warnings: Vec<String>,
) -> Result<Package> {
    let p = Package {
        format: FORMAT.into(),
        backup: Backup {
            format: "TideTerm/config-2".into(),
            profiles,
            items: Vec::new(),
            snippets: Vec::new(),
            settings: None,
            terminal: None,
            workspace: None,
        },
        extras: Extras {
            tunnels: tunnels
                .into_iter()
                .map(|(profile, template)| Tunnel { profile, template })
                .collect(),
            ..Default::default()
        },
        credentials: Vec::new(),
        identity_files: files,
        warnings,
    };
    validate(&p, false)?;
    Ok(p)
}

struct Planned {
    preview: Preview,
    mapping: HashMap<String, String>,
    profiles: Vec<Profile>,
    identities: Vec<(String, String)>,
}
fn matching(a: &Profile, b: &Profile, jump: &str) -> bool {
    a.host.eq_ignore_ascii_case(&b.host)
        && a.port == b.port
        && a.user == b.user
        && a.auth == b.auth
        && a.same_proxy(b)
        && b.jump_id == jump
}
fn stable_id(seed: &str, label: &str) -> String {
    let digest = Sha256::digest(format!("{seed}\0{label}").as_bytes());
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes).to_string()
}
fn plan(
    package: &Package,
    current: &[Profile],
    options: &ImportOptions,
    seed: &str,
    encrypted: bool,
) -> Result<Planned> {
    let all: Vec<String> = package
        .backup
        .profiles
        .iter()
        .map(|p| p.id.clone())
        .collect();
    let specified = options.ids.as_deref().unwrap_or(&all);
    let selected = closure(&package.backup.profiles, specified)?;
    if options.decisions.len() > MAX_PROFILES
        || options.decisions.iter().any(|(id, action)| {
            !all.contains(id)
                || !matches!(action.as_str(), "keep" | "merge" | "clone" | "skip" | "add")
        })
    {
        return Err("invalid".into());
    }
    let mut preview = Preview {
        encrypted,
        has_credentials: !package.credentials.is_empty(),
        has_preferences: package.backup.settings.is_some()
            || package.backup.terminal.is_some()
            || package.backup.workspace.is_some(),
        warnings: package.warnings.clone(),
        ..Default::default()
    };
    let by_id: HashMap<_, _> = package.backup.profiles.iter().map(|p| (&p.id, p)).collect();
    let existing: HashMap<_, _> = current.iter().map(|p| (&p.id, p)).collect();
    let mut order = package.backup.profiles.iter().collect::<Vec<_>>();
    order.sort_by_key(|p| {
        let mut n = 0;
        let mut jump = &p.jump_id;
        while let Some(parent) = by_id.get(jump) {
            n += 1;
            jump = &parent.jump_id;
            if n > crate::ssh_route::MAX_HOPS {
                break;
            }
        }
        n
    });
    let mut mapping = HashMap::new();
    let mut profiles = Vec::new();
    let mut identities = Vec::new();
    let mut used = HashSet::new();
    for src in order {
        let has_ssh = package
            .credentials
            .iter()
            .any(|c| c.profile == src.id && c.ssh.is_some());
        let has_proxy = package
            .credentials
            .iter()
            .any(|c| c.profile == src.id && c.proxy.is_some());
        let selected_row = selected.contains(&src.id);
        let mut row = PreviewRow {
            id: src.id.clone(),
            name: src.name.clone(),
            host: src.host.clone(),
            user: src.user.clone(),
            port: src.port,
            group: src.group.clone(),
            jump_id: src.jump_id.clone(),
            dependency: selected_row && !specified.contains(&src.id),
            selected: selected_row,
            status: "excluded".into(),
            action: "skip".into(),
            target: String::new(),
            can_merge: false,
            ssh_credential: has_ssh,
            proxy_credential: has_proxy,
            identity_file: package.identity_files.get(&src.id).cloned(),
        };
        if !selected_row {
            preview.rows.push(row);
            continue;
        }
        let jump = if src.jump_id.is_empty() {
            String::new()
        } else if let Some(target) = mapping.get(&src.jump_id) {
            String::clone(target)
        } else {
            row.status = "dependency".into();
            preview.skipped += 1;
            preview.rows.push(row);
            continue;
        };
        let direct = existing.get(&src.id).copied();
        let matches = current
            .iter()
            .filter(|p| matching(src, p, &jump))
            .collect::<Vec<_>>();
        let candidate = direct
            .filter(|p| matching(src, p, &jump))
            .or_else(|| {
                if direct.is_none() && matches.len() == 1 {
                    matches.first().copied()
                } else {
                    None
                }
            })
            .filter(|p| !used.contains(&p.id));
        row.can_merge = candidate.is_some();
        let collision = direct.is_some() && candidate.is_none()
            || matches.len() > 1
            || (!matches.is_empty() && candidate.is_none());
        row.status = if collision {
            "collision"
        } else if candidate.is_some() {
            "existing"
        } else {
            "new"
        }
        .into();
        let action = options
            .decisions
            .get(&src.id)
            .map(String::as_str)
            .unwrap_or(if collision {
                "skip"
            } else if candidate.is_some() {
                "keep"
            } else {
                "add"
            });
        let action = match action {
            "keep" | "merge" if candidate.is_none() => "skip",
            "add" if collision || candidate.is_some() => "skip",
            other => other,
        };
        let dest = match action {
            "clone" => {
                let id = stable_id(seed, &src.id);
                if let Some(p) = existing.get(&id) {
                    if !matching(src, p, &jump) || used.contains(&id) {
                        return Err("collision".into());
                    }
                    row.status = "existing".into();
                    row.action = "keep".into();
                    preview.kept += 1;
                    id
                } else {
                    let mut p = src.clone();
                    p.id = id.clone();
                    p.jump_id = jump.clone();
                    profiles.push(p);
                    if let Some(path) = &row.identity_file {
                        identities.push((id.clone(), path.clone()));
                    }
                    row.action = "clone".into();
                    preview.added += 1;
                    id
                }
            }
            "add" => {
                let mut p = src.clone();
                p.jump_id = jump.clone();
                profiles.push(p);
                if let Some(path) = &row.identity_file {
                    identities.push((src.id.clone(), path.clone()));
                }
                row.action = "add".into();
                preview.added += 1;
                src.id.clone()
            }
            "keep" | "merge" => {
                let p = candidate.ok_or("collision")?;
                if action == "merge" {
                    let mut info = src.clone();
                    info.id = p.id.clone();
                    info.host = p.host.clone();
                    info.jump_id = jump.clone();
                    profiles.push(info);
                    preview.merged += 1;
                } else {
                    preview.kept += 1;
                }
                row.action = action.into();
                p.id.clone()
            }
            _ => {
                preview.skipped += 1;
                preview.rows.push(row);
                continue;
            }
        };
        if !used.insert(dest.clone()) {
            return Err("collision".into());
        }
        if options.credentials {
            preview.ssh_credentials += usize::from(has_ssh);
            preview.proxy_credentials += usize::from(has_proxy);
        }
        row.target = dest.clone();
        mapping.insert(src.id.clone(), dest);
        preview.rows.push(row);
    }
    Ok(Planned {
        preview,
        mapping,
        profiles,
        identities,
    })
}
async fn protected<T: Serialize>(domain: &str, value: &T) -> Result<Vec<u8>> {
    let raw = Zeroizing::new(serde_json::to_vec(value).map_err(format)?);
    protection::seal(domain, &raw).map_err(storage)
}
async fn apply_extras(tx: &mut Tx<'_>, extras: Extras) -> Result<usize> {
    let mut added = 0;
    for mut t in extras.tunnels {
        t.template.rev = 1;
        t.template.auto_restore = false;
        t.template.validate()?;
        let body = protected(
            &format!("tunnel-template:{}:{}", t.profile, t.template.id),
            &t.template,
        )
        .await?;
        added+=sqlx::query("INSERT OR IGNORE INTO tunnel_template(id,profile,rev,body) SELECT ?,?,1,? WHERE (SELECT count(*) FROM tunnel_template WHERE profile=?)<32").bind(&t.template.id).bind(&t.profile).bind(body).bind(&t.profile).execute(&mut **tx).await.map_err(storage)?.rows_affected() as usize;
    }
    for mut item in extras.batch {
        item.rev = 1;
        item.validate()?;
        let body = protected(&format!("batch-catalog:{}", item.id), &item).await?;
        added+=sqlx::query("INSERT OR IGNORE INTO batch_catalog(id,rev,body) SELECT ?,1,? WHERE (SELECT count(*) FROM batch_catalog)<300").bind(&item.id).bind(body).execute(&mut **tx).await.map_err(storage)?.rows_affected() as usize;
    }
    for mut item in extras.deploy {
        item.rev = 1;
        item.validate()?;
        let changed=sqlx::query("INSERT OR IGNORE INTO deploy_templates(id,rev,archived) SELECT ?,1,0 WHERE (SELECT count(*) FROM deploy_templates WHERE archived=0)<100 AND (SELECT count(*) FROM deploy_template_versions)<2000").bind(&item.id).execute(&mut **tx).await.map_err(storage)?.rows_affected();
        if changed == 1 {
            let body = protected(&format!("deployment-template:{}:1", item.id), &item).await?;
            sqlx::query(
                "INSERT INTO deploy_template_versions(id,rev,created,body) VALUES(?,1,?,?)",
            )
            .bind(&item.id)
            .bind(crate::deploy_catalog::now() as i64)
            .bind(body)
            .execute(&mut **tx)
            .await
            .map_err(storage)?;
            added += 1;
        }
    }
    for mut item in extras.monitor {
        item.rev = 1;
        if !item.valid() {
            return Err("format".into());
        }
        let body = protected(&format!("monitor-preset:{}", item.id), &item).await?;
        added+=sqlx::query("INSERT OR IGNORE INTO monitor_presets(id,rev,body) SELECT ?,1,? WHERE (SELECT count(*) FROM monitor_presets)<100").bind(&item.id).bind(body).execute(&mut **tx).await.map_err(storage)?.rows_affected() as usize;
    }
    for p in extras.presets {
        if !p.valid() {
            return Err("format".into());
        }
        added+=sqlx::query("INSERT OR IGNORE INTO session_template(id,name,folder,body) VALUES(?,?,NULLIF(?,''),?)").bind(&p.id).bind(&p.name).bind(&p.group).bind(serde_json::to_string(&p).map_err(format)?).execute(&mut **tx).await.map_err(storage)?.rows_affected() as usize;
    }
    if let Some(policy) = extras.monitor_policy {
        added += sqlx::query("INSERT OR IGNORE INTO monitor_archive_policy VALUES(1,?)")
            .bind(serde_json::to_string(&policy).map_err(format)?)
            .execute(&mut **tx)
            .await
            .map_err(storage)?
            .rows_affected() as usize;
    }
    if let Some(policy) = extras.transfer_policy {
        added += sqlx::query("INSERT OR IGNORE INTO transfer_preferences VALUES(1,?)")
            .bind(serde_json::to_string(&policy).map_err(format)?)
            .execute(&mut **tx)
            .await
            .map_err(storage)?
            .rows_affected() as usize;
    }
    if let Some(mut settings) = extras.ai {
        settings.enabled = false;
        settings.endpoint()?;
        let provider = assistant::Provider {
            settings,
            revision: 1,
            key_ref: String::new(),
        };
        added += sqlx::query("INSERT OR IGNORE INTO ai_provider VALUES(1,?)")
            .bind(serde_json::to_string(&provider).map_err(format)?)
            .execute(&mut **tx)
            .await
            .map_err(storage)?
            .rows_affected() as usize;
    }
    added += crate::assistant_profiles::import(tx, extras.ai_profiles).await?;
    Ok(added)
}
async fn fingerprint(tx: &mut Tx<'_>, file_hash: &str, options: &ImportOptions) -> Result<String> {
    let mut digest = Sha256::new();
    digest.update(file_hash.as_bytes());
    digest.update(
        serde_json::to_vec(&serde_json::to_value(options).map_err(format)?).map_err(format)?,
    );
    // Use the exact data and revision captured by the write transaction. BLOB
    // values are hashed in memory; no metadata, identifiers or secrets are logged.
    for table in [
        "profiles",
        "organizer",
        "plugin_extensions",
        "snippets",
        "settings",
        "terminal_preferences",
        "workspace_preferences",
        "batch_catalog",
        "deploy_templates",
        "deploy_template_versions",
        "monitor_presets",
        "tunnel_template",
        "ai_provider",
        "ai_service_profiles",
        "session_template",
        "monitor_archive_policy",
        "transfer_preferences",
    ] {
        let query=match table{
            "profiles"|"organizer"|"batch_catalog"|"monitor_presets"|"tunnel_template"=>format!("SELECT quote(id)||':'||rev||':'||hex(body) FROM {table} ORDER BY id"),
            "session_template"=>"SELECT quote(id)||':'||hex(body) FROM session_template ORDER BY id".into(),
            "ai_service_profiles" => "SELECT quote(id)||':'||quote(name)||':'||hex(body) FROM ai_service_profiles ORDER BY id".into(),
            "plugin_extensions"=>"SELECT quote(id)||':'||rev||':'||hex(body) FROM plugin_extensions ORDER BY id".into(),
            "deploy_templates"=>"SELECT quote(id)||':'||rev||':'||archived FROM deploy_templates ORDER BY id".into(),

            "deploy_template_versions"=>"SELECT quote(id)||':'||rev||':'||hex(body) FROM deploy_template_versions ORDER BY id,rev".into(),
            "snippets"=>"SELECT quote(id)||':'||quote(name)||':'||quote(body)||':'||quote(category)||':'||star||':'||rank FROM snippets ORDER BY id".into(),
            "settings"=>"SELECT font||':'||sidebar FROM settings ORDER BY id".into(),
            _=>format!("SELECT hex(body) FROM {table} ORDER BY id")
        };
        let rows: Vec<String> = sqlx::query_scalar(&query)
            .fetch_all(&mut **tx)
            .await
            .map_err(storage)?;
        digest.update(table.as_bytes());
        for row in rows {
            digest.update((row.len() as u64).to_le_bytes());
            digest.update(row.as_bytes());
        }
    }
    Ok(format!("{:x}", digest.finalize()))
}
async fn transfer_secret(
    store: &Storage,
    expected: &Profile,
    proxy: bool,
    secret: &str,
    security: &crate::lock::Security,
) -> Result<bool> {
    let mut tx = store
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(storage)?;
    let body: Option<String> = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
        .bind(&expected.id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(storage)?;
    let mut current: Profile = serde_json::from_str(&body.ok_or("stale")?).map_err(format)?;
    if !current.same_login(expected) || security.locked() {
        return Err("stale".into());
    }
    if proxy {
        let cfg = current
            .proxy
            .as_mut()
            .filter(|p| !p.user.is_empty())
            .ok_or("stale")?;
        cfg.remember = true;
    } else {
        if current.auth != "password" || !current.key_path.is_empty() {
            return Err("stale".into());
        }
        current.remember = true;
    }
    let written = store
        .migration_secret(&current, proxy, SecretOp::SaveIfAbsent(secret.to_owned()))
        .await?
        .is_none();
    if !written {
        tx.rollback().await.map_err(storage)?;
        return Ok(false);
    }
    let result = async {
        if security.locked() {
            return Err("locked".into());
        }
        sqlx::query("UPDATE profiles SET body=?,rev=rev+1 WHERE id=?")
            .bind(serde_json::to_string(&current).map_err(format)?)
            .bind(&current.id)
            .execute(&mut *tx)
            .await
            .map_err(storage)?;
        tx.commit().await.map_err(storage)
    }
    .await;
    if let Err(error) = result {
        let _ = store
            .migration_secret(&current, proxy, SecretOp::DeleteIfEqual(secret.to_owned()))
            .await;
        return Err(error);
    }
    Ok(true)
}
#[tauri::command]
pub async fn migration_import(
    app: tauri::AppHandle,
    db: State<'_, Storage>,
    security: State<'_, crate::lock::Security>,
    safety: State<'_, backup::Safety>,
    text: String,
    password: Option<String>,
    openssh: bool,
    options: ImportOptions,
    stamp: Option<String>,
    master: Option<String>,
) -> Result<Preview> {
    let file_hash = format!("{:x}", Sha256::digest(text.as_bytes()));
    let (mut package, encrypted) = decode(&text, password, openssh).await?;
    let apply = stamp.is_some();
    if options.credentials && !encrypted && !package.credentials.is_empty() {
        return Err("format".into());
    }
    if apply && options.credentials && !package.credentials.is_empty() {
        crate::lock::authorize_migration(&app, &db, &security, master).await?;
    }
    let mut tx = db.db.begin_with("BEGIN IMMEDIATE").await.map_err(storage)?;
    let actual_stamp = fingerprint(&mut tx, &file_hash, &options).await?;
    if apply && stamp.as_deref() != Some(actual_stamp.as_str()) {
        return Err("stale".into());
    }
    if security.locked() {
        return Err("locked".into());
    }
    let raw: Vec<String> = sqlx::query_scalar("SELECT body FROM profiles ORDER BY id")
        .fetch_all(&mut *tx)
        .await
        .map_err(storage)?;
    let current: Vec<Profile> = raw
        .iter()
        .map(|s| serde_json::from_str(s).map_err(format))
        .collect::<Result<_>>()?;
    let Planned {
        mut preview,
        mapping,
        profiles,
        identities,
    } = plan(&package, &current, &options, &file_hash, encrypted)?;
    preview.stamp = actual_stamp;
    if apply {
        let snapshot = backup::snapshot_from(&mut tx, false, true).await?;
        preview.snapshot = backup::write_snapshot(&safety.base.join("snapshots"), snapshot).await?;
    }
    package.backup.profiles = profiles;
    if !options.preferences {
        package.backup.settings = None;
        package.backup.terminal = None;
        package.backup.workspace = None;
    }
    remap_items(&mut package.backup, &mapping);
    remap_extras(&mut package.extras, &mapping, options.code);
    if !options.tools {
        package.extras = Extras::default();
    }
    if !options.preferences {
        package.extras.transfer_policy = None;
    }
    if !options.code {
        package.backup.snippets.clear();
    }
    backup::merge(&mut tx, package.backup, options.code, true).await?;
    for (id, path) in identities {
        let raw: String = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
            .bind(&id)
            .fetch_one(&mut *tx)
            .await
            .map_err(storage)?;
        let mut p: Profile = serde_json::from_str(&raw).map_err(format)?;
        p.key_path = path;
        sqlx::query("UPDATE profiles SET body=?,rev=rev+1 WHERE id=?")
            .bind(serde_json::to_string(&p).map_err(format)?)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(storage)?;
    }
    // Initialize history defaults for sessions that were actually inserted.
    for row in preview
        .rows
        .iter()
        .filter(|r| r.action == "add" || r.action == "clone")
    {
        let body: String = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
            .bind(&row.target)
            .fetch_one(&mut *tx)
            .await
            .map_err(storage)?;
        let p: Profile = serde_json::from_str(&body).map_err(format)?;
        crate::journal::initialize_saved_history(&mut tx, &p)
            .await
            .map_err(storage)?;
    }
    preview.tools = apply_extras(&mut tx, package.extras).await?;
    if !apply {
        tx.rollback().await.map_err(storage)?;
        return Ok(preview);
    }
    if security.locked() {
        return Err("locked".into());
    }
    let raw: Vec<String> = sqlx::query_scalar("SELECT body FROM profiles ORDER BY id")
        .fetch_all(&mut *tx)
        .await
        .map_err(storage)?;
    let committed: HashMap<String, Profile> = raw
        .iter()
        .map(|s| {
            serde_json::from_str::<Profile>(s)
                .map(|p| (p.id.clone(), p))
                .map_err(format)
        })
        .collect::<Result<_>>()?;
    tx.commit().await.map_err(storage)?;
    let _ = backup::prune(&safety.base.join("snapshots"), 5).await;
    if options.credentials {
        for c in &package.credentials {
            let Some(p) = mapping.get(&c.profile).and_then(|id| committed.get(id)) else {
                continue;
            };
            for (proxy, secret) in [(false, c.ssh.as_deref()), (true, c.proxy.as_deref())] {
                let Some(secret) = secret else { continue };
                match transfer_secret(&db, p, proxy, secret, &security).await {
                    Ok(true) => preview.restored_credentials += 1,
                    Ok(false) => preview.preserved_credentials += 1,
                    Err(_) => preview.failed_credentials += 1,
                }
            }
        }
    }
    Ok(preview)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    directory: String,
    files: Vec<String>,
}
pub async fn init(db: &sqlx::SqlitePool) -> sqlx::Result<()> {
    sqlx::query("CREATE TABLE IF NOT EXISTS migration_sync(id INTEGER PRIMARY KEY CHECK(id=1),directory TEXT NOT NULL)").execute(db).await?;
    Ok(())
}
async fn sync_dir(db: &Storage) -> Result<Option<PathBuf>> {
    let path: Option<String> =
        sqlx::query_scalar("SELECT directory FROM migration_sync WHERE id=1")
            .fetch_optional(&db.db)
            .await
            .map_err(storage)?;
    Ok(path.map(PathBuf::from))
}
fn sync_name(name: &str) -> bool {
    name.starts_with("TideTerm-sync-")
        && name.ends_with(".tideconfig")
        && name.len() < 128
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
}
#[tauri::command]
pub async fn migration_sync(
    db: State<'_, Storage>,
    choose: bool,
    clear: bool,
) -> Result<SyncStatus> {
    if clear {
        sqlx::query("DELETE FROM migration_sync")
            .execute(&db.db)
            .await
            .map_err(storage)?;
    } else if choose {
        #[cfg(debug_assertions)]
        let fixture =
            std::env::var_os("TIDETERM_TEST_DIR").map(|s| PathBuf::from(s).join("migration-sync"));
        #[cfg(not(debug_assertions))]
        let fixture: Option<PathBuf> = None;
        let path = if let Some(path) = fixture {
            tokio::fs::create_dir_all(&path)
                .await
                .map_err(|_| "write")?;
            Some(path)
        } else {
            rfd::AsyncFileDialog::new()
                .set_title(crate::locale::text(
                    "选择加密配置同步目录",
                    "Choose encrypted configuration sync folder",
                ))
                .pick_folder()
                .await
                .map(|v| v.path().to_owned())
        };
        if let Some(path) = path {
            let path = tokio::fs::canonicalize(&path)
                .await
                .map_err(|_| "invalid")?;
            sqlx::query("INSERT INTO migration_sync VALUES(1,?) ON CONFLICT(id) DO UPDATE SET directory=excluded.directory").bind(path.to_string_lossy().as_ref()).execute(&db.db).await.map_err(storage)?;
        }
    }
    let Some(directory) = sync_dir(&db).await? else {
        return Ok(SyncStatus {
            directory: String::new(),
            files: Vec::new(),
        });
    };
    let mut entries = tokio::fs::read_dir(&directory).await.map_err(|_| "read")?;
    let mut files = Vec::new();
    while let Some(entry) = entries.next_entry().await.map_err(|_| "read")? {
        let name = entry.file_name().to_string_lossy().into_owned();
        if sync_name(&name) && entry.file_type().await.is_ok_and(|t| t.is_file()) {
            files.push(name);
        }
    }
    files.sort_unstable_by(|a, b| b.cmp(a));
    files.truncate(200);
    Ok(SyncStatus {
        directory: directory.to_string_lossy().into_owned(),
        files,
    })
}
#[tauri::command]
pub async fn migration_sync_read(db: State<'_, Storage>, name: String) -> Result<String> {
    if !sync_name(&name) {
        return Err("invalid".into());
    }
    let dir = sync_dir(&db).await?.ok_or("invalid")?;
    let path = dir.join(name);
    let metadata = tokio::fs::symlink_metadata(&path)
        .await
        .map_err(|_| "read")?;
    if !metadata.is_file() || metadata.len() > secure::MAX_ENVELOPE as u64 {
        return Err("large".into());
    }
    use tokio::io::AsyncReadExt;
    let mut bytes = Vec::new();
    tokio::fs::File::open(&path)
        .await
        .map_err(|_| "read")?
        .take(secure::MAX_ENVELOPE as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| "read")?;
    if bytes.len() > secure::MAX_ENVELOPE {
        return Err("large".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "format")?;
    let value: serde_json::Value = serde_json::from_str(&text).map_err(format)?;
    if value.get("format").and_then(|x| x.as_str()) != Some(secure::BACKUP_FORMAT) {
        return Err("format".into());
    }
    Ok(text)
}
async fn destination(
    store: &Storage,
    sync: bool,
    encrypted: bool,
    openssh: bool,
) -> Result<Option<PathBuf>> {
    if sync {
        if !encrypted || openssh {
            return Err("invalid".into());
        }
        let dir = sync_dir(store).await?.ok_or("invalid")?;
        return Ok(Some(dir.join(format!(
            "TideTerm-sync-{:013}-{}.tideconfig",
            crate::deploy_catalog::now(),
            Uuid::new_v4()
        ))));
    }
    let ext = if openssh {
        "sshconfig"
    } else if encrypted {
        "tideconfig"
    } else {
        "json"
    };
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("TIDETERM_TEST_DIR") {
        return Ok(Some(
            PathBuf::from(dir).join(format!("fixture-migration.{ext}")),
        ));
    }
    Ok(rfd::AsyncFileDialog::new()
        .set_title(crate::locale::text(
            "保存选择的配置",
            "Save selected configuration",
        ))
        .set_file_name(format!(
            "TideTerm-{}.{ext}",
            &Uuid::new_v4().to_string()[..8]
        ))
        .add_filter(ext, &[ext])
        .save_file()
        .await
        .map(|v| v.path().to_owned()))
}
#[tauri::command]
pub async fn migration_export(
    app: tauri::AppHandle,
    db: State<'_, Storage>,
    security: State<'_, crate::lock::Security>,
    options: ExportOptions,
    password: Option<String>,
    master: Option<String>,
    openssh: bool,
) -> Result<Option<ExportReport>> {
    if options.credentials && (password.is_none() || openssh)
        || openssh && password.is_some()
        || password
            .as_ref()
            .is_some_and(|p| !secure::password_valid(p))
    {
        return Err("password".into());
    }
    let Some(path) = destination(&db, options.sync, password.is_some(), openssh).await? else {
        return Ok(None);
    };
    let ext = if openssh {
        "sshconfig"
    } else if password.is_some() {
        "tideconfig"
    } else {
        "json"
    };
    if !path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case(ext))
    {
        return Err("extension".into());
    }
    if options.credentials {
        crate::lock::authorize_migration(&app, &db, &security, master).await?;
    }
    if security.locked() {
        return Err("locked".into());
    }
    let package = gather(&db, &options).await?;
    validate(&package, password.is_some())?;
    let mut report = ExportReport {
        profiles: package.backup.profiles.len(),
        ssh_credentials: package
            .credentials
            .iter()
            .filter(|c| c.ssh.is_some())
            .count(),
        proxy_credentials: package
            .credentials
            .iter()
            .filter(|c| c.proxy.is_some())
            .count(),
        tools: tool_count(&package.extras),
        warnings: Vec::new(),
    };
    let bytes = if openssh {
        let actual = crate::storage::list(&db).await?;
        let (content, warnings, count) = crate::openssh_config::export(
            &package.backup.profiles,
            &actual,
            package
                .extras
                .tunnels
                .iter()
                .map(|t| (&t.profile, &t.template)),
        )?;
        report.warnings = warnings;
        report.profiles = count;
        content.into_bytes()
    } else {
        let plain = serde_json::to_vec(&package).map_err(format)?;
        if plain.len() > secure::MAX_PLAINTEXT {
            drop(Zeroizing::new(plain));
            return Err("large".into());
        }
        if let Some(password) = password {
            secure::encrypt(plain, password).await?
        } else {
            plain
        }
    };
    if security.locked() {
        return Err("locked".into());
    }
    tokio::task::spawn_blocking(move || crate::commands::publish_terminal_output(&path, &bytes))
        .await
        .map_err(|_| "write")??;
    Ok(Some(report))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn profile(id: &str, host: &str, jump: &str) -> Profile {
        serde_json::from_value(serde_json::json!({"id":id,"host":host,"name":host,"port":22,"user":"test","auth":"password","jumpId":jump})).unwrap()
    }
    #[test]
    fn dependency_closure_and_conflict_clone() {
        let a = Uuid::new_v4().to_string();
        let b = Uuid::new_v4().to_string();
        let data = ssh_package(
            vec![
                profile(&a, "jump.invalid", ""),
                profile(&b, "node.invalid", &a),
            ],
            HashMap::new(),
            vec![],
            vec![],
        )
        .unwrap();
        let local = vec![profile(&a, "other.invalid", "")];
        let mut opts = ImportOptions {
            ids: Some(vec![b.clone()]),
            ..Default::default()
        };
        let first = plan(&data, &local, &opts, "fixture", false).unwrap();
        assert_eq!(first.preview.skipped, 2);
        opts.decisions.insert(a.clone(), "clone".into());
        let p = plan(&data, &local, &opts, "fixture", false).unwrap();
        assert_eq!(p.preview.added, 2);
        assert_ne!(p.mapping[&a], a);
        assert_eq!(
            p.profiles.iter().find(|p| p.id == b).unwrap().jump_id,
            p.mapping[&a]
        );
    }
    #[tokio::test]
    async fn encrypted_package_rejects_plain_credentials() {
        let id = Uuid::new_v4().to_string();
        let mut p = ssh_package(
            vec![profile(&id, "example.invalid", "")],
            HashMap::new(),
            vec![],
            vec![],
        )
        .unwrap();
        p.credentials.push(Credential {
            profile: id,
            ssh: Some("synthetic fixture only".into()),
            proxy: None,
        });
        let plain = serde_json::to_vec(&p).unwrap();
        assert!(decode(std::str::from_utf8(&plain).unwrap(), None, false)
            .await
            .is_err());
        let bytes = secure::encrypt(plain, "fixture envelope password".into())
            .await
            .unwrap();
        let text = std::str::from_utf8(&bytes).unwrap();
        assert!(!text.contains("synthetic fixture"));
        assert!(decode(text, Some("wrong password".into()), false)
            .await
            .is_err());
        assert_eq!(
            decode(text, Some("fixture envelope password".into()), false)
                .await
                .unwrap()
                .0
                .credentials
                .len(),
            1
        );
    }
}
