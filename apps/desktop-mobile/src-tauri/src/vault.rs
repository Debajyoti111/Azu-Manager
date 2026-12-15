//! Encrypted backups (DESIGN.md §9.2, §9.3.1). Each password-locked profile has one random
//! 256-bit backup key. The registry keeps it wrapped twice: under a key derived from the
//! password and under one derived from the recovery key, so either can open a backup made on
//! any device. The open session holds the unwrapped key in memory only.
//!
//! File: `AZUBK1\n`, a u32 big-endian header length, the header JSON (key id and both
//! wraps), then XChaCha20-Poly1305 over the plain `.azubackup` with the header as AAD.

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const MAGIC: &[u8; 7] = b"AZUBK1\n";
const MAX_HEADER: usize = 4096;

#[derive(Debug, PartialEq)]
pub enum VaultError {
    /// The secret does not open this wrap or file.
    Wrong,
    /// Not an encrypted backup, or a damaged one.
    Damaged,
    Internal(String),
}

pub type Key = Zeroizing<[u8; 32]>;

/// One wrapped copy of the backup key.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Slot {
    salt: String,
    nonce: String,
    wrapped: String,
}

/// What the registry keeps per profile, and what each backup file carries in its header.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeySlots {
    pub key_id: String,
    pub password: Slot,
    #[serde(default)]
    pub recovery: Option<Slot>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    v: u32,
    slots: KeySlots,
    nonce: String,
}

fn random<const N: usize>() -> Result<[u8; N], VaultError> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| VaultError::Internal(e.to_string()))?;
    Ok(b)
}

/// Argon2id with the same cost as the password hash (19 MiB, 2 passes).
fn kek(secret: &str, salt: &[u8]) -> Result<Key, VaultError> {
    let params =
        Params::new(19 * 1024, 2, 1, Some(32)).map_err(|e| VaultError::Internal(e.to_string()))?;
    let mut out = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(secret.as_bytes(), salt, out.as_mut())
        .map_err(|e| VaultError::Internal(e.to_string()))?;
    Ok(out)
}

fn seal(key: &[u8; 32], nonce: &[u8; 24], msg: &[u8], aad: &[u8]) -> Result<Vec<u8>, VaultError> {
    XChaCha20Poly1305::new_from_slice(key)
        .map_err(|e| VaultError::Internal(e.to_string()))?
        .encrypt(&XNonce::from(*nonce), Payload { msg, aad })
        .map_err(|_| VaultError::Internal("encrypt failed".into()))
}

fn open(key: &[u8; 32], nonce: &[u8], msg: &[u8], aad: &[u8]) -> Result<Vec<u8>, VaultError> {
    let nonce: [u8; 24] = nonce.try_into().map_err(|_| VaultError::Damaged)?;
    XChaCha20Poly1305::new_from_slice(key)
        .map_err(|e| VaultError::Internal(e.to_string()))?
        .decrypt(&XNonce::from(nonce), Payload { msg, aad })
        .map_err(|_| VaultError::Wrong)
}

fn hex_bytes(s: &str, max: usize) -> Result<Vec<u8>, VaultError> {
    if s.len() > max * 2 {
        return Err(VaultError::Damaged);
    }
    hex::decode(s).map_err(|_| VaultError::Damaged)
}

pub fn wrap(key: &[u8; 32], key_id: &str, secret: &str) -> Result<Slot, VaultError> {
    let salt = random::<16>()?;
    let nonce = random::<24>()?;
    let wrapped = seal(&*kek(secret, &salt)?, &nonce, key, key_id.as_bytes())?;
    Ok(Slot {
        salt: hex::encode(salt),
        nonce: hex::encode(nonce),
        wrapped: hex::encode(wrapped),
    })
}

pub fn unwrap(slot: &Slot, key_id: &str, secret: &str) -> Result<Key, VaultError> {
    let salt = hex_bytes(&slot.salt, 64)?;
    let plain = Zeroizing::new(open(
        &*kek(secret, &salt)?,
        &hex_bytes(&slot.nonce, 24)?,
        &hex_bytes(&slot.wrapped, 64)?,
        key_id.as_bytes(),
    )?);
    let arr: [u8; 32] = plain
        .as_slice()
        .try_into()
        .map_err(|_| VaultError::Damaged)?;
    Ok(Zeroizing::new(arr))
}

/// A fresh backup key and its password wrap.
pub fn new_slots(password: &str) -> Result<(Key, KeySlots), VaultError> {
    let key = Zeroizing::new(random::<32>()?);
    let key_id = hex::encode(random::<16>()?);
    let password = wrap(&key, &key_id, password)?;
    Ok((
        key,
        KeySlots {
            key_id,
            password,
            recovery: None,
        },
    ))
}

