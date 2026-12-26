//! What a profile keeps on disk for online sync, all of it sealed: the one remote, the data
//! key, and the link a Wi-Fi import or sync hands to another device.

use std::path::{Path, PathBuf};

use azu_cloud::crypto::Key;
use azu_cloud::is_id;
use azu_cloud::project::Project;
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use super::keys::Slots;
use super::{ACCOUNT_FILE, CloudCmdError, DRIVE, JOIN_FILE, KEY_FILE, io};
use crate::sync::Seal;

/// The one place this profile syncs with. There is no second slot, so two active remotes
/// cannot be represented.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Remote {
    /// Absent for Google Drive, which is also how files written before projects read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<Project>,
    pub label: String,
    /// The provider's stable id for the person; the address can change.
    pub user_id: String,
    /// Google Drive on Windows. Android asks Play services each time and stores none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    /// A project's refresh token. A separate field, so it is never sent to Google.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<SavedKey>,
}

impl Remote {
    pub fn name(&self) -> &'static str {
        name_of(self.project.as_ref())
    }

    /// The same storage, whatever its key or session.
    pub fn same_place(&self, project: Option<&Project>) -> bool {
        match (&self.project, project) {
            (None, None) => true,
            (Some(a), Some(b)) => a.same_place(b),
            _ => false,
        }
    }
}

pub(super) fn name_of(project: Option<&Project>) -> &'static str {
    project.map_or(DRIVE, Project::name)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SavedKey {
    pub profile_id: String,
    pub key_id: String,
    pub key: KeyHex,
    pub device_id: String,
    /// The account this profile is linked to.
    pub user_id: String,
    pub label: String,
    #[serde(flatten)]
    pub slots: Slots,
}

impl SavedKey {
    pub fn data_key(&self) -> Result<Key, CloudCmdError> {
        parse_key(&self.key).ok_or_else(damaged)
    }
}

pub(super) fn parse_key(hex_key: &str) -> Option<Key> {
    let bytes = Zeroizing::new(hex::decode(hex_key).ok()?);
    Some(Zeroizing::new(<[u8; 32]>::try_from(bytes.as_slice()).ok()?))
}

/// The data key as stored, wiped from memory when dropped.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub(super) struct KeyHex(String);

impl Drop for KeyHex {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl std::ops::Deref for KeyHex {
    type Target = str;
    fn deref(&self) -> &str {
        &self.0
    }
}

impl From<String> for KeyHex {
    fn from(hex: String) -> Self {
        KeyHex(hex)
    }
}

/// What `JOIN_FILE` holds and what travels over Wi-Fi. Never a token.
///
/// For a project, `userId` is left out on purpose: builds that only know Google Drive require
/// it, so they reject the link instead of treating it as Drive's.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Link {
    pub profile_id: String,
    pub key_id: String,
    pub key: KeyHex,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub user_id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<Project>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

impl Link {
    pub fn of(k: &SavedKey, project: Option<&Project>) -> Link {
        let drive = project.is_none();
        Link {
            profile_id: k.profile_id.clone(),
            key_id: k.key_id.clone(),
            key: k.key.clone(),
            user_id: if drive {
                k.user_id.clone()
            } else {
                String::new()
            },
            label: k.label.clone(),
            project: project.cloned(),
            account: (!drive).then(|| k.user_id.clone()),
        }
    }

    /// The id of the account the link is bound to.
    pub fn owner(&self) -> &str {
        self.account.as_deref().unwrap_or(&self.user_id)
    }

    fn valid_for(&self, profile_id: &str) -> bool {
        let owner = self.owner();
        self.profile_id == profile_id
            && is_id(&self.key_id)
            && parse_key(&self.key).is_some()
            && !owner.is_empty()
            && owner.len() <= 128
            && self.label.chars().count() <= 254
            && self
                .project
                .as_ref()
                .is_none_or(|p| p.checked().is_ok_and(|c| c == *p))
    }
}

/// What a person is told about another device's link before it is kept. The project is the
/// place the data would go to; the account name is only what the other device says.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Offer {
    pub provider: &'static str,
    pub project: Option<String>,
    pub account: String,
}

fn damaged() -> CloudCmdError {
    CloudCmdError::new(
        "corrupt",
        "The saved sync sign-in could not be read. Disconnect, then connect again.",
    )
}

pub(super) fn read_sealed<T: for<'de> Deserialize<'de>>(
    path: &Path,
    seal: &impl Seal,
) -> Result<Option<T>, CloudCmdError> {
    let sealed = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io(e)),
    };
    let plain = Zeroizing::new(seal.open(&sealed).map_err(|_| damaged())?);
    serde_json::from_slice(&plain)
        .map(Some)
        .map_err(|_| damaged())
}

pub(super) fn write_sealed<T: Serialize>(
    path: &Path,
    value: &T,
    seal: &impl Seal,
) -> Result<(), CloudCmdError> {
    let plain = Zeroizing::new(serde_json::to_vec(value).map_err(io)?);
    let sealed = seal.seal(&plain).map_err(|_| {
        CloudCmdError::new(
            "unsupported",
            "This device cannot store the sync sign-in safely.",
        )
    })?;
    let tmp = path.with_extension("tmp");
    // On disk before the rename, or a power cut can leave an empty record in its place.
    let mut file = std::fs::File::create(&tmp).map_err(io)?;
    std::io::Write::write_all(&mut file, &sealed).map_err(io)?;
    file.sync_all().map_err(io)?;
    drop(file);
    std::fs::rename(&tmp, path).map_err(io)
}

