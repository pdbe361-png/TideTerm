use crate::{
    session::Result,
    sftp::Files,
    ssh::VerifiedHost,
    storage::{Profile, Storage},
};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub const MAX_HOPS: usize = 8;

// Profiles refer to the preceding hop. Resolve from the outside in.
pub fn resolve(target: &Profile, profiles: &[Profile]) -> Result<Vec<Profile>> {
    let mut visited = HashSet::from([target.id.as_str()]);
    let mut hops = Vec::new();
    let mut next = target.jump_id.as_str();
    while !next.is_empty() {
        if !visited.insert(next) {
            return Err("jumpCycle".into());
        }
        if hops.len() == MAX_HOPS {
            return Err("jumpLimit".into());
        }
        let p = profiles.iter().find(|p| p.id == next).ok_or("jump")?;
        p.validate().map_err(|_| "jump")?;
        next = &p.jump_id;
        hops.push(p.clone());
    }
    hops.reverse();
    Ok(hops)
}

pub struct VerifiedRoute {
    pub target: VerifiedHost,
    pub hops: Vec<VerifiedHost>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Identity {
    pub profile: Profile,
    pub pin: String,
    pub hops: Vec<(Profile, String)>,
}

impl Identity {
    pub fn routed(&self) -> bool {
        self.profile.proxy.is_some() || !self.hops.is_empty()
    }

    pub fn stamp(&self) -> String {
        fn login(p: &Profile, pin: &str) -> serde_json::Value {
            let mut value = serde_json::json!([
                p.id,
                p.host.to_lowercase(),
                p.port,
                p.user,
                p.auth,
                p.key_path,
                p.jump_id,
                p.is_blocked(),
                p.meta.as_ref().map_or("", |m| m.env.as_str()),
                pin
            ]);
            if let Some(proxy) = &p.proxy {
                value
                    .as_array_mut()
                    .expect("login array")
                    .push(proxy.identity());
            }
            value
        }
        let target = login(&self.profile, &self.pin);
        let hops: Vec<_> = self.hops.iter().map(|(p, pin)| login(p, pin)).collect();
        let legacy =
            self.profile.proxy.is_none() && self.hops.iter().all(|(p, _)| p.proxy.is_none());
        let data = if hops.len() <= 1 && legacy {
            // Retain existing deployment and batch identity stamps.
            serde_json::json!([target, hops.first()])
        } else {
            serde_json::json!(["route-v2", target, hops])
        };
        format!("{:x}", Sha256::digest(data.to_string().as_bytes()))
    }
}

async fn checked_host(
    db: &mut sqlx::SqliteConnection,
    host: &VerifiedHost,
    require_saved: bool,
) -> Result<(Profile, String)> {
    let actual = &host.profile;
    let pin = host.fingerprint()?;
    let saved_pin: Option<String> =
        sqlx::query_scalar("SELECT fingerprint FROM known_hosts WHERE host=? AND port=?")
            .bind(&actual.host)
            .bind(actual.port)
            .fetch_optional(&mut *db)
            .await
            .map_err(|_| "storage")?;
    if saved_pin.as_deref() != Some(pin.as_str()) {
        return Err("stale".into());
    }
    let body: Option<String> = sqlx::query_scalar("SELECT body FROM profiles WHERE id=?")
        .bind(&actual.id)
        .fetch_optional(&mut *db)
        .await
        .map_err(|_| "storage")?;
    let saved: Profile = match body {
        Some(body) => serde_json::from_str(&body).map_err(|_| "storage")?,
        None if !require_saved => actual.clone(),
        None => return Err("stale".into()),
    };
    if saved.validate().is_err() || !actual.same_login(&saved) {
        return Err("stale".into());
    }
    Ok((saved, pin))
}

// All pins and saved host configurations are checked against one snapshot.
pub async fn checked_route(
    store: &Storage,
    files: &Files,
    require_saved: bool,
) -> Result<Identity> {
    if files.stop.is_cancelled() {
        return Err("closed".into());
    }
    let route = files.verified_route.get().ok_or("closed")?;
    let mut tx = store.db.begin().await.map_err(|_| "storage")?;
    let (profile, pin) = checked_host(&mut tx, &route.target, require_saved).await?;
    let mut hops = Vec::with_capacity(route.hops.len());
    for hop in &route.hops {
        hops.push(checked_host(&mut tx, hop, true).await?);
    }
    tx.commit().await.map_err(|_| "storage")?;
    if files.stop.is_cancelled() {
        return Err("closed".into());
    }
    Ok(Identity { profile, pin, hops })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(id: &str, jump: &str) -> Profile {
        serde_json::from_value(serde_json::json!({
            "id": id, "name": id, "host": "Fixture.invalid", "port": 22,
            "user": "test", "auth": "password", "jumpId": jump
        }))
        .unwrap()
    }

    #[test]
    fn legacy_stamp_and_new_route_identity() {
        let outside = fixture("outer", "");
        let target = fixture("target", "");
        let mut identity = Identity {
            profile: target.clone(),
            pin: "target-pin".into(),
            hops: Vec::new(),
        };
        let legacy = |p: &Profile, pin: &str| {
            serde_json::json!([
                p.id,
                p.host.to_lowercase(),
                p.port,
                p.user,
                p.auth,
                p.key_path,
                p.jump_id,
                p.blocked,
                "",
                pin
            ])
        };
        let hash = |value: serde_json::Value| {
            format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
        };
        assert_eq!(
            identity.stamp(),
            hash(serde_json::json!([legacy(&target, "target-pin"), null]))
        );
        identity.profile.jump_id = outside.id.clone();
        identity.hops.push((outside.clone(), "outer-pin".into()));
        assert_eq!(
            identity.stamp(),
            hash(serde_json::json!([
                legacy(&identity.profile, "target-pin"),
                legacy(&outside, "outer-pin")
            ]))
        );
        let single = identity.stamp();
        let middle = fixture("middle", "outer");
        identity.profile.jump_id = middle.id.clone();
        identity.hops.push((middle, "middle-pin".into()));
        assert_ne!(identity.stamp(), single);
        let multi = identity.stamp();
        identity.hops[0].1 = "new-outer-pin".into();
        assert_ne!(identity.stamp(), multi);
        let changed = identity.stamp();
        identity.hops[0].0.proxy = Some(crate::proxy::Config {
            kind: crate::proxy::Kind::Socks5,
            host: "proxy.invalid".into(),
            port: 1080,
            user: "fixture".into(),
            remember: false,
            blocked: false,
        });
        identity.hops[0].0.blocked = true;
        assert!(!identity.hops[0].0.is_blocked());
        assert_ne!(identity.stamp(), changed);
        let with_proxy = identity.stamp();
        identity.hops[0].0.proxy.as_mut().unwrap().remember = true;
        assert_eq!(identity.stamp(), with_proxy);
        identity.hops[0].0.proxy.as_mut().unwrap().port = 1081;
        assert_ne!(identity.stamp(), with_proxy);
    }
}
