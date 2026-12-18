//! Password-based protection for portable backups and locally stored verifiers.
//! The format has fixed Argon2id parameters and authenticated encryption.
use crate::session::Result;
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

pub const BACKUP_FORMAT: &str = "TideTerm/secure-1";
pub const MAX_PLAINTEXT: usize = 8 * 1024 * 1024;
pub const MAX_ENVELOPE: usize = 12 * 1024 * 1024;
const KEY_BYTES: usize = 32;
pub const SALT_BYTES: usize = 16;
const NONCE_BYTES: usize = 12;
static KDF_SLOTS: Semaphore = Semaphore::const_new(2);

pub fn password_valid(password: &str) -> bool {
    password.chars().count() >= 8 && password.len() <= 1024
}

pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut value = [0; N];
    SystemRandom::new().fill(&mut value).map_err(|_| "crypto")?;
    Ok(value)
}

pub fn encode(value: &[u8]) -> String {
    STANDARD.encode(value)
}

pub fn decode_fixed<const N: usize>(value: &str) -> Result<[u8; N]> {
    if value.len() != N.div_ceil(3) * 4 {
        return Err("format".into());
    }
    STANDARD
        .decode(value)
        .map_err(|_| "format")?
        .try_into()
        .map_err(|_| "format".into())
}

pub async fn derive(
    password: String,
    salt: [u8; SALT_BYTES],
) -> Result<Zeroizing<[u8; KEY_BYTES]>> {
    let password = Zeroizing::new(password);
    if !password_valid(&password) {
        return Err("password".into());
    }
    let permit = KDF_SLOTS.acquire().await.map_err(|_| "crypto")?;
    // Keep the bounded permit inside the blocking task even if the UI cancels.
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let params = Params::new(65536, 3, 1, Some(KEY_BYTES)).map_err(|_| "crypto")?;
        let mut key = Zeroizing::new([0; KEY_BYTES]);
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password_into(password.as_bytes(), &salt, key.as_mut())
            .map_err(|_| "crypto")?;
        Ok(key)
    })
    .await
    .map_err(|_| "crypto")?
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    format: String,
    salt: String,
    nonce: String,
    data: String,
}

fn cipher(key: &[u8; KEY_BYTES]) -> Result<aead::LessSafeKey> {
    Ok(aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, key).map_err(|_| "crypto")?,
    ))
}

pub async fn encrypt(plain: Vec<u8>, password: String) -> Result<Vec<u8>> {
    let mut data = Zeroizing::new(plain);
    if data.len() > MAX_PLAINTEXT {
        return Err("large".into());
    }
    let salt = random::<SALT_BYTES>()?;
    let nonce = random::<NONCE_BYTES>()?;
    let key = derive(password, salt).await?;
    cipher(&key)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(BACKUP_FORMAT.as_bytes()),
            &mut *data,
        )
        .map_err(|_| "crypto")?;
    serde_json::to_vec(&Envelope {
        format: BACKUP_FORMAT.into(),
        salt: encode(&salt),
        nonce: encode(&nonce),
        data: encode(&data),
    })
    .map_err(|_| "format".into())
}

pub async fn decrypt(text: &str, password: String) -> Result<Zeroizing<Vec<u8>>> {
    if text.len() > MAX_ENVELOPE {
        return Err("large".into());
    }
    let input: Envelope = serde_json::from_str(text).map_err(|_| "format")?;
    if input.format != BACKUP_FORMAT {
        return Err("format".into());
    }
    let salt = decode_fixed::<SALT_BYTES>(&input.salt)?;
    let nonce = decode_fixed::<NONCE_BYTES>(&input.nonce)?;
    let mut data = Zeroizing::new(STANDARD.decode(input.data).map_err(|_| "format")?);
    if data.len() < aead::AES_256_GCM.tag_len()
        || data.len() > MAX_PLAINTEXT + aead::AES_256_GCM.tag_len()
    {
        return Err("format".into());
    }
    let key = derive(password, salt).await?;
    let actual = cipher(&key)?
        .open_in_place(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(BACKUP_FORMAT.as_bytes()),
            &mut data,
        )
        .map_err(|_| "password")?
        .len();
    data.truncate(actual);
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn t165_password_backup_authenticates_content() {
        let password = "temporary password".to_string();
        let body = "合成配置文件".as_bytes().to_vec();
        let encrypted = encrypt(body.clone(), password.clone()).await.unwrap();
        let text = std::str::from_utf8(&encrypted).unwrap();
        assert!(!text.contains("合成配置文件"));
        assert_eq!(&**decrypt(text, password.clone()).await.unwrap(), &body);
        assert!(decrypt(text, "incorrect password".into()).await.is_err());
        let mut envelope: Envelope = serde_json::from_str(text).unwrap();
        let mut bytes = STANDARD.decode(&envelope.data).unwrap();
        bytes[0] ^= 1;
        envelope.data = encode(&bytes);
        assert!(
            decrypt(&serde_json::to_string(&envelope).unwrap(), password)
                .await
                .is_err()
        );
    }
}
