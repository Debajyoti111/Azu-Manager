//! Which wrapped copy of the data key is the one in force (DESIGN.md §9.3).
//!
//! The person's sync key wraps the random data key. The wrapped copy is a `keyslot` blob at a
//! fixed device id, one `seq` per change, and the highest `seq` is in force. A backend never
//! overwrites a `seq`, so two devices that change the key at once have exactly one winner.
//! Older slots are removed only after the new one has been read back.
//!
//! Copies made before sync keys ("legacy") sit under each device's own id at `seq` 0, wrapped
//! under a password recovery key. Older builds only ever look at `v` and `keyId`, so they go on
//! syncing a store that has a sync key.

use serde::{Deserialize, Serialize};

use crate::cloud_sync::{Session, StoredSlot};
use crate::{CloudError, CloudStore};

/// Sync key slots live under this id, which no real device has.
pub const SLOT_DEVICE: &str = "11111111111111111111111111111111";
/// "This profile moved" notices live under this one.
pub const MOVED_DEVICE: &str = "00000000000000000000000000000000";
const KIND_SYNC_KEY: &str = "sync-key";

/// The parts of a slot body this crate reads. The wrapped key itself is the app's business.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotBody<W> {
    pub v: u32,
    pub key_id: String,
    pub slot: W,
    /// Absent on a legacy (recovery key) slot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// When the sync key was made, to order copies held in two different stores.
    #[serde(default)]
    pub at: u64,
}

impl<W> SlotBody<W> {
    pub fn sync_key(key_id: &str, slot: W, at: u64) -> Self {
        SlotBody {
            v: 1,
            key_id: key_id.into(),
            slot,
            kind: Some(KIND_SYNC_KEY.into()),
            at,
        }
    }

    pub fn is_sync_key(&self) -> bool {
        self.kind.as_deref() == Some(KIND_SYNC_KEY)
    }
}

type Head = SlotBody<serde_json::Value>;

fn head(body: &[u8]) -> Option<Head> {
    serde_json::from_slice::<Head>(body)
        .ok()
        .filter(|h| h.v == 1)
}

/// The key slots of a profile, sorted into their roles.
#[derive(Debug, Default)]
pub struct Survey {
    all: Vec<StoredSlot>,
}

impl Survey {
    pub fn read<S: CloudStore + ?Sized>(s: &Session<'_, S>) -> Result<Survey, CloudError> {
        Ok(Survey {
            all: s.key_slots()?,
        })
    }

    /// Nothing has ever been set up for this profile here.
    pub fn is_empty(&self) -> bool {
        self.all.iter().all(|x| x.device_id == MOVED_DEVICE)
    }

    /// The sync key slot in force, with its place in the order of changes.
    pub fn in_force(&self) -> Option<(u64, &[u8])> {
        self.all
            .iter()
            .filter(|x| x.device_id == SLOT_DEVICE)
            .max_by_key(|x| x.seq)
            .filter(|x| head(&x.body).is_some_and(|h| h.is_sync_key()))
            .map(|x| (x.seq, x.body.as_slice()))
    }

    pub fn legacy(&self) -> impl Iterator<Item = &[u8]> {
        self.all
            .iter()
            .filter(|x| x.device_id != SLOT_DEVICE && x.device_id != MOVED_DEVICE)
            .filter(|x| head(&x.body).is_some_and(|h| !h.is_sync_key()))
            .map(|x| x.body.as_slice())
    }

    /// Whether any slot, of either sort, is for this data key. False once the copy was replaced.
    pub fn holds(&self, key_id: &str) -> bool {
        self.all.iter().any(|x| {
            x.device_id != MOVED_DEVICE && head(&x.body).is_some_and(|h| h.key_id == key_id)
        })
    }

    /// The newest "moved" notice.
    pub fn moved(&self) -> Option<(u64, &[u8])> {
        self.all
            .iter()
            .filter(|x| x.device_id == MOVED_DEVICE)
            .max_by_key(|x| x.seq)
            .map(|x| (x.seq, x.body.as_slice()))
    }
}

/// When a slot body says its sync key was made.
pub fn made_at(body: &[u8]) -> u64 {
    head(body).map_or(0, |h| h.at)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Publish {
    /// This slot is in force, and every older one is gone.
    Active(u64),
    /// Another device changed the key first. Its key is the one in force.
    Lost,
    /// The copy was replaced: this data key is no longer the store's.
    Replaced,
}

fn put_at<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    seq: u64,
    body: &[u8],
) -> Result<bool, CloudError> {
    s.put_slot(SLOT_DEVICE, seq, body)?;
    Ok(Survey::read(s)?.in_force() == Some((seq, body)))
}

/// Removes every slot older than the one at `seq`.
fn prune<S: CloudStore + ?Sized>(s: &Session<'_, S>, seq: u64) -> Result<(), CloudError> {
    if seq > 0 {
        s.delete_slots(SLOT_DEVICE, seq - 1)?;
    }
    let mut others: Vec<String> = Survey::read(s)?
        .all
        .into_iter()
        .map(|x| x.device_id)
        .filter(|d| d != SLOT_DEVICE && d != MOVED_DEVICE)
        .collect();
    others.dedup();
    for device in others {
        s.delete_slots(&device, 0)?;
    }
    Ok(())
}

/// Puts a changed sync key into force. `base` is the slot that was in force when the person
/// made the key. Safe to repeat after a crash or a failure at any step: until the last step
/// succeeds, at least the previous key still opens the copy.
pub fn publish<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    key_id: &str,
    body: &[u8],
    base: Option<u64>,
) -> Result<Publish, CloudError> {
    let survey = Survey::read(s)?;
    if !survey.holds(key_id) {
        return Ok(Publish::Replaced);
    }
    let seq = match survey.in_force() {
        Some((seq, have)) if have == body => seq,
        now if now.map(|(seq, _)| seq) != base => return Ok(Publish::Lost),
        now => {
            let seq = now.map_or(1, |(seq, _)| seq + 1);
            if !put_at(s, seq, body)? {
                return Ok(Publish::Lost);
            }
            seq
        }
    };
    prune(s, seq)?;
    Ok(Publish::Active(seq))
}

/// Puts `body` into force whatever is there now: for a store that is being set up or moved to.
/// `false` when another device wrote at the same moment.
pub fn install<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    body: &[u8],
) -> Result<bool, CloudError> {
    let survey = Survey::read(s)?;
    let seq = match survey.in_force() {
        Some((seq, have)) if have == body => seq,
        now => {
            let seq = now.map_or(1, |(seq, _)| seq + 1);
            if !put_at(s, seq, body)? {
                return Ok(false);
            }
            seq
        }
    };
    prune(s, seq)?;
    Ok(true)
}

#[cfg(test)]
#[path = "keyslot_tests.rs"]
mod tests;
