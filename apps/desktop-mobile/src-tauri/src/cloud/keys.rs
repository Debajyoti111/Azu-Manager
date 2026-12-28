//! The two secrets of online sync and what the store holds for them (DESIGN.md §9.3).
//!
//! The *data key* is random, encrypts every batch and stays sealed on each linked device. The
//! person's *sync key* only wraps the data key, so changing it re-encrypts nothing and asks
//! nothing of the other devices. It is shown once and kept nowhere.

use azu_cloud::cloud_sync::Session;
use azu_cloud::crypto::{self, Key};
use azu_cloud::keyslot::{self, MOVED_DEVICE, Publish, SlotBody, Survey};
use azu_cloud::project::Project;
use azu_cloud::{BlobId, CloudError, CloudStore, Kind, is_id};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::{CloudCmdError, replaced};
use crate::{accounts, vault};

/// 16 characters of the recovery key's alphabet: 80 bits. The wrapped key sits in the store,
/// so the code itself has to be too long to guess offline; the expiry only limits casual reuse.
pub(super) const CODE_LEN: usize = 16;
const CODE_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// The alphabet has no `U`, so no code or recovery key can be taken for a sync key.
const SYNC_PREFIX: &str = "SU";
/// 125 bits, the same as a password recovery key.
const SYNC_LEN: usize = 25;
/// Old slots kept to carry along in a move.
const MAX_LEGACY: usize = 8;

/// What a person typed into a "key or code" box.
pub(super) enum Typed {
    Code(Zeroizing<String>),
    SyncKey(Zeroizing<String>),
    /// A password recovery key: opens only a copy made before sync keys.
    Recovery(Zeroizing<String>),
}

pub(super) fn classify(raw: &str) -> Result<Typed, CloudCmdError> {
    let compact: Zeroizing<String> = Zeroizing::new(
        raw.chars()
            .filter(|c| !c.is_whitespace() && *c != '-')
            .map(|c| c.to_ascii_uppercase())
            .collect(),
    );
    if let Some(rest) = compact.strip_prefix(SYNC_PREFIX) {
        return match characters(rest, SYNC_LEN) {
            Some(c) => Ok(Typed::SyncKey(c)),
            None => Err(CloudCmdError::new(
                "wrong_key",
                "A sync key is SU followed by 25 letters and numbers. Check that none is missing.",
            )),
        };
    }
    if let Some(code) = characters(&compact, CODE_LEN) {
        return Ok(Typed::Code(code));
    }
    match accounts::normalised_recovery_key(&compact) {
        Ok(k) => Ok(Typed::Recovery(Zeroizing::new(k))),
        Err(_) => Err(CloudCmdError::new(
            "wrong_key",
            "That is not a sync key (it starts with SU) or an add-device code (16 characters).",
        )),
    }
}

/// `text` as exactly `len` alphabet characters, forgiving the usual look-alikes.
fn characters(text: &str, len: usize) -> Option<Zeroizing<String>> {
    let mut out = Zeroizing::new(String::with_capacity(len));
    for ch in text.chars() {
        let c = match ch.to_ascii_uppercase() {
            ' ' | '-' => continue,
            'O' => '0',
            'I' | 'L' => '1',
            c if c.is_ascii() && CODE_ALPHABET.contains(&(c as u8)) => c,
            _ => return None,
        };
        out.push(c);
    }
    (out.len() == len).then_some(out)
}

pub(super) fn random_characters<const N: usize>() -> Result<Zeroizing<String>, CloudError> {
    Ok(Zeroizing::new(
        crypto::random::<N>()?
            .iter()
            .map(|b| char::from(CODE_ALPHABET[usize::from(b & 31)]))
            .collect(),
    ))
}

pub(super) fn grouped(text: &str, size: usize) -> String {
    text.as_bytes()
        .chunks(size)
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect::<Vec<_>>()
        .join("-")
}

