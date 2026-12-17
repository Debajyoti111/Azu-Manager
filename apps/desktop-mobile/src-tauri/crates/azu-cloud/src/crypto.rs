//! Blob encryption: XChaCha20-Poly1305 with a random nonce in front of the ciphertext. The
//! AAD is the blob's full id, so a store cannot swap or replay a blob as another device's,
//! another kind, another position or another profile's.

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use zeroize::Zeroizing;

use crate::{BlobId, CloudError};

pub type Key = Zeroizing<[u8; 32]>;

const NONCE: usize = 24;
const TAG: usize = 16;

pub fn random<const N: usize>() -> Result<[u8; N], CloudError> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| CloudError::Protocol(e.to_string()))?;
    Ok(b)
}

pub fn new_key() -> Result<Key, CloudError> {
    Ok(Zeroizing::new(random::<32>()?))
}

pub fn new_id() -> Result<String, CloudError> {
    Ok(random::<16>()?.iter().map(|b| format!("{b:02x}")).collect())
}

fn aad(id: &BlobId) -> Vec<u8> {
    format!(
        "azu-cloud:1|{}|{}|{}|{}",
        id.profile_id,
        id.device_id,
        id.kind.as_str(),
        id.seq
    )
    .into_bytes()
}

pub fn seal(key: &[u8; 32], id: &BlobId, plain: &[u8]) -> Result<Vec<u8>, CloudError> {
    let nonce = random::<NONCE>()?;
    let cipher = XChaCha20Poly1305::new(key.into());
    let body = cipher
        .encrypt(
            &XNonce::from(nonce),
            Payload {
                msg: plain,
                aad: &aad(id),
            },
        )
        .map_err(|_| CloudError::Protocol("encrypt failed".into()))?;
    let mut out = Vec::with_capacity(NONCE + body.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&body);
    Ok(out)
}

/// `None` when the blob is damaged, was made with another key or belongs under another id.
pub fn open(key: &[u8; 32], id: &BlobId, sealed: &[u8]) -> Option<Vec<u8>> {
    if sealed.len() < NONCE + TAG {
        return None;
    }
    let (nonce, body) = sealed.split_at(NONCE);
    let nonce: [u8; NONCE] = nonce.try_into().ok()?;
    XChaCha20Poly1305::new(key.into())
        .decrypt(
            &XNonce::from(nonce),
            Payload {
                msg: body,
                aad: &aad(id),
            },
        )
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Kind;

    fn id() -> BlobId {
        BlobId {
            profile_id: "a".repeat(32),
            device_id: "b".repeat(32),
            kind: Kind::Ops,
            seq: 7,
        }
    }

    #[test]
    fn round_trips_and_hides_the_plaintext() {
        let key = new_key().unwrap();
        let sealed = seal(&key, &id(), b"buy oat milk").unwrap();
        assert!(!sealed.windows(8).any(|w| w == b"oat milk"));
        assert_eq!(open(&key, &id(), &sealed).unwrap(), b"buy oat milk");
    }

    #[test]
    fn wrong_aad_is_rejected() {
        let key = new_key().unwrap();
        let sealed = seal(&key, &id(), b"x").unwrap();
        let changed = [
            BlobId {
                profile_id: "c".repeat(32),
                ..id()
            },
            BlobId {
                device_id: "c".repeat(32),
                ..id()
            },
            BlobId {
                kind: Kind::Snapshot,
                ..id()
            },
            BlobId { seq: 8, ..id() },
        ];
        for other in changed {
            assert!(open(&key, &other, &sealed).is_none(), "{other:?}");
        }
    }

    #[test]
    fn wrong_key_tampering_and_short_input_are_rejected() {
        let key = new_key().unwrap();
        let mut sealed = seal(&key, &id(), b"x").unwrap();
        assert!(open(&new_key().unwrap(), &id(), &sealed).is_none());
        let last = sealed.len() - 1;
        sealed[last] ^= 1;
        assert!(open(&key, &id(), &sealed).is_none());
        assert!(open(&key, &id(), &[0; 10]).is_none());
    }
}
