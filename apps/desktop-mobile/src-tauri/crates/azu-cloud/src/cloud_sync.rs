//! What every backend shares: encrypt and upload a batch, download and verify what other
//! devices wrote, keep key slots, and retry within bounds.

use crate::keyslot::{MOVED_DEVICE, SLOT_DEVICE};
use std::collections::HashMap;
use std::time::Duration;

use crate::crypto::{self, Key};
use crate::{BlobId, Cancel, CloudError, CloudStore, Kind, is_id};

/// Largest plaintext batch accepted for upload. The storage layer cuts batches at 512 KiB;
/// the headroom is for one row that is larger than that on its own.
pub const MAX_PLAIN: usize = 4 << 20;
/// One pull stops after the page that reaches this, so files never pile up in memory; the app
/// calls again from there and bounds the whole.
const PULL_BYTES: usize = 4 << 20;
const MAX_DEVICES: usize = 64;
const PAGE: usize = 16;
const MAX_KEYSLOTS_PER_DEVICE: usize = 16;
const MAX_PROFILES: usize = 16;
const DELETE_PASSES: usize = 8;

/// Ops sequence numbers start here; a device's blobs are contiguous from it.
pub const FIRST_SEQ: u64 = 1;

pub struct Retry {
    /// Retries after the first try.
    pub max_retries: u32,
    pub base: Duration,
    pub cap: Duration,
    /// A `Retry-After` longer than this is returned to the user instead of waited out.
    pub max_retry_after: Duration,
    pub sleep: fn(Duration),
}

impl Default for Retry {
    fn default() -> Self {
        Retry {
            max_retries: 5,
            base: Duration::from_millis(500),
            cap: Duration::from_secs(16),
            max_retry_after: Duration::from_secs(60),
            sleep: std::thread::sleep,
        }
    }
}

impl Retry {
    pub(crate) fn run<T>(
        &self,
        cancel: &Cancel,
        mut f: impl FnMut() -> Result<T, CloudError>,
    ) -> Result<T, CloudError> {
        for attempt in 0.. {
            cancel.check()?;
            let err = match f() {
                Ok(v) => return Ok(v),
                Err(e) => e,
            };
            let asked = match &err {
                CloudError::Offline | CloudError::Timeout | CloudError::Server(_) => None,
                CloudError::RateLimited { retry_after } => match retry_after {
                    Some(d) if *d > self.max_retry_after => return Err(err),
                    other => *other,
                },
                _ => return Err(err),
            };
            if attempt >= self.max_retries {
                return Err(err);
            }
            let backoff = self.base.saturating_mul(1 << attempt.min(16)).min(self.cap);
            // Jitter: between half and all of the backoff, so devices do not retry in step.
            let r = u32::from_le_bytes(crypto::random::<4>()?) as f64 / u32::MAX as f64;
            let wait = backoff
                .mul_f64(0.5 + r / 2.0)
                .max(asked.unwrap_or_default());
            self.wait(wait, cancel)?;
        }
        unreachable!()
    }

    fn wait(&self, total: Duration, cancel: &Cancel) -> Result<(), CloudError> {
        let step = Duration::from_millis(200);
        let mut left = total;
        while !left.is_zero() {
            cancel.check()?;
            let d = left.min(step);
            (self.sleep)(d);
            left -= d;
        }
        cancel.check()
    }
}

pub struct Session<'a, S: CloudStore + ?Sized> {
    pub store: &'a S,
    pub profile_id: &'a str,
    pub cancel: &'a Cancel,
    pub retry: &'a Retry,
}

/// One verified, decrypted batch from another device.
#[derive(Debug, PartialEq)]
pub struct Batch {
    pub device_id: String,
    pub seq: u64,
    pub plain: Vec<u8>,
}

#[derive(Debug, PartialEq)]
pub enum Problem {
    /// The blob at this position does not decrypt. Nothing from it or after it is returned.
    Unreadable { device_id: String, seq: u64 },
    /// This position is missing while later ones exist. Nothing after it is returned.
    Missing { device_id: String, seq: u64 },
}

#[derive(Debug, Default)]
pub struct Pulled {
    pub batches: Vec<Batch>,
    pub problems: Vec<Problem>,
    /// There may be more after these batches. The call that says there is not visits every
    /// device, so its `problems` are complete.
    pub more: bool,
}