/// A new sync key: as shown to the person, and as used.
pub(super) fn new_sync_key() -> Result<(Zeroizing<String>, Zeroizing<String>), CloudError> {
    let chars = random_characters::<SYNC_LEN>()?;
    let shown = Zeroizing::new(format!("{SYNC_PREFIX}-{}", grouped(&chars, 5)));
    Ok((shown, chars))
}

/// The wrap's associated data ties a slot to its profile, key and purpose.
fn context(profile_id: &str, key_id: &str, sync: bool) -> String {
    let purpose = if sync { "|storage" } else { "" };
    format!("azu-cloud:1|{profile_id}|{key_id}{purpose}")
}

pub(super) fn sync_slot(
    profile_id: &str,
    key_id: &str,
    key: &Key,
    sync_key: &str,
    at: u64,
) -> Result<Vec<u8>, CloudCmdError> {
    let wrapped = vault::wrap(key, &context(profile_id, key_id, true), sync_key)
        .map_err(|_| CloudCmdError::new("internal", "The sync key could not be made."))?;
    serde_json::to_vec(&SlotBody::sync_key(key_id, wrapped, at))
        .map_err(|e| CloudCmdError::new("internal", e.to_string()))
}

fn parse(body: &[u8]) -> Option<SlotBody<vault::Slot>> {
    let s: SlotBody<vault::Slot> = serde_json::from_slice(body).ok()?;
    (s.v == 1 && is_id(&s.key_id)).then_some(s)
}

/// The data key and its id, if `secret` opens this slot.
pub(super) fn open_slot(profile_id: &str, body: &[u8], secret: &str) -> Option<(String, Key)> {
    let s = parse(body)?;
    let context = context(profile_id, &s.key_id, s.is_sync_key());
    let key = vault::unwrap(&s.slot, &context, secret).ok()?;
    Some((s.key_id, key))
}

pub(super) fn key_id_of(body: &[u8]) -> Option<String> {
    parse(body).map(|s| s.key_id)
}

/// Opens a copy with a sync key (only the one in force) or, while it has none, with a
/// password recovery key.
pub(super) fn open_copy(
    profile_id: &str,
    survey: &Survey,
    typed: &Typed,
) -> Result<Option<(String, Key)>, CloudCmdError> {
    Ok(match typed {
        Typed::Code(_) => None,
        Typed::SyncKey(k) => survey
            .in_force()
            .and_then(|(_, body)| open_slot(profile_id, body, k)),
        Typed::Recovery(r) => {
            if survey.in_force().is_some() {
                return Err(CloudCmdError::new(
                    "wrong_key",
                    "This data is locked with a sync key now, not a recovery key. Enter the sync key (it starts with SU), or use a code from a linked device.",
                ));
            }
            survey.legacy().find_map(|b| open_slot(profile_id, b, r))
        }
    })
}

