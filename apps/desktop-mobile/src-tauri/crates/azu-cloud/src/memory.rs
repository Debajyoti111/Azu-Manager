//! An in-memory [`CloudStore`] for tests, with scripted failures.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Mutex;

use crate::{BlobId, Cancel, CloudError, CloudStore, Kind};

type Key = (String, String, Kind, u64);

#[derive(Default)]
struct Inner {
    blobs: BTreeMap<Key, Vec<u8>>,
    /// Profile id to username.
    profiles: BTreeMap<String, String>,
    /// Each call takes the next entry; `Some` fails that call.
    failures: VecDeque<Option<CloudError>>,
    /// Each `put` takes the next entry; `Some` stores the blob and then fails, as when the
    /// answer to a successful upload is lost.
    lost_acks: VecDeque<Option<CloudError>>,
    calls: usize,
}

#[derive(Default)]
pub struct MemoryStore(Mutex<Inner>);

impl MemoryStore {
    fn inner(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn fail_next(&self, errors: impl IntoIterator<Item = CloudError>) {
        self.inner().failures.extend(errors.into_iter().map(Some));
    }

    pub fn succeed_next(&self, calls: usize) {
        self.inner()
            .failures
            .extend(std::iter::repeat_with(|| None).take(calls));
    }

    /// Drops the failures that have not happened yet.
    pub fn heal(&self) {
        self.inner().failures.clear();
    }

    pub fn lose_next_ack(&self, error: CloudError) {
        self.inner().lost_acks.push_back(Some(error));
    }

    pub fn calls(&self) -> usize {
        self.inner().calls
    }

    pub fn len(&self) -> usize {
        self.inner().blobs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Writes a blob as a hostile or broken backend would: no checks.
    pub fn plant(&self, id: &BlobId, body: Vec<u8>) {
        self.inner().blobs.insert(key(id), body);
    }

    pub fn raw(&self, id: &BlobId) -> Option<Vec<u8>> {
        self.inner().blobs.get(&key(id)).cloned()
    }

    fn call(&self, cancel: &Cancel) -> Result<std::sync::MutexGuard<'_, Inner>, CloudError> {
        cancel.check()?;
        let mut s = self.inner();
        s.calls += 1;
        match s.failures.pop_front().flatten() {
            Some(e) => Err(e),
            None => Ok(s),
        }
    }
}

fn key(id: &BlobId) -> Key {
    (id.profile_id.clone(), id.device_id.clone(), id.kind, id.seq)
}

impl CloudStore for MemoryStore {
    fn put(&self, id: &BlobId, body: &[u8], cancel: &Cancel) -> Result<(), CloudError> {
        let mut s = self.call(cancel)?;
        s.blobs.entry(key(id)).or_insert_with(|| body.to_vec());
        match s.lost_acks.pop_front().flatten() {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    fn list_after(
        &self,
        profile_id: &str,
        device_id: &str,
        kind: Kind,
        after: Option<u64>,
        limit: usize,
        cancel: &Cancel,
    ) -> Result<Vec<(BlobId, Vec<u8>)>, CloudError> {
        let s = self.call(cancel)?;
        Ok(s.blobs
            .iter()
            .filter(|((p, d, k, seq), _)| {
                p == profile_id && d == device_id && *k == kind && after.is_none_or(|a| *seq > a)
            })
            .take(limit)
            .map(|((p, d, k, seq), body)| {
                let id = BlobId {
                    profile_id: p.clone(),
                    device_id: d.clone(),
                    kind: *k,
                    seq: *seq,
                };
                (id, body.clone())
            })
            .collect())
    }

    fn register_profile(
        &self,
        profile_id: &str,
        username: &str,
        cancel: &Cancel,
    ) -> Result<(), CloudError> {
        let mut s = self.call(cancel)?;
        s.profiles
            .entry(profile_id.to_owned())
            .or_insert_with(|| username.to_owned());
        Ok(())
    }

    fn find_profiles(&self, username: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError> {
        let s = self.call(cancel)?;
        Ok(s.profiles
            .iter()
            .filter(|(_, u)| *u == username)
            .map(|(p, _)| p.clone())
            .collect())
    }

    fn devices(&self, profile_id: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError> {
        let s = self.call(cancel)?;
        let mut out: Vec<String> = s
            .blobs
            .keys()
            .filter(|(p, ..)| p == profile_id)
            .map(|(_, d, ..)| d.clone())
            .collect();
        out.dedup();
        Ok(out)
    }

    fn delete_upto(&self, id: &BlobId, cancel: &Cancel) -> Result<(), CloudError> {
        let mut s = self.call(cancel)?;
        s.blobs.retain(|(p, d, k, seq), _| {
            !(*p == id.profile_id && *d == id.device_id && *k == id.kind && *seq <= id.seq)
        });
        Ok(())
    }
}