/// A stored wrapped key (a key slot or an invite): opaque to this crate. The app wraps and
/// unwraps it.
#[derive(Debug)]
pub struct StoredSlot {
    pub device_id: String,
    pub seq: u64,
    pub body: Vec<u8>,
}

impl<S: CloudStore + ?Sized> Session<'_, S> {
    fn id(&self, device_id: &str, kind: Kind, seq: u64) -> Result<BlobId, CloudError> {
        if !is_id(self.profile_id) || !is_id(device_id) {
            return Err(CloudError::Protocol("bad profile or device id".into()));
        }
        Ok(BlobId {
            profile_id: self.profile_id.to_owned(),
            device_id: device_id.to_owned(),
            kind,
            seq,
        })
    }

    /// Uploads batch `seq` of this device. Safe to repeat with the same `seq` and content.
    /// A store never overwrites, so a different batch already at `seq` is an error: taken
    /// for success, the new one would be marked as sent and be nowhere.
    pub fn push(
        &self,
        key: &Key,
        device_id: &str,
        seq: u64,
        plain: &[u8],
    ) -> Result<(), CloudError> {
        if seq < FIRST_SEQ || plain.len() > MAX_PLAIN {
            return Err(CloudError::Protocol("bad batch".into()));
        }
        let id = self.id(device_id, Kind::Ops, seq)?;
        let sealed = crypto::seal(key, &id, plain)?;
        self.retry
            .run(self.cancel, || self.store.put(&id, &sealed, self.cancel))?;
        // Compared as plaintext: every encryption of the same batch differs. A store that
        // does not list it yet is taken at its word.
        let held = self.retry.run(self.cancel, || {
            self.store.list_after(
                self.profile_id,
                device_id,
                Kind::Ops,
                Some(seq - 1),
                1,
                self.cancel,
            )
        })?;
        match held.first() {
            Some((at, body))
                if at.seq == seq && crypto::open(key, &id, body).as_deref() != Some(plain) =>
            {
                Err(CloudError::Setup(
                    "The online copy already holds different data at this place. Disconnect sync and connect again."
                        .into(),
                ))
            }
            _ => Ok(()),
        }
    }

    fn devices(&self) -> Result<Vec<String>, CloudError> {
        if !is_id(self.profile_id) {
            return Err(CloudError::Protocol("bad profile id".into()));
        }
        let mut all = self.retry.run(self.cancel, || {
            self.store.devices(self.profile_id, self.cancel)
        })?;
        all.retain(|d| is_id(d));
        all.sort();
        all.dedup();
        if all.len() > MAX_DEVICES {
            return Err(CloudError::Protocol("too many devices".into()));
        }
        Ok(all)
    }

    /// Everything other devices wrote after `cursors` (device id to the last applied seq).
    /// A transport failure fails the whole call.
    pub fn pull(
        &self,
        key: &Key,
        own_device: Option<&str>,
        cursors: &HashMap<String, u64>,
    ) -> Result<Pulled, CloudError> {
        let mut out = Pulled::default();
        let mut bytes = 0usize;
        for device in self.devices()? {
            if Some(device.as_str()) == own_device {
                continue;
            }
            let mut after = cursors.get(&device).copied().unwrap_or(FIRST_SEQ - 1);
            'device: loop {
                let page = self.retry.run(self.cancel, || {
                    self.store.list_after(
                        self.profile_id,
                        &device,
                        Kind::Ops,
                        Some(after),
                        PAGE,
                        self.cancel,
                    )
                })?;
                if page.is_empty() {
                    break;
                }
                for (listed, body) in page {
                    let expected = after + 1;
                    if listed.seq != expected {
                        out.problems.push(Problem::Missing {
                            device_id: device.clone(),
                            seq: expected,
                        });
                        break 'device;
                    }
                    // The AAD comes from what was asked for, never from what the store says.
                    let id = self.id(&device, Kind::Ops, expected)?;
                    let Some(plain) = crypto::open(key, &id, &body) else {
                        out.problems.push(Problem::Unreadable {
                            device_id: device.clone(),
                            seq: expected,
                        });
                        break 'device;
                    };
                    bytes += plain.len();
                    out.batches.push(Batch {
                        device_id: device.clone(),
                        seq: expected,
                        plain,
                    });
                    after = expected;
                }
                if bytes >= PULL_BYTES {
                    out.more = true;
                    return Ok(out);
                }
            }
        }
        Ok(out)
    }

    fn wrapped(&self, kind: Kind, after: Option<u64>) -> Result<Vec<StoredSlot>, CloudError> {
        let mut out = Vec::new();
        for device in self.devices()? {
            let slots = self.retry.run(self.cancel, || {
                self.store.list_after(
                    self.profile_id,
                    &device,
                    kind,
                    after,
                    MAX_KEYSLOTS_PER_DEVICE,
                    self.cancel,
                )
            })?;
            out.extend(slots.into_iter().map(|(id, body)| StoredSlot {
                device_id: device.clone(),
                seq: id.seq,
                body,
            }));
        }
        Ok(out)
    }

    pub fn key_slots(&self) -> Result<Vec<StoredSlot>, CloudError> {
        self.wrapped(Kind::KeySlot, None)
    }

    /// "Add a device" invites that have not expired at `now_ms`.
    pub fn invites(&self, now_ms: u64) -> Result<Vec<StoredSlot>, CloudError> {
        self.wrapped(Kind::Invite, Some(now_ms))
    }

    pub fn put_invite(
        &self,
        device_id: &str,
        expires_ms: u64,
        body: &[u8],
    ) -> Result<(), CloudError> {
        let id = self.id(device_id, Kind::Invite, expires_ms)?;
        self.retry
            .run(self.cancel, || self.store.put(&id, body, self.cancel))
    }

    /// Removes a device's invites that expire at or before `upto_ms`.
    pub fn delete_invites(&self, device_id: &str, upto_ms: u64) -> Result<(), CloudError> {
        let id = self.id(device_id, Kind::Invite, upto_ms)?;
        self.retry
            .run(self.cancel, || self.store.delete_upto(&id, self.cancel))
    }

    pub fn register(&self, username: &str) -> Result<(), CloudError> {
        self.retry.run(self.cancel, || {
            self.store
                .register_profile(self.profile_id, username, self.cancel)
        })
    }

    /// Other profile ids stored under `username`.
    pub fn profiles_named(&self, username: &str) -> Result<Vec<String>, CloudError> {
        let mut all = self.retry.run(self.cancel, || {
            self.store.find_profiles(username, self.cancel)
        })?;
        all.retain(|p| is_id(p) && p != self.profile_id);
        all.sort();
        all.dedup();
        all.truncate(MAX_PROFILES);
        Ok(all)
    }

    /// Publishes a wrapped data key under a device's own id, at seq 0.
    pub fn put_key_slot(&self, device_id: &str, body: &[u8]) -> Result<(), CloudError> {
        self.put_slot(device_id, 0, body)
    }

    /// Writes a key slot. An existing one at the same place is kept.
    pub fn put_slot(&self, device_id: &str, seq: u64, body: &[u8]) -> Result<(), CloudError> {
        let id = self.id(device_id, Kind::KeySlot, seq)?;
        self.retry
            .run(self.cancel, || self.store.put(&id, body, self.cancel))
    }

    /// Removes a device id's key slots with `seq <= upto`.
    pub fn delete_slots(&self, device_id: &str, upto: u64) -> Result<(), CloudError> {
        let id = self.id(device_id, Kind::KeySlot, upto)?;
        self.retry
            .run(self.cancel, || self.store.delete_upto(&id, self.cancel))
    }

    /// Removes every batch, snapshot, device record and invite, keeping the key slots. For a
    /// new data key: what was there cannot be opened with it.
    pub fn wipe_data(&self) -> Result<(), CloudError> {
        self.wipe_devices(&self.device_ids()?)
    }

    /// Every device id that has something stored.
    pub fn device_ids(&self) -> Result<Vec<String>, CloudError> {
        self.devices()
    }

    /// [`Self::wipe_data`] for these devices only.
    pub fn wipe_devices(&self, devices: &[String]) -> Result<(), CloudError> {
        for kind in [Kind::Invite, Kind::Ops, Kind::Snapshot, Kind::Device] {
            for device in devices {
                let id = self.id(device, kind, u64::MAX)?;
                self.retry
                    .run(self.cancel, || self.store.delete_upto(&id, self.cancel))?;
            }
        }
        for device in devices {
            // The key slot and the moved marker stay, and must stay listed for `wipe`.
            if device != SLOT_DEVICE && device != MOVED_DEVICE {
                self.forget_device(device)?;
            }
        }
        Ok(())
    }

    fn forget_device(&self, device: &str) -> Result<(), CloudError> {
        self.retry.run(self.cancel, || {
            self.store
                .forget_device(self.profile_id, device, self.cancel)
        })
    }

    /// Deletes everything stored for the profile ("Keep this device's data"). Key slots go
    /// first: if this stops halfway, other devices already see that their key is retired.
    pub fn wipe(&self) -> Result<(), CloudError> {
        self.wipe_all(true)
    }

    /// [`Self::wipe`], leaving the notice that the profile moved away from this store.
    pub fn wipe_but_moved(&self) -> Result<(), CloudError> {
        self.wipe_all(false)
    }

    /// Deletes everything the app keeps for the profile in a storage it manages. Goes round
    /// until a pass finds nothing, because another device may have been uploading a batch
    /// when its key slot went. Safe to repeat after a failure.
    pub fn delete_profile(&self) -> Result<(), CloudError> {
        for _ in 0..DELETE_PASSES {
            let deleted = self.retry.run(self.cancel, || {
                self.store.delete_profile(self.profile_id, self.cancel)
            })?;
            if deleted == 0 {
                return Ok(());
            }
        }
        Err(CloudError::Setup(
            "Another device is still uploading. Close Questline there, then delete again.".into(),
        ))
    }

    fn wipe_all(&self, moved_too: bool) -> Result<(), CloudError> {
        let devices = self.devices()?;
        for kind in [
            Kind::KeySlot,
            Kind::Invite,
            Kind::Ops,
            Kind::Snapshot,
            Kind::Device,
        ] {
            for device in &devices {
                if !moved_too && device == MOVED_DEVICE {
                    continue;
                }
                let id = self.id(device, kind, u64::MAX)?;
                self.retry
                    .run(self.cancel, || self.store.delete_upto(&id, self.cancel))?;
            }
        }
        for device in &devices {
            if moved_too || device != MOVED_DEVICE {
                self.forget_device(device)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::MemoryStore;

    const P: &str = "0123456789abcdef0123456789abcdef";
    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn retry() -> Retry {
        Retry {
            sleep: |_| {},
            ..Retry::default()
        }
    }

    fn with<T>(store: &MemoryStore, f: impl FnOnce(&Session<'_, MemoryStore>) -> T) -> T {
        f(&Session {
            store,
            profile_id: P,
            cancel: &Cancel::default(),
            retry: &retry(),
        })
    }

    fn pull(store: &MemoryStore, key: &Key, cursors: &[(&str, u64)]) -> Pulled {
        let cursors = cursors.iter().map(|(d, s)| (d.to_string(), *s)).collect();
        with(store, |s| s.pull(key, Some(B), &cursors)).unwrap()
    }

    fn texts(p: &Pulled) -> Vec<(u64, String)> {
        p.batches
            .iter()
            .map(|b| (b.seq, String::from_utf8(b.plain.clone()).unwrap()))
            .collect()
    }

    fn ops(seq: u64) -> BlobId {
        BlobId {
            profile_id: P.into(),
            device_id: A.into(),
            kind: Kind::Ops,
            seq,
        }
    }

    #[test]
    fn a_duplicate_put_keeps_the_first_blob() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        with(&store, |s| s.push(&key, A, 1, b"first")).unwrap();
        with(&store, |s| s.push(&key, A, 1, b"first")).unwrap();
        assert_eq!(store.len(), 1);
        assert_eq!(texts(&pull(&store, &key, &[])), [(1, "first".into())]);
    }

    #[test]
    fn a_different_batch_at_the_same_place_is_not_taken_as_sent() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        with(&store, |s| s.push(&key, A, 1, b"first")).unwrap();
        assert!(with(&store, |s| s.push(&key, A, 1, b"second")).is_err());
        assert_eq!(texts(&pull(&store, &key, &[])), [(1, "first".into())]);
    }

    #[test]
    fn a_failed_upload_is_retried() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        store.fail_next([
            CloudError::Offline,
            CloudError::Timeout,
            CloudError::Server("503".into()),
        ]);
        with(&store, |s| s.push(&key, A, 1, b"x")).unwrap();
        // Four tries of the upload, then the read-back.
        assert_eq!(store.calls(), 5);
        assert_eq!(store.len(), 1);
    }

    #[test]
    fn an_upload_whose_answer_was_lost_is_not_stored_twice() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        store.lose_next_ack(CloudError::Timeout);
        with(&store, |s| s.push(&key, A, 1, b"x")).unwrap();
        assert_eq!(store.calls(), 3);
        assert_eq!(store.len(), 1);
    }

    #[test]
    fn retries_stop_after_five() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        store.fail_next(std::iter::repeat_n(CloudError::Offline, 10));
        assert_eq!(
            with(&store, |s| s.push(&key, A, 1, b"x")),
            Err(CloudError::Offline)
        );
        assert_eq!(store.calls(), 6);
    }

    #[test]
    fn sign_in_quota_and_long_waits_are_not_retried() {
        let key = crypto::new_key().unwrap();
        for e in [
            CloudError::Unauthorized,
            CloudError::Quota,
            CloudError::RateLimited {
                retry_after: Some(Duration::from_secs(600)),
            },
        ] {
            let store = MemoryStore::default();
            store.fail_next([e]);
            assert!(with(&store, |s| s.push(&key, A, 1, b"x")).is_err());
            assert_eq!(store.calls(), 1);
        }
    }

    #[test]
    fn a_short_retry_after_is_honoured() {
        static SLEPT_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let retry = Retry {
            sleep: |d| {
                SLEPT_MS.fetch_add(d.as_millis() as u64, std::sync::atomic::Ordering::Relaxed);
            },
            ..Retry::default()
        };
        let store = MemoryStore::default();
        store.fail_next([CloudError::RateLimited {
            retry_after: Some(Duration::from_secs(7)),
        }]);
        let cancel = Cancel::default();
        let s = Session {
            store: &store,
            profile_id: P,
            cancel: &cancel,
            retry: &retry,
        };
        s.push(&crypto::new_key().unwrap(), A, 1, b"x").unwrap();
        assert!(SLEPT_MS.load(std::sync::atomic::Ordering::Relaxed) >= 7000);
    }

    #[test]
    fn cancel_stops_before_any_call() {
        let store = MemoryStore::default();
        let cancel = Cancel::default();
        cancel.cancel();
        let s = Session {
            store: &store,
            profile_id: P,
            cancel: &cancel,
            retry: &retry(),
        };
        assert_eq!(
            s.push(&crypto::new_key().unwrap(), A, 1, b"x"),
            Err(CloudError::Cancelled)
        );
        assert_eq!(store.calls(), 0);
    }

    #[test]
    fn pull_returns_only_what_is_after_the_cursor() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        for (seq, t) in [(1, "one"), (2, "two"), (3, "three")] {
            with(&store, |s| s.push(&key, A, seq, t.as_bytes())).unwrap();
        }
        assert_eq!(
            texts(&pull(&store, &key, &[(A, 1)])),
            [(2, "two".into()), (3, "three".into())]
        );
        assert!(pull(&store, &key, &[(A, 3)]).batches.is_empty());
    }

    #[test]
    fn pull_follows_pages() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        for seq in 1..=(PAGE as u64 * 2 + 3) {
            with(&store, |s| s.push(&key, A, seq, b"x")).unwrap();
        }
        assert_eq!(pull(&store, &key, &[]).batches.len(), PAGE * 2 + 3);
    }

    #[test]
    fn a_large_pull_comes_in_parts_and_ends_with_every_problem() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        let big = vec![b'x'; 1 << 20];
        for seq in 1..=(PAGE as u64 + 2) {
            with(&store, |s| s.push(&key, A, seq, &big)).unwrap();
        }
        // Listed before A: its problem must still be in the last answer.
        with(&store, |s| s.push(&key, &"0".repeat(32), 2, b"gap")).unwrap();
        let first = pull(&store, &key, &[]);
        assert!(first.more);
        assert_eq!(first.batches.len(), PAGE);
        let rest = pull(&store, &key, &[(A, PAGE as u64)]);
        assert!(!rest.more);
        assert_eq!((rest.batches.len(), rest.problems.len()), (2, 1));
    }

    #[test]
    fn pull_skips_this_device() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        with(&store, |s| s.push(&key, B, 1, b"mine")).unwrap();
        assert!(pull(&store, &key, &[]).batches.is_empty());
    }

    #[test]
    fn a_partial_pull_fails_whole() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        with(&store, |s| s.push(&key, A, 1, b"x")).unwrap();
        // devices() answers, then the connection drops for longer than the retries last.
        store.succeed_next(1);
        store.fail_next(std::iter::repeat_n(CloudError::Offline, 6));
        let r = with(&store, |s| s.pull(&key, Some(B), &HashMap::new()));
        assert_eq!(r.err(), Some(CloudError::Offline));
    }

    #[test]
    fn a_gap_stops_that_device() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        for seq in [1, 3, 4] {
            with(&store, |s| s.push(&key, A, seq, b"x")).unwrap();
        }
        let p = pull(&store, &key, &[]);
        assert_eq!(p.batches.len(), 1);
        assert_eq!(
            p.problems,
            [Problem::Missing {
                device_id: A.into(),
                seq: 2
            }]
        );
    }

    #[test]
    fn a_blob_moved_to_another_position_is_refused() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        with(&store, |s| s.push(&key, A, 1, b"old")).unwrap();
        store.plant(&ops(2), store.raw(&ops(1)).unwrap());
        let p = pull(&store, &key, &[]);
        assert_eq!(texts(&p), [(1, "old".into())]);
        assert_eq!(
            p.problems,
            [Problem::Unreadable {
                device_id: A.into(),
                seq: 2
            }]
        );
    }

    #[test]
    fn a_blob_copied_from_another_device_is_refused() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        with(&store, |s| s.push(&key, B, 1, b"mine")).unwrap();
        let mine = BlobId {
            device_id: B.into(),
            ..ops(1)
        };
        store.plant(&ops(1), store.raw(&mine).unwrap());
        assert!(pull(&store, &key, &[]).batches.is_empty());
    }

    #[test]
    fn key_slots_are_listed_and_wiped_with_everything_else() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        with(&store, |s| s.put_key_slot(A, b"slot")).unwrap();
        with(&store, |s| s.push(&key, A, 1, b"x")).unwrap();
        with(&store, |s| s.push(&key, B, 1, b"y")).unwrap();
        let slots = with(&store, |s| s.key_slots()).unwrap();
        assert_eq!(slots.len(), 1);
        assert_eq!(slots[0].body, b"slot");
        with(&store, |s| s.wipe()).unwrap();
        assert!(store.is_empty());
    }

    #[test]
    fn expired_invites_are_not_offered() {
        let store = MemoryStore::default();
        with(&store, |s| s.put_invite(A, 1_000, b"old")).unwrap();
        with(&store, |s| s.put_invite(A, 5_000, b"new")).unwrap();
        let live = with(&store, |s| s.invites(2_000)).unwrap();
        assert_eq!(live.len(), 1);
        assert_eq!((live[0].seq, live[0].body.as_slice()), (5_000, &b"new"[..]));
        with(&store, |s| s.delete_invites(A, 5_000)).unwrap();
        assert!(store.is_empty());
    }

    #[test]
    fn profiles_are_found_by_username() {
        let store = MemoryStore::default();
        with(&store, |s| s.register("alex")).unwrap();
        let other = Session {
            store: &store,
            profile_id: A,
            cancel: &Cancel::default(),
            retry: &retry(),
        };
        assert_eq!(other.profiles_named("alex").unwrap(), [P]);
        assert!(other.profiles_named("sam").unwrap().is_empty());
    }

    #[test]
    fn ids_that_could_escape_a_name_or_query_are_refused() {
        let (store, key) = (MemoryStore::default(), crypto::new_key().unwrap());
        for bad in ["../x", "a'b", "a|b", ""] {
            assert!(with(&store, |s| s.push(&key, bad, 1, b"x")).is_err());
        }
        assert_eq!(store.calls(), 0);
    }
}