/// The wrapped data key as this device last saw it, so it can go along to another store
/// without the old one and without asking for any secret.
#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
pub(super) struct Slots {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
    #[serde(default)]
    pub slot_seq: u64,
    /// Recovery key slots, while there is no sync key yet.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub legacy: Vec<String>,
    /// A changed sync key, saved by the person and not yet in force in the store.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<PendingSlot>,
    /// "lost" or "changed": the person's key is not the active one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    /// A new data key that the store has not been fully switched to yet. Saved with that key,
    /// before anything changes online, and finished before any exchange.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate: Option<Rotation>,
    /// The person chose to use a store this profile had been moved away from. Saved with the
    /// data key; the notice there is removed at the next check.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub take_over: bool,
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub(super) struct Rotation {
    /// The slot that wraps the new data key.
    pub body: String,
    pub old_key_id: String,
    /// Who had data under the old key. Devices that reconnect later are left alone.
    pub devices: Vec<String>,
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub(super) struct PendingSlot {
    pub body: String,
    pub base: Option<u64>,
}

impl Slots {
    /// What a store being moved to gets.
    pub fn carried(&self) -> Option<Carried> {
        let slot = self
            .pending
            .as_ref()
            .map(|p| &p.body)
            .or(self.rotate.as_ref().map(|r| &r.body))
            .or(self.slot.as_ref())
            .map(|s| s.as_bytes().to_vec());
        let legacy: Vec<_> = self.legacy.iter().map(|s| s.as_bytes().to_vec()).collect();
        (slot.is_some() || !legacy.is_empty()).then_some(Carried { slot, legacy })
    }

    pub fn state(&self) -> &'static str {
        if self.pending.is_some() || self.rotate.is_some() {
            "pending"
        } else if self.slot.is_some() {
            "active"
        } else if !self.legacy.is_empty() {
            "none"
        } else {
            "unknown"
        }
    }

    fn remember(&mut self, survey: &Survey) {
        match survey.in_force() {
            Some((seq, body)) => {
                let body = String::from_utf8_lossy(body).into_owned();
                if self.slot.as_ref().is_some_and(|old| *old != body) {
                    self.notice = Some("changed".into());
                }
                (self.slot, self.slot_seq) = (Some(body), seq);
                self.legacy.clear();
            }
            None => {
                self.slot = None;
                self.slot_seq = 0;
                self.legacy = survey
                    .legacy()
                    .take(MAX_LEGACY)
                    .map(|b| String::from_utf8_lossy(b).into_owned())
                    .collect();
            }
        }
    }
}

#[derive(Clone)]
pub(super) struct Carried {
    pub slot: Option<Vec<u8>>,
    pub legacy: Vec<Vec<u8>>,
}

#[derive(Serialize, Deserialize)]
struct MovedBody {
    v: u32,
    moved: String,
}

fn moved_id(profile_id: &str, seq: u64) -> BlobId {
    BlobId {
        profile_id: profile_id.into(),
        device_id: MOVED_DEVICE.into(),
        kind: Kind::KeySlot,
        seq,
    }
}

/// Leaves word in the old store for the other devices. `to` is `None` for Google Drive.
pub(super) fn leave_moved_notice<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    key: &Key,
    to: Option<&Project>,
    now: u64,
) -> Result<(), CloudCmdError> {
    let plain =
        serde_json::to_vec(&to).map_err(|e| CloudCmdError::new("internal", e.to_string()))?;
    let sealed = crypto::seal(key, &moved_id(s.profile_id, now), &plain)?;
    let body = serde_json::to_vec(&MovedBody {
        v: 2,
        moved: hex::encode(sealed),
    })
    .map_err(|e| CloudCmdError::new("internal", e.to_string()))?;
    s.delete_slots(MOVED_DEVICE, u64::MAX)?;
    s.put_slot(MOVED_DEVICE, now, &body)?;
    Ok(())
}

/// Where the profile went, if a device that holds the data key said so.
fn moved_to(profile_id: &str, survey: &Survey, key: &Key) -> Option<Option<Project>> {
    let (seq, body) = survey.moved()?;
    let body: MovedBody = serde_json::from_slice(body).ok()?;
    let sealed = hex::decode(body.moved).ok()?;
    let plain = crypto::open(key, &moved_id(profile_id, seq), &sealed)?;
    let to: Option<Project> = serde_json::from_slice(&plain).ok()?;
    match to {
        Some(p) => p.checked().ok().map(Some),
        None => Some(None),
    }
}

/// Stops a fresh connect to a store this profile was moved away from: connecting would erase
/// the word left for the other devices and split them.
pub(super) fn refuse_if_moved(
    profile_id: &str,
    survey: &Survey,
    key: &Key,
    here: Option<&Project>,
) -> Result<(), CloudCmdError> {
    let Some(to) = moved_to(profile_id, survey, key) else {
        return Ok(());
    };
    let same = match (&to, here) {
        (Some(a), Some(b)) => a.same_place(b),
        (None, None) => true,
        _ => false,
    };
    if same {
        return Ok(());
    }
    Err(moved(to.as_ref()))
}