pub(super) fn remove(path: &Path) -> Result<(), CloudCmdError> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io(e)),
    }
}

/// The open profile's cloud files.
pub(super) struct Files<'a, S: Seal> {
    pub dir: PathBuf,
    pub profile_id: String,
    pub seal: &'a S,
}

impl<S: Seal> Files<'_, S> {
    pub fn remote(&self) -> Result<Option<Remote>, CloudCmdError> {
        read_sealed(&self.dir.join(ACCOUNT_FILE), self.seal)
    }

    pub fn save_remote(&self, remote: &Remote) -> Result<(), CloudCmdError> {
        write_sealed(&self.dir.join(ACCOUNT_FILE), remote, self.seal)
    }

    /// This device's data key for `remote`, once connecting has finished.
    pub fn key(&self, remote: Option<&Remote>) -> Result<Option<SavedKey>, CloudCmdError> {
        let saved = match remote {
            Some(r) if r.key.is_some() => r.key.clone(),
            Some(r) if r.project.is_some() => None,
            _ => read_sealed::<SavedKey>(&self.dir.join(KEY_FILE), self.seal)?,
        };
        Ok(saved.filter(|k| {
            k.profile_id == self.profile_id && is_id(&k.device_id) && parse_key(&k.key).is_some()
        }))
    }

    /// Saves the data key where this remote keeps it. Reads the remote afresh, so a session
    /// renewed during the current request is not put back.
    pub fn save_key(&self, key: &SavedKey) -> Result<(), CloudCmdError> {
        match self.remote()? {
            Some(mut r) if r.project.is_some() || r.key.is_some() => {
                r.key = Some(key.clone());
                self.save_remote(&r)
            }
            _ => write_sealed(&self.dir.join(KEY_FILE), key, self.seal),
        }
    }

    /// Makes `new` the only remote. The rename inside `save_remote` is the switch; what is
    /// removed afterwards is no longer read.
    pub fn switch_to(&self, new: &Remote) -> Result<(), CloudCmdError> {
        self.save_remote(new)?;
        if new.project.is_some() {
            remove(&self.dir.join(KEY_FILE))?;
        }
        remove(&self.dir.join(JOIN_FILE))
    }

    pub fn join(&self) -> Result<Option<Link>, CloudCmdError> {
        Ok(read_sealed::<Link>(&self.dir.join(JOIN_FILE), self.seal)?
            .filter(|l| l.profile_id == self.profile_id))
    }

    pub fn drop_join(&self) -> Result<(), CloudCmdError> {
        remove(&self.dir.join(JOIN_FILE))
    }

    pub fn forget(&self) -> Result<(), CloudCmdError> {
        remove(&self.dir.join(KEY_FILE))?;
        remove(&self.dir.join(JOIN_FILE))?;
        remove(&self.dir.join(ACCOUNT_FILE))
    }

    /// What this device can tell another one about its online sync.
    pub fn link(&self) -> Result<Option<Link>, CloudCmdError> {
        let remote = self.remote()?;
        if let Some(k) = self.key(remote.as_ref())? {
            let project = remote.as_ref().and_then(|r| r.project.as_ref());
            return Ok(Some(Link::of(&k, project)));
        }
        self.join()
    }

    /// The link in a frame, if this device may keep it: its own data key, or a different
    /// link, is never replaced.
    fn checked_link(&self, frame: &[u8]) -> Result<Option<Link>, String> {
        let frame: Option<Link> =
            serde_json::from_slice(frame).map_err(|_| "unreadable sync link".to_owned())?;
        let Some(link) = frame else {
            return Ok(None);
        };
        if !link.valid_for(&self.profile_id) {
            return Err("the sync link does not belong to this profile".into());
        }
        let said = |e: CloudCmdError| e.message;
        let remote = self.remote().map_err(said)?;
        if self.key(remote.as_ref()).map_err(said)?.is_some() {
            return Err("this device already has online sync set up".into());
        }
        match self.join().map_err(said)? {
            Some(have) if have != link => {
                Err("this device already has a different sync link".into())
            }
            _ => Ok(Some(link)),
        }
    }

    /// What a link from another device points at, without keeping it.
    pub fn offer(&self, frame: &[u8]) -> Result<Option<Offer>, String> {
        Ok(self.checked_link(frame)?.map(|l| Offer {
            provider: name_of(l.project.as_ref()),
            project: l.project.as_ref().map(|p| match p {
                Project::Supabase { url, .. } => url.clone(),
                Project::Firebase { project_id, .. } => project_id.clone(),
            }),
            account: l.label,
        }))
    }

    /// Keeps a link from another device, after this device's person agreed to it.
    pub fn accept(&self, frame: &[u8]) -> Result<(), String> {
        match self.checked_link(frame)? {
            None => Ok(()),
            Some(link) => {
                write_sealed(&self.dir.join(JOIN_FILE), &link, self.seal).map_err(|e| e.message)
            }
        }
    }
}

#[cfg(test)]
#[path = "record_tests.rs"]
mod tests;