pub fn is_encrypted(bytes: &[u8]) -> bool {
    bytes.starts_with(MAGIC)
}

pub fn encrypt(plain: &[u8], key: &[u8; 32], slots: &KeySlots) -> Result<Vec<u8>, VaultError> {
    let nonce = random::<24>()?;
    let header = serde_json::to_vec(&Header {
        v: 1,
        slots: slots.clone(),
        nonce: hex::encode(nonce),
    })
    .map_err(|e| VaultError::Internal(e.to_string()))?;
    let body = seal(key, &nonce, plain, &header)?;
    let mut out = Vec::with_capacity(MAGIC.len() + 4 + header.len() + body.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(header.len() as u32).to_be_bytes());
    out.extend_from_slice(&header);
    out.extend_from_slice(&body);
    Ok(out)
}

/// The header of an encrypted backup. Untrusted: it came from a file the user picked.
pub struct Locked<'a> {
    header_bytes: &'a [u8],
    header: Header,
    body: &'a [u8],
}

pub fn read(bytes: &[u8]) -> Result<Locked<'_>, VaultError> {
    let rest = bytes
        .strip_prefix(MAGIC.as_slice())
        .ok_or(VaultError::Damaged)?;
    let len = u32::from_be_bytes(
        rest.get(..4)
            .ok_or(VaultError::Damaged)?
            .try_into()
            .map_err(|_| VaultError::Damaged)?,
    ) as usize;
    if len > MAX_HEADER {
        return Err(VaultError::Damaged);
    }
    let header_bytes = rest.get(4..4 + len).ok_or(VaultError::Damaged)?;
    let header: Header = serde_json::from_slice(header_bytes).map_err(|_| VaultError::Damaged)?;
    if header.v != 1 || header.slots.key_id.len() > 64 {
        return Err(VaultError::Damaged);
    }
    Ok(Locked {
        header_bytes,
        header,
        body: &rest[4 + len..],
    })
}

impl Locked<'_> {
    pub fn key_id(&self) -> &str {
        &self.header.slots.key_id
    }

    pub fn decrypt(&self, key: &[u8; 32]) -> Result<Vec<u8>, VaultError> {
        open(
            key,
            &hex_bytes(&self.header.nonce, 24)?,
            self.body,
            self.header_bytes,
        )
    }

    /// Tries the secret as the password, then (when it looks like one) as the recovery key.
    pub fn key_from_secret(
        &self,
        password: &str,
        recovery: Option<&str>,
    ) -> Result<Key, VaultError> {
        let s = &self.header.slots;
        match unwrap(&s.password, &s.key_id, password) {
            Err(VaultError::Wrong) => match (&s.recovery, recovery) {
                (Some(slot), Some(r)) => unwrap(slot, &s.key_id, r),
                _ => Err(VaultError::Wrong),
            },
            other => other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_or_recovery_key_opens_a_backup_and_nothing_else_does() {
        let (key, mut slots) = new_slots("correct horse").unwrap();
        slots.recovery = Some(wrap(&key, &slots.key_id, "ABCDE12345ABCDE12345ABCDE").unwrap());
        let file = encrypt(b"PK plain backup", &key, &slots).unwrap();
        assert!(is_encrypted(&file));
        let locked = read(&file).unwrap();
        assert_eq!(locked.key_id(), slots.key_id);
        let k = locked.key_from_secret("correct horse", None).unwrap();
        assert_eq!(locked.decrypt(&k).unwrap(), b"PK plain backup");
        let k = locked
            .key_from_secret("nope", Some("ABCDE12345ABCDE12345ABCDE"))
            .unwrap();
        assert_eq!(locked.decrypt(&k).unwrap(), b"PK plain backup");
        assert_eq!(
            locked
                .key_from_secret("nope", Some("ZZZZZ12345ABCDE12345ABCDE"))
                .err(),
            Some(VaultError::Wrong)
        );
    }

    #[test]
    fn a_changed_header_or_body_is_refused() {
        let (key, slots) = new_slots("pw-pw-pw-pw").unwrap();
        let mut file = encrypt(b"data", &key, &slots).unwrap();
        let last = file.len() - 1;
        file[last] ^= 1;
        assert_eq!(
            read(&file).unwrap().decrypt(&key).err(),
            Some(VaultError::Wrong)
        );
        assert!(read(b"AZUBK1\n\xff\xff\xff\xff").is_err());
        assert!(read(b"PK\x03\x04").is_err());
    }
}