fn moved(to: Option<&Project>) -> CloudCmdError {
    let name = to.map_or("Google Drive", Project::name);
    CloudCmdError::new(
        "moved",
        format!(
            "Another device moved this profile to {name}. Connect {name} on this device to keep syncing."
        ),
    )
}

/// What became of the sync key slot `body` that was waiting to go into force.
pub(super) fn outcome(slots: &Slots, body: &str) -> &'static str {
    if slots.pending.is_some() {
        "pending"
    } else if slots.slot.as_deref() == Some(body) {
        "active"
    } else {
        "lost"
    }
}

/// The new data key for an exposed one, under the just made sync key. Changes nothing: the
/// caller saves all three on this device and then lets [`check_copy`] carry it out.
pub(super) fn plan_rotation<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    old_key_id: &str,
    sync_key: &str,
    now: u64,
) -> Result<(String, Key, Rotation), CloudCmdError> {
    let (key_id, key) = (crypto::new_id()?, crypto::new_key()?);
    let body = sync_slot(s.profile_id, &key_id, &key, sync_key, now)?;
    let rotation = Rotation {
        body: String::from_utf8_lossy(&body).into_owned(),
        old_key_id: old_key_id.into(),
        devices: s.device_ids()?,
    };
    Ok((key_id, key, rotation))
}

/// The slot goes in first, then the old data goes. Safe to repeat from any point.
fn finish_rotation<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    key_id: &str,
    slots: &mut Slots,
) -> Result<(), CloudCmdError> {
    let Some(r) = slots.rotate.clone() else {
        return Ok(());
    };
    let survey = Survey::read(s)?;
    if !survey.holds(&r.old_key_id) && !survey.holds(key_id) {
        // Someone else replaced the copy meanwhile.
        slots.rotate = None;
        return Err(replaced());
    }
    if !keyslot::install(s, r.body.as_bytes())? {
        return Err(busy());
    }
    s.wipe_devices(&r.devices)?;
    slots.rotate = None;
    Ok(())
}

/// Run before every exchange: stops if the copy moved or was replaced, puts a changed sync
/// key into force, and remembers the slot. A change that cannot be uploaded stays pending and
/// does not hold up sync. `leaving` is a move reading the old store.
pub(super) fn check_copy<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    key_id: &str,
    key: &Key,
    slots: &mut Slots,
    leaving: bool,
) -> Result<(), CloudCmdError> {
    if slots.take_over {
        s.delete_slots(MOVED_DEVICE, u64::MAX)?;
        slots.take_over = false;
    }
    let mut survey = Survey::read(s)?;
    if !leaving && let Some(to) = moved_to(s.profile_id, &survey, key) {
        return Err(moved(to.as_ref()));
    }
    if slots.rotate.is_some() {
        finish_rotation(s, key_id, slots)?;
        survey = Survey::read(s)?;
    }
    if !survey.holds(key_id) {
        slots.pending = None;
        return Err(if survey.is_empty() {
            deleted()
        } else {
            replaced()
        });
    }
    if let Some(p) = slots.pending.clone() {
        match keyslot::publish(s, key_id, p.body.as_bytes(), p.base) {
            Ok(Publish::Active(seq)) => {
                (slots.slot, slots.slot_seq) = (Some(p.body), seq);
                slots.pending = None;
                slots.legacy.clear();
                return Ok(());
            }
            Ok(Publish::Lost) => {
                slots.pending = None;
                slots.notice = Some("lost".into());
                slots.slot = None;
                survey = Survey::read(s)?;
            }
            Ok(Publish::Replaced) => {
                slots.pending = None;
                return Err(replaced());
            }
            Err(e) => {
                eprintln!("the new sync key is not in force yet: {e}");
                return Ok(());
            }
        }
    }
    slots.remember(&survey);
    Ok(())
}

pub(super) struct Plan<'a> {
    pub username: &'a str,
    pub key_id: String,
    pub key: Key,
    /// A move: what this device holds for the data key.
    pub carried: Option<Carried>,
    /// A sync key that was typed or just made.
    pub sync_key: Option<&'a str>,
    pub remote_exists: bool,
    /// Delete what the store has and put this device's data there instead.
    pub replace: bool,
    pub now: u64,
    /// Leave a "moved" notice in place: it goes once the connect is saved (`take_over`).
    pub keep_moved: bool,
}

