use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Kind {
    Ops,
    Snapshot,
    Device,
    KeySlot,
    /// A sync key wrapped under a short-lived "Add a device" code. Its `seq` is the time the
    /// code expires, in milliseconds since the epoch.
    Invite,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Ops => "ops",
            Kind::Snapshot => "snapshot",
            Kind::Device => "device",
            Kind::KeySlot => "keyslot",
            Kind::Invite => "invite",
        }
    }

    pub fn parse(s: &str) -> Option<Kind> {
        [
            Kind::Ops,
            Kind::Snapshot,
            Kind::Device,
            Kind::KeySlot,
            Kind::Invite,
        ]
        .into_iter()
        .find(|k| k.as_str() == s)
    }
}

/// One encrypted object. `seq` grows per (profile, device, kind); only that device writes it.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct BlobId {
    pub profile_id: String,
    pub device_id: String,
    pub kind: Kind,
    pub seq: u64,
}

/// Profile and device ids are 32 lowercase hex characters. Checking it wherever an id enters
/// keeps separators out of AAD strings, file names and backend queries.
pub fn is_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Clone, Debug, thiserror::Error, PartialEq)]
pub enum CloudError {
    #[error("No internet connection.")]
    Offline,
    #[error("The cloud took too long to answer.")]
    Timeout,
    #[error("Sign in again to keep syncing.")]
    Unauthorized,
    #[error("The cloud is busy. Try again in a while.")]
    RateLimited { retry_after: Option<Duration> },
    #[error("Your cloud storage is full.")]
    Quota,
    #[error("Stopped.")]
    Cancelled,
    #[error("The cloud service had a problem ({0}).")]
    Server(String),
    #[error("The cloud sent an unexpected answer ({0}).")]
    Protocol(String),
    /// Something the person has to fix in their own project; the text says what.
    #[error("{0}")]
    Setup(String),
}

impl CloudError {
    /// Stable code for the UI.
    pub fn code(&self) -> &'static str {
        match self {
            CloudError::Offline => "offline",
            CloudError::Timeout => "timeout",
            CloudError::Unauthorized => "unauthorized",
            CloudError::RateLimited { .. } => "rate_limited",
            CloudError::Quota => "quota",
            CloudError::Cancelled => "cancelled",
            CloudError::Server(_) => "server",
            CloudError::Protocol(_) => "protocol",
            CloudError::Setup(_) => "setup",
        }
    }
}

/// Shared stop flag: disconnecting or closing the profile cancels work in flight.
#[derive(Clone, Debug, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    pub fn check(&self) -> Result<(), CloudError> {
        if self.0.load(Ordering::Relaxed) {
            Err(CloudError::Cancelled)
        } else {
            Ok(())
        }
    }
}

/// What a backend must do. It only ever sees ciphertext. Every call is bounded by the
/// backend's own request timeout, checks `cancel`, and does not retry: retries live in
/// [`crate::cloud_sync`].
pub trait CloudStore {
    /// Idempotent: putting an id that exists is not an error, and never overwrites.
    fn put(&self, id: &BlobId, body: &[u8], cancel: &Cancel) -> Result<(), CloudError>;

    /// Blobs of one device and kind with `seq > after` (`None`: from the start), lowest seq
    /// first, at most `limit`.
    fn list_after(
        &self,
        profile_id: &str,
        device_id: &str,
        kind: Kind,
        after: Option<u64>,
        limit: usize,
        cancel: &Cancel,
    ) -> Result<Vec<(BlobId, Vec<u8>)>, CloudError>;

    /// Makes the profile findable by its username, for a device that does not know the
    /// profile id yet. Idempotent. A backend with folders puts the profile's blobs in one.
    fn register_profile(
        &self,
        profile_id: &str,
        username: &str,
        cancel: &Cancel,
    ) -> Result<(), CloudError>;

    /// Ids of the profiles registered under `username`.
    fn find_profiles(&self, username: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError>;

    /// Every device that has stored anything for this profile.
    fn devices(&self, profile_id: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError>;

    /// Drops whatever the backend keeps only to list a device in [`Self::devices`], once
    /// nothing is stored for it. Backends that list from the blobs themselves need nothing.
    fn forget_device(
        &self,
        _profile_id: &str,
        _device_id: &str,
        _cancel: &Cancel,
    ) -> Result<(), CloudError> {
        Ok(())
    }

    /// Deletes the blobs of `id`'s profile, device and kind with `seq <= id.seq`.
    fn delete_upto(&self, id: &BlobId, cancel: &Cancel) -> Result<(), CloudError>;

    /// One pass at deleting everything kept for the profile, its name included, key slots
    /// first. Returns how many things it deleted; a pass that finds nothing returns 0. Only
    /// for storage the app manages: a project of the person's own is theirs to empty.
    fn delete_profile(&self, _profile_id: &str, _cancel: &Cancel) -> Result<usize, CloudError> {
        Err(CloudError::Setup(
            "You manage the data in your own project. Delete it there.".into(),
        ))
    }
}