fn put_carried<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    carried: &Carried,
) -> Result<(), CloudCmdError> {
    match &carried.slot {
        Some(slot) => {
            if !keyslot::install(s, slot)? {
                return Err(busy());
            }
        }
        None => {
            for body in &carried.legacy {
                s.put_key_slot(&crypto::new_id()?, body)?;
            }
        }
    }
    Ok(())
}

/// The same code as `replaced`: either way this device has stopped and must connect again.
fn deleted() -> CloudCmdError {
    CloudCmdError::new(
        "replaced",
        "The online copy in {remote} was deleted. This device keeps its data and uploads nothing. To sync again, disconnect, then sign in.",
    )
}

fn busy() -> CloudCmdError {
    CloudCmdError::new(
        "not_ready",
        "Another device changed the online copy at the same moment. Try again.",
    )
}

/// Makes the store ready for this device to sync with and returns the data key to use.
pub(super) fn set_up_copy<S: CloudStore + ?Sized>(
    s: &Session<'_, S>,
    plan: Plan<'_>,
) -> Result<(String, Key), CloudCmdError> {
    let (mut key_id, mut key) = (plan.key_id, plan.key);
    if plan.replace {
        // With a typed sync key the data key is new, which is what sends the other devices
        // back to the consent screen. A move keeps the key it brought.
        let slot = match (&plan.carried, plan.sync_key) {
            (Some(_), _) => None,
            (None, Some(sync)) => {
                (key_id, key) = (crypto::new_id()?, crypto::new_key()?);
                Some(sync_slot(s.profile_id, &key_id, &key, sync, plan.now)?)
            }
            (None, None) => {
                return Err(CloudCmdError::new(
                    "not_ready",
                    "Enter your sync key to replace what is online.",
                ));
            }
        };
        if plan.keep_moved {
            s.wipe_but_moved()?;
        } else {
            s.wipe()?;
        }
        s.register(plan.username)?;
        match (slot, &plan.carried) {
            (Some(slot), _) => {
                if !keyslot::install(s, &slot)? {
                    return Err(busy());
                }
            }
            (None, Some(c)) => put_carried(s, c)?,
            (None, None) => return Err(busy()),
        }
    } else if !plan.remote_exists {
        if !Survey::read(s)?.is_empty() {
            return Err(CloudCmdError::new(
                "not_ready",
                "Another device just turned sync on. Try again.",
            ));
        }
        // Data without any key slot is left over from a replace that was cut off: nothing
        // can open it, and it would block every later join.
        s.wipe_data()?;
        s.register(plan.username)?;
        match (&plan.carried, plan.sync_key) {
            (Some(c), None) => put_carried(s, c)?,
            (_, Some(sync)) => {
                let slot = sync_slot(s.profile_id, &key_id, &key, sync, plan.now)?;
                if !keyslot::install(s, &slot)? {
                    return Err(busy());
                }
            }
            (None, None) => {
                return Err(CloudCmdError::new("not_ready", "Make a sync key first."));
            }
        }
    } else if let Some(slot) = plan.carried.as_ref().and_then(|c| c.slot.as_ref()) {
        // Moving back to a store that still has an older sync key for the same data.
        let survey = Survey::read(s)?;
        let older = survey
            .in_force()
            .is_none_or(|(_, have)| keyslot::made_at(have) < keyslot::made_at(slot));
        if older
            && key_id_of(slot).as_deref() == Some(key_id.as_str())
            && survey.holds(&key_id)
            && !keyslot::install(s, slot)?
        {
            return Err(busy());
        }
    }
    if !plan.keep_moved {
        s.delete_slots(MOVED_DEVICE, u64::MAX)?;
    }
    Ok((key_id, key))
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod tests;
