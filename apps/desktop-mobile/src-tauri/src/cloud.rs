//! Cloud sync commands (DESIGN.md §9.3). Sign-in, tokens, the sync key, encryption and the
//! network all stay here; the webview gets narrow commands that move plaintext batches and
//! state. Secrets on disk are sealed with the same `Seal` as the Wi-Fi device key, in the open
//! profile's own folder.
//!
//! Every Drive read or write first needs a saved sign-in, and checks that the token belongs
//! to the Google account the profile is linked to. A device that got the sync key over Wi-Fi
//! holds it in `JOIN_FILE` and does nothing with Drive until it has signed in itself.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use azu_cloud::cloud_sync::{Retry, Session};
use azu_cloud::crypto::{self, Key};
use azu_cloud::drive::{Account, DriveStore, TokenSource};
use azu_cloud::{Cancel, CloudError, CloudStore, is_id};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};
use zeroize::Zeroizing;

use crate::sync::{Seal, Sealer};
use crate::{accounts, now_ms, vault};

/// The signed-in account (and on Windows its refresh token), sealed.
pub(crate) const ACCOUNT_FILE: &str = "cloud-account.sealed";
/// The sync key and this device's id in the store, sealed. Exists once connecting finished.
pub(crate) const KEY_FILE: &str = "cloud-sync.sealed";

/// The sync key and linked account a Wi-Fi import brought along, sealed. Replaced by
/// `KEY_FILE` once this device has signed in and connected.
pub(crate) const JOIN_FILE: &str = "cloud-join.sealed";

/// How long an "Add a device" code works.
const CODE_TTL_MS: u64 = 10 * 60 * 1000;
/// 16 characters of the recovery key's alphabet: 80 bits. The wrapped key sits in Drive, so
/// the code itself has to be too long to guess offline; the expiry only limits casual reuse.
const CODE_LEN: usize = 16;
const CODE_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// How long an unlocked key waits for the person's choice on the consent screen.
const PENDING_TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Serialize)]
pub struct CloudCmdError {
    code: &'static str,
    message: String,
}

impl CloudCmdError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        CloudCmdError {
            code,
            message: message.into(),
        }
    }
}

impl From<CloudError> for CloudCmdError {
    fn from(e: CloudError) -> Self {
        let message = match &e {
            CloudError::Offline => "No internet connection. Sync will try again.".into(),
            CloudError::Unauthorized => "Sign in to Google again to keep syncing.".into(),
            CloudError::Quota => {
                "Your Google Drive is full. Free some space, then sync again.".into()
            }
            CloudError::RateLimited {
                retry_after: Some(d),
            } => format!(
                "Google Drive is busy. Try again in {} min.",
                d.as_secs().div_ceil(60).max(1)
            ),
            CloudError::RateLimited { retry_after: None } => {
                "Google Drive is busy. Try again in a while.".into()
            }
            other => other.to_string(),
        };
        CloudCmdError::new(e.code(), message)
    }
}

impl From<accounts::AccountError> for CloudCmdError {
    fn from(e: accounts::AccountError) -> Self {
        CloudCmdError::new(e.code(), e.message())
    }
}

fn io(e: impl std::fmt::Display) -> CloudCmdError {
    CloudCmdError::new("io", e.to_string())
}

fn replaced() -> CloudCmdError {
    CloudCmdError::new(
        "replaced",
        "The data in Google Drive was replaced from another device. Connect again to choose what to keep.",
    )
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedAccount {
    label: String,
    /// Drive's stable id for the person; the address can change.
    user_id: String,
    /// Windows only. Android asks Play services for a token each time and stores none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedKey {
    profile_id: String,
    key_id: String,
    key: String,
    device_id: String,
    /// The Google account this profile is linked to.
    user_id: String,
    label: String,
}

/// What `JOIN_FILE` holds, and what travels in a Wi-Fi import.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Link {
    profile_id: String,
    key_id: String,
    key: String,
    user_id: String,
    label: String,
}

struct SyncKey {
    key_id: String,
    key: Key,
    device_id: String,
}

fn parse_key(hex_key: &str) -> Option<Key> {
    let bytes = Zeroizing::new(hex::decode(hex_key).ok()?);
    Some(Zeroizing::new(<[u8; 32]>::try_from(bytes.as_slice()).ok()?))
}

/// The body of a `keyslot` blob: the sync key wrapped under a recovery key.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeySlotBody {
    v: u32,
    key_id: String,
    slot: vault::Slot,
}

/// The wrap's associated data ties a slot to its profile as well as to its key.
fn wrap_context(profile_id: &str, key_id: &str) -> String {
    format!("azu-cloud:1|{profile_id}|{key_id}")
}

fn new_slot(
    profile_id: &str,
    key_id: &str,
    key: &Key,
    recovery: &str,
) -> Result<Vec<u8>, CloudCmdError> {
    let slot = vault::wrap(key, &wrap_context(profile_id, key_id), recovery)
        .map_err(|_| CloudCmdError::new("internal", "The sync key could not be protected."))?;
    serde_json::to_vec(&KeySlotBody {
        v: 1,
        key_id: key_id.into(),
        slot,
    })
    .map_err(io)
}

fn parse_slot(body: &[u8]) -> Option<KeySlotBody> {
    let s: KeySlotBody = serde_json::from_slice(body).ok()?;
    (s.v == 1 && is_id(&s.key_id)).then_some(s)
}

/// The first slot the recovery key opens, with its key id.
fn open_slots(profile_id: &str, bodies: &[Vec<u8>], recovery: &str) -> Option<(String, Key)> {
    bodies.iter().filter_map(|b| parse_slot(b)).find_map(|s| {
        let key = vault::unwrap(&s.slot, &wrap_context(profile_id, &s.key_id), recovery).ok()?;
        Some((s.key_id, key))
    })
}

/// The body of an `invite` blob: the sync key wrapped under an "Add a device" code.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InviteBody {
    v: u32,
    key_id: String,
    slot: vault::Slot,
}

/// The expiry is part of the wrap's associated data, so it cannot be moved later.
fn invite_context(profile_id: &str, key_id: &str, expires_ms: u64) -> String {
    format!("azu-cloud:1|{profile_id}|{key_id}|invite|{expires_ms}")
}

fn new_code() -> Result<Zeroizing<String>, CloudError> {
    Ok(Zeroizing::new(
        crypto::random::<CODE_LEN>()?
            .iter()
            .map(|b| char::from(CODE_ALPHABET[usize::from(b & 31)]))
            .collect(),
    ))
}

/// A typed "Add a device" code, or `None` when the text is not shaped like one.
fn normalised_code(raw: &str) -> Option<Zeroizing<String>> {
    let mut out = Zeroizing::new(String::with_capacity(CODE_LEN));
    for ch in raw.chars() {
        let c = match ch.to_ascii_uppercase() {
            ' ' | '-' => continue,
            'O' => '0',
            'I' | 'L' => '1',
            c if c.is_ascii() && CODE_ALPHABET.contains(&(c as u8)) => c,
            _ => return None,
        };
        out.push(c);
    }
    (out.len() == CODE_LEN).then_some(out)
}

fn new_invite(
    profile_id: &str,
    key_id: &str,
    key: &Key,
    code: &str,
    expires_ms: u64,
) -> Result<Vec<u8>, CloudCmdError> {
    let slot = vault::wrap(key, &invite_context(profile_id, key_id, expires_ms), code)
        .map_err(|_| CloudCmdError::new("internal", "The code could not be made."))?;
    serde_json::to_vec(&InviteBody {
        v: 1,
        key_id: key_id.into(),
        slot,
    })
    .map_err(io)
}

fn open_invite(
    profile_id: &str,
    body: &[u8],
    expires_ms: u64,
    code: &str,
) -> Option<(String, Key)> {
    let i: InviteBody = serde_json::from_slice(body).ok()?;
    if i.v != 1 || !is_id(&i.key_id) {
        return None;
    }
    let context = invite_context(profile_id, &i.key_id, expires_ms);
    let key = vault::unwrap(&i.slot, &context, code).ok()?;
    Some((i.key_id, key))
}

/// A key unlocked (or made) for a connect that has not been confirmed yet.
struct Pending {
    /// The profile id in the store. Differs from the local one when this device found the
    /// profile by its username; `cloud_activate` then adopts it.
    profile_id: String,
    key_id: String,
    key: Key,
    /// Present only when a recovery key was typed: it is what a replaced copy is wrapped under.
    recovery: Option<Zeroizing<String>>,
    remote_exists: bool,
    /// The invite that unlocked this, to delete once it has been used.
    invite: Option<(String, u64)>,
    made: Instant,
}

#[derive(Default)]
struct Inner {
    /// The open account this state belongs to; anything kept for another one is dropped.
    account_id: String,
    cancel: Cancel,
    access: Option<(Zeroizing<String>, Instant)>,
    pending: Option<Pending>,
}

#[derive(Default)]
pub struct CloudState {
    inner: Mutex<Inner>,
    /// One cloud operation at a time: a push must not run beside an activate or a wipe.
    op: Mutex<()>,
}

impl CloudState {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn for_account(&self, id: &str) -> MutexGuard<'_, Inner> {
        let mut s = self.lock();
        if s.account_id != id {
            s.cancel.cancel();
            *s = Inner {
                account_id: id.to_owned(),
                ..Inner::default()
            };
        }
        s
    }
}

fn read_sealed<T: for<'de> Deserialize<'de>>(
    path: &Path,
    seal: &impl Seal,
) -> Result<Option<T>, CloudCmdError> {
    let sealed = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(io(e)),
    };
    let damaged = || {
        CloudCmdError::new(
            "corrupt",
            "The saved sync sign-in could not be read. Disconnect, then connect again.",
        )
    };
    let plain = Zeroizing::new(seal.open(&sealed).map_err(|_| damaged())?);
    serde_json::from_slice(&plain)
        .map(Some)
        .map_err(|_| damaged())
}

fn write_sealed<T: Serialize>(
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
    std::fs::write(&tmp, sealed).map_err(io)?;
    std::fs::rename(&tmp, path).map_err(io)
}

fn remove(path: &Path) -> Result<(), CloudCmdError> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io(e)),
    }
}

fn load_key<R: Runtime>(
    app: &AppHandle<R>,
    p: &accounts::CloudProfile,
) -> Result<Option<(SyncKey, SavedKey)>, CloudCmdError> {
    let Some(saved) = read_sealed::<SavedKey>(&p.dir.join(KEY_FILE), &Sealer(app))? else {
        return Ok(None);
    };
    match parse_key(&saved.key) {
        Some(key) if saved.profile_id == p.profile_id && is_id(&saved.device_id) => Ok(Some((
            SyncKey {
                key_id: saved.key_id.clone(),
                key,
                device_id: saved.device_id.clone(),
            },
            saved,
        ))),
        _ => Ok(None),
    }
}

fn load_join<R: Runtime>(
    app: &AppHandle<R>,
    p: &accounts::CloudProfile,
) -> Result<Option<Link>, CloudCmdError> {
    Ok(read_sealed::<Link>(&p.dir.join(JOIN_FILE), &Sealer(app))?
        .filter(|l| l.profile_id == p.profile_id))
}

/// The Google account this profile is bound to, if it is bound to one: id and address.
fn linked<R: Runtime>(
    app: &AppHandle<R>,
    p: &accounts::CloudProfile,
) -> Result<Option<(String, String)>, CloudCmdError> {
    if let Some((_, saved)) = load_key(app, p)? {
        return Ok(Some((saved.user_id, saved.label)));
    }
    Ok(load_join(app, p)?.map(|l| (l.user_id, l.label)))
}

fn check_account(linked_to: Option<&(String, String)>, who: &Account) -> Result<(), CloudCmdError> {
    match linked_to {
        Some((id, label)) if *id != who.id => Err(CloudCmdError::new(
            "wrong_account",
            format!("This profile syncs with {label}. Try again and pick that Google account."),
        )),
        _ => Ok(()),
    }
}

/// What a Wi-Fi import sends along so the new device can join this profile's sync. `null`
/// when the open profile has no sync key. Never contains a token.
pub(crate) fn link_for_copy<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<u8>, String> {
    let link = (|| -> Result<Option<Link>, CloudCmdError> {
        let p = accounts::cloud_profile(app)?;
        if let Some((_, k)) = load_key(app, &p)? {
            return Ok(Some(Link {
                profile_id: k.profile_id,
                key_id: k.key_id,
                key: k.key,
                user_id: k.user_id,
                label: k.label,
            }));
        }
        load_join(app, &p)
    })()
    .map_err(|e| e.message)?;
    serde_json::to_vec(&link).map_err(|e| e.to_string())
}

/// Keeps what `link_for_copy` produced on the other device, for the profile just imported.
pub(crate) fn accept_link<R: Runtime>(app: &AppHandle<R>, frame: &[u8]) -> Result<(), String> {
    let frame: Option<Link> =
        serde_json::from_slice(frame).map_err(|_| "unreadable sync link".to_owned())?;
    let Some(link) = frame else {
        return Ok(());
    };
    let p = accounts::cloud_profile(app).map_err(|e| e.message().to_owned())?;
    let valid = link.profile_id == p.profile_id
        && is_id(&link.key_id)
        && parse_key(&link.key).is_some()
        && !link.user_id.is_empty()
        && link.user_id.len() <= 128
        && link.label.chars().count() <= 254;
    if !valid {
        return Err("the sync link does not belong to this profile".into());
    }
    write_sealed(&p.dir.join(JOIN_FILE), &link, &Sealer(app)).map_err(|e| e.message)
}

fn ready_key<R: Runtime>(
    app: &AppHandle<R>,
    p: &accounts::CloudProfile,
) -> Result<SyncKey, CloudCmdError> {
    load_key(app, p)?
        .map(|(k, _)| k)
        .ok_or_else(|| CloudCmdError::new("not_ready", "Connect sync first."))
}

// ---- the platform edge: where Google tokens come from ----

#[cfg(windows)]
mod provider {
    use super::*;
    use azu_cloud::oauth::{Client, SIGN_IN_TIMEOUT};

    fn client() -> Option<Client> {
        match (
            option_env!("AZU_GOOGLE_DESKTOP_CLIENT_ID"),
            option_env!("AZU_GOOGLE_DESKTOP_CLIENT_SECRET"),
        ) {
            (Some(id), Some(secret)) if !id.is_empty() && !secret.is_empty() => {
                Some(Client::google(id, secret))
            }
            _ => None,
        }
    }

    pub fn available() -> bool {
        client().is_some()
    }

    fn open_browser(url: &str) -> Result<(), CloudError> {
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        use windows::core::{PCWSTR, w};
        let wide: Vec<u16> = url.encode_utf16().chain(Some(0)).collect();
        // SAFETY: every pointer is null or a NUL-terminated string that outlives the call. The
        // URL is built by `oauth::Client` from constants and percent-encoded values.
        let r = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(wide.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        // ShellExecute reports success as a value above 32.
        if r.0 as isize > 32 {
            Ok(())
        } else {
            Err(CloudError::Protocol("could not open the browser".into()))
        }
    }

    /// Signs in and returns what to save, plus the first access token.
    pub fn sign_in<R: Runtime>(
        _app: &AppHandle<R>,
        hint: Option<&str>,
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        let client = client().ok_or(CloudError::Unauthorized)?;
        let t = client.sign_in(hint, open_browser, cancel, SIGN_IN_TIMEOUT)?;
        Ok((t.refresh, t.access))
    }

    pub struct Tokens<R: Runtime> {
        pub app: AppHandle<R>,
        pub account_id: String,
        pub dir: PathBuf,
    }

    impl<R: Runtime> TokenSource for Tokens<R> {
        fn token(&self, cancel: &Cancel) -> Result<String, CloudError> {
            let state = self.app.state::<CloudState>();
            if let Some((token, until)) = &state.for_account(&self.account_id).access
                && Instant::now() < *until
            {
                return Ok(token.to_string());
            }
            cancel.check()?;
            let saved =
                read_sealed::<SavedAccount>(&self.dir.join(ACCOUNT_FILE), &Sealer(&self.app))
                    .ok()
                    .flatten();
            let refresh = saved
                .and_then(|s| s.refresh_token)
                .map(Zeroizing::new)
                .ok_or(CloudError::Unauthorized)?;
            let t = client()
                .ok_or(CloudError::Unauthorized)?
                .refresh(&refresh)?;
            let until = Instant::now() + t.expires_in.saturating_sub(Duration::from_secs(60));
            state.for_account(&self.account_id).access =
                Some((Zeroizing::new(t.access.clone()), until));
            Ok(t.access)
        }

        fn rejected(&self, _token: &str) {
            let state = self.app.state::<CloudState>();
            state.for_account(&self.account_id).access = None;
        }
    }
}

#[cfg(target_os = "android")]
mod provider {
    use super::*;
    use tauri_plugin_azu_native::AzuNativeExt;

    /// An Android OAuth client is matched by package name and signing key, so the id itself is
    /// not used at run time. Setting it at build time is what turns Drive sync on.
    pub fn available() -> bool {
        option_env!("AZU_GOOGLE_ANDROID_CLIENT_ID").is_some_and(|id| !id.is_empty())
    }

    fn token_error(code: &str) -> CloudError {
        match code {
            "offline" => CloudError::Offline,
            "timeout" => CloudError::Timeout,
            "cancelled" => CloudError::Cancelled,
            _ => CloudError::Unauthorized,
        }
    }

    pub fn sign_in<R: Runtime>(
        app: &AppHandle<R>,
        hint: Option<&str>,
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        let token = app
            .azu_native()
            .drive_token(true, hint)
            .map_err(|code| token_error(&code))?;
        cancel.check()?;
        Ok((None, token))
    }

    pub struct Tokens<R: Runtime> {
        pub app: AppHandle<R>,
        #[allow(dead_code)]
        pub account_id: String,
        pub dir: PathBuf,
    }

    impl<R: Runtime> TokenSource for Tokens<R> {
        fn token(&self, cancel: &Cancel) -> Result<String, CloudError> {
            cancel.check()?;
            // Play services can hold grants for several accounts: ask for this profile's.
            let saved =
                read_sealed::<SavedAccount>(&self.dir.join(ACCOUNT_FILE), &Sealer(&self.app))
                    .ok()
                    .flatten()
                    .ok_or(CloudError::Unauthorized)?;
            self.app
                .azu_native()
                .drive_token(false, Some(&saved.label))
                .map_err(|code| token_error(&code))
        }

        fn rejected(&self, token: &str) {
            self.app.azu_native().drive_clear_token(token);
        }
    }
}

#[cfg(not(any(windows, target_os = "android")))]
mod provider {
    use super::*;

    pub fn available() -> bool {
        false
    }

    pub fn sign_in<R: Runtime>(
        _app: &AppHandle<R>,
        _hint: Option<&str>,
        _cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        Err(CloudError::Unauthorized)
    }

    #[allow(dead_code)]
    pub struct Tokens<R: Runtime> {
        pub app: AppHandle<R>,
        pub account_id: String,
        pub dir: PathBuf,
    }

    impl<R: Runtime> TokenSource for Tokens<R> {
        fn token(&self, _: &Cancel) -> Result<String, CloudError> {
            Err(CloudError::Unauthorized)
        }
        fn rejected(&self, _: &str) {}
    }
}

/// The open profile's store, only for a signed-in profile whose token still belongs to the
/// linked Google account. Other backends will be chosen here.
fn store_for<R: Runtime>(
    app: &AppHandle<R>,
    p: &accounts::CloudProfile,
    cancel: &Cancel,
) -> Result<Box<dyn CloudStore>, CloudCmdError> {
    let saved = read_sealed::<SavedAccount>(&p.dir.join(ACCOUNT_FILE), &Sealer(app))?
        .ok_or(CloudError::Unauthorized)?;
    let store = DriveStore::new(provider::Tokens {
        app: app.clone(),
        account_id: p.account_id.clone(),
        dir: p.dir.clone(),
    });
    let who = store.account(cancel)?;
    let bound = linked(app, p)?.unwrap_or((saved.user_id, saved.label));
    check_account(Some(&bound), &who)?;
    Ok(Box::new(store))
}

/// Runs one cloud operation off the async workers, alone, with the open profile.
async fn operation<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    f: impl FnOnce(&AppHandle<R>, &accounts::CloudProfile, &Cancel) -> Result<T, CloudCmdError>
    + Send
    + 'static,
) -> Result<T, CloudCmdError> {
    tauri::async_runtime::spawn_blocking(move || {
        let profile = accounts::cloud_profile(&app)?;
        let state = app.state::<CloudState>();
        let cancel = state.for_account(&profile.account_id).cancel.clone();
        let _op = state.op.lock().unwrap_or_else(|p| p.into_inner());
        cancel.check()?;
        f(&app, &profile, &cancel)
    })
    .await
    .map_err(|e| CloudCmdError::new("internal", e.to_string()))?
}

fn session<'a>(
    store: &'a (dyn CloudStore + 'static),
    profile_id: &'a str,
    cancel: &'a Cancel,
    retry: &'a Retry,
) -> Session<'a, dyn CloudStore> {
    Session {
        store,
        profile_id,
        cancel,
        retry,
    }
}

fn slot_bodies(s: &Session<'_, dyn CloudStore>) -> Result<Vec<Vec<u8>>, CloudError> {
    Ok(s.key_slots()?.into_iter().map(|slot| slot.body).collect())
}

/// Fails once another device has replaced the cloud copy (and with it the sync key).
fn check_not_replaced(s: &Session<'_, dyn CloudStore>, key_id: &str) -> Result<(), CloudCmdError> {
    let bodies = slot_bodies(s)?;
    if bodies
        .iter()
        .any(|b| parse_slot(b).is_some_and(|slot| slot.key_id == key_id))
    {
        Ok(())
    } else {
        Err(replaced())
    }
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum CloudStatus {
    Unavailable,
    Disconnected,
    /// The sync key came over Wi-Fi; this device has not signed in to Google itself yet.
    SigninNeeded {
        account: String,
    },
    Connected {
        account: String,
        /// The sync key is already here, so no code or recovery key is needed.
        joined: bool,
    },
    Ready {
        account: String,
        #[serde(rename = "deviceId")]
        device_id: String,
    },
}

#[tauri::command]
pub async fn cloud_status<R: Runtime>(app: AppHandle<R>) -> Result<CloudStatus, CloudCmdError> {
    // Not an `operation`: Settings must get an answer while a long sync is running.
    tauri::async_runtime::spawn_blocking(move || {
        if !provider::available() {
            return Ok(CloudStatus::Unavailable);
        }
        let p = accounts::cloud_profile(&app)?;
        let join = load_join(&app, &p)?;
        let Some(saved) = read_sealed::<SavedAccount>(&p.dir.join(ACCOUNT_FILE), &Sealer(&app))?
        else {
            return Ok(match join {
                Some(l) => CloudStatus::SigninNeeded { account: l.label },
                None => CloudStatus::Disconnected,
            });
        };
        Ok(match load_key(&app, &p)? {
            Some((k, _)) => CloudStatus::Ready {
                account: saved.label,
                device_id: k.device_id,
            },
            None => CloudStatus::Connected {
                account: saved.label,
                joined: join.is_some(),
            },
        })
    })
    .await
    .map_err(|e| CloudCmdError::new("internal", e.to_string()))?
}

/// Signs in to Google. Nothing is uploaded or changed by this, and nothing is saved unless
/// the account is the one the profile is already linked to (when it is linked at all).
#[tauri::command]
pub async fn cloud_connect<R: Runtime>(app: AppHandle<R>) -> Result<(), CloudCmdError> {
    operation(app, |app, p, cancel| {
        if !provider::available() {
            return Err(CloudCmdError::new(
                "unsupported",
                "Google Drive sync is not set up in this build of Questline.",
            ));
        }
        let bound = linked(app, p)?;
        let hint = bound.as_ref().map(|(_, label)| label.as_str());
        let (refresh_token, access) = provider::sign_in(app, hint, cancel)?;
        let who = DriveStore::new(FixedToken(access)).account(cancel)?;
        check_account(bound.as_ref(), &who)?;
        cancel.check()?;
        app.state::<CloudState>().for_account(&p.account_id).access = None;
        write_sealed(
            &p.dir.join(ACCOUNT_FILE),
            &SavedAccount {
                label: who.email,
                user_id: who.id,
                refresh_token,
            },
            &Sealer(app),
        )
    })
    .await
}

struct FixedToken(String);

impl TokenSource for FixedToken {
    fn token(&self, _: &Cancel) -> Result<String, CloudError> {
        Ok(self.0.clone())
    }
    fn rejected(&self, _: &str) {}
}

/// Stops the sign-in or sync that is running.
#[tauri::command]
pub fn cloud_cancel(state: tauri::State<'_, CloudState>) {
    let mut s = state.lock();
    s.cancel.cancel();
    s.cancel = Cancel::default();
}

/// Whether Drive already holds data for this profile or for a profile with this username.
/// Decides what Settings asks for: a code or recovery key to join, or a key to start with.
#[tauri::command]
pub async fn cloud_lookup<R: Runtime>(app: AppHandle<R>) -> Result<bool, CloudCmdError> {
    operation(app, |app, p, cancel| {
        let store = store_for(app, p, cancel)?;
        let retry = Retry::default();
        let own = session(&*store, &p.profile_id, cancel, &retry);
        Ok(!own.key_slots()?.is_empty() || !own.profiles_named(&p.username)?.is_empty())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unlocked {
    /// "Keep this device's data" wraps a new key under the recovery key, so it needs one.
    can_replace: bool,
}

/// Finds the sync key for a connect: from a Wi-Fi import (`secret` is absent), with an "Add a
/// device" code, or with a recovery key. When Drive has nothing for this profile yet, a
/// recovery key prepares a new key. Nothing is stored or uploaded until `cloud_activate`.
#[tauri::command]
pub async fn cloud_unlock<R: Runtime>(
    app: AppHandle<R>,
    secret: Option<String>,
) -> Result<Unlocked, CloudCmdError> {
    let secret = secret.map(Zeroizing::new);
    operation(app, move |app, p, cancel| {
        p.require_sync_allowed()?;
        let store = store_for(app, p, cancel)?;
        let retry = Retry::default();
        let own = session(&*store, &p.profile_id, cancel, &retry);
        let pending = match &secret {
            None => {
                let link = load_join(app, p)?.ok_or_else(expired)?;
                let key = parse_key(&link.key).ok_or_else(expired)?;
                check_not_replaced(&own, &link.key_id)?;
                Pending {
                    profile_id: link.profile_id,
                    key_id: link.key_id,
                    key,
                    recovery: None,
                    remote_exists: true,
                    invite: None,
                    made: Instant::now(),
                }
            }
            Some(typed) => unlock_with(app, p, &own, cancel, typed)?,
        };
        let can_replace = pending.recovery.is_some();
        app.state::<CloudState>().for_account(&p.account_id).pending = Some(pending);
        Ok(Unlocked { can_replace })
    })
    .await
}

fn unlock_with<R: Runtime>(
    app: &AppHandle<R>,
    p: &accounts::CloudProfile,
    own: &Session<'_, dyn CloudStore>,
    cancel: &Cancel,
    typed: &str,
) -> Result<Pending, CloudCmdError> {
    let mut candidates = vec![p.profile_id.clone()];
    candidates.extend(own.profiles_named(&p.username)?);
    let code = normalised_code(typed);
    let recovery = match &code {
        Some(_) => None,
        None => Some(Zeroizing::new(accounts::normalised_recovery_key(typed)?)),
    };
    let mut any_data = false;
    for profile_id in candidates {
        let s = Session {
            store: own.store,
            profile_id: &profile_id,
            cancel,
            retry: own.retry,
        };
        let bodies = slot_bodies(&s)?;
        if bodies.is_empty() {
            continue;
        }
        any_data = true;
        let found = if let Some(code) = &code {
            s.invites(now_ms().max(0) as u64)?
                .into_iter()
                .find_map(|i| {
                    let (key_id, key) = open_invite(&profile_id, &i.body, i.seq, code)?;
                    Some((key_id, key, Some((i.device_id, i.seq))))
                })
        } else {
            recovery
                .as_ref()
                .and_then(|r| open_slots(&profile_id, &bodies, r))
                .map(|(key_id, key)| (key_id, key, None))
        };
        if let Some((key_id, key, invite)) = found {
            return Ok(Pending {
                profile_id,
                key_id,
                key,
                recovery,
                remote_exists: true,
                invite,
                made: Instant::now(),
            });
        }
    }
    match (any_data, recovery) {
        (false, Some(recovery)) => {
            // The first device to connect wraps the new key under its own recovery key.
            accounts::verify_recovery_key(app, &recovery)?;
            Ok(Pending {
                profile_id: p.profile_id.clone(),
                key_id: crypto::new_id()?,
                key: crypto::new_key()?,
                recovery: Some(recovery),
                remote_exists: false,
                invite: None,
                made: Instant::now(),
            })
        }
        (false, None) => Err(CloudCmdError::new(
            "wrong_key",
            "There is nothing in Google Drive for this profile yet. Enter your recovery key instead.",
        )),
        (true, None) => Err(CloudCmdError::new(
            "wrong_key",
            "That code does not work or has expired. Make a new one on your other device.",
        )),
        (true, Some(_)) => Err(CloudCmdError::new(
            "wrong_key",
            "That recovery key does not open your data in Google Drive. Use a code from your other device, or the recovery key of the device that turned sync on.",
        )),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCode {
    code: String,
    expires_at_ms: u64,
}

/// Makes an "Add a device" code, after the profile's password. The sync key is stored in Drive
/// wrapped under the code; the code is shown once and kept nowhere.
#[tauri::command]
pub async fn cloud_add_device_code<R: Runtime>(
    app: AppHandle<R>,
    password: String,
) -> Result<DeviceCode, CloudCmdError> {
    let password = Zeroizing::new(password);
    operation(app, move |app, p, cancel| {
        accounts::sync_identity(app, &password)?;
        let k = ready_key(app, p)?;
        let store = store_for(app, p, cancel)?;
        let retry = Retry::default();
        let s = session(&*store, &p.profile_id, cancel, &retry);
        check_not_replaced(&s, &k.key_id)?;
        let now = now_ms().max(0) as u64;
        s.delete_invites(&k.device_id, now)?;
        let expires_at_ms = now + CODE_TTL_MS;
        let code = new_code()?;
        s.put_invite(
            &k.device_id,
            expires_at_ms,
            &new_invite(&p.profile_id, &k.key_id, &k.key, &code, expires_at_ms)?,
        )?;
        let grouped = code
            .as_bytes()
            .chunks(4)
            .map(|c| String::from_utf8_lossy(c).into_owned())
            .collect::<Vec<_>>()
            .join("-");
        Ok(DeviceCode {
            code: grouped,
            expires_at_ms,
        })
    })
    .await
}

fn expired() -> CloudCmdError {
    CloudCmdError::new("not_ready", "Enter the recovery key again.")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PulledBatch {
    device_id: String,
    seq: u64,
    payload: String,
}

#[derive(Serialize)]
pub struct PullResult {
    batches: Vec<PulledBatch>,
    problems: usize,
}

/// Other devices' batches after `cursors`, decrypted and verified. During a connect (a key is
/// unlocked but not confirmed) this reads everything, for the consent screen.
#[tauri::command]
pub async fn cloud_pull<R: Runtime>(
    app: AppHandle<R>,
    cursors: HashMap<String, u64>,
) -> Result<PullResult, CloudCmdError> {
    operation(app, move |app, p, cancel| {
        let store = store_for(app, p, cancel)?;
        let retry = Retry::default();
        let pending = app
            .state::<CloudState>()
            .for_account(&p.account_id)
            .pending
            .as_ref()
            .filter(|x| x.made.elapsed() < PENDING_TTL)
            .map(|x| (x.profile_id.clone(), x.key.clone(), x.remote_exists));
        let pulled = match pending {
            Some((_, _, false)) => Default::default(),
            Some((profile_id, key, true)) => {
                session(&*store, &profile_id, cancel, &retry).pull(&key, None, &HashMap::new())?
            }
            None => {
                let k = ready_key(app, p)?;
                let s = session(&*store, &p.profile_id, cancel, &retry);
                check_not_replaced(&s, &k.key_id)?;
                s.pull(&k.key, Some(&k.device_id), &cursors)?
            }
        };
        let mut out = PullResult {
            batches: Vec::with_capacity(pulled.batches.len()),
            problems: pulled.problems.len(),
        };
        for b in pulled.batches {
            let payload = String::from_utf8(b.plain).map_err(|_| {
                CloudCmdError::new("protocol", "A batch from the cloud is not text.")
            })?;
            out.batches.push(PulledBatch {
                device_id: b.device_id,
                seq: b.seq,
                payload,
            });
        }
        Ok(out)
    })
    .await
}

/// Confirms a connect: the unlocked key becomes this device's, under a new device id. With
/// `replace`, everything in the cloud is deleted first and a new key is made, which is what
/// sends the other devices back to the consent screen.
#[tauri::command]
pub async fn cloud_activate<R: Runtime>(
    app: AppHandle<R>,
    replace: bool,
) -> Result<String, CloudCmdError> {
    operation(app, move |app, p, cancel| {
        p.require_sync_allowed()?;
        let state = app.state::<CloudState>();
        let (profile_id, mut key_id, mut key, recovery, remote_exists, invite) = {
            let s = state.for_account(&p.account_id);
            let x = s
                .pending
                .as_ref()
                .filter(|x| x.made.elapsed() < PENDING_TTL)
                .ok_or_else(expired)?;
            (
                x.profile_id.clone(),
                x.key_id.clone(),
                x.key.clone(),
                x.recovery.clone(),
                x.remote_exists,
                x.invite.clone(),
            )
        };
        let Some(SavedAccount { label, user_id, .. }) =
            read_sealed::<SavedAccount>(&p.dir.join(ACCOUNT_FILE), &Sealer(app))?
        else {
            return Err(CloudError::Unauthorized.into());
        };
        let device_id = crypto::new_id()?;
        let store = store_for(app, p, cancel)?;
        let retry = Retry::default();
        let s = session(&*store, &profile_id, cancel, &retry);
        if replace {
            let recovery = recovery.as_ref().ok_or_else(|| {
                CloudCmdError::new(
                    "not_ready",
                    "Enter your recovery key to replace what is in Google Drive.",
                )
            })?;
            s.wipe()?;
            s.register(&p.username)?;
            (key_id, key) = (crypto::new_id()?, crypto::new_key()?);
            s.put_key_slot(&device_id, &new_slot(&profile_id, &key_id, &key, recovery)?)?;
        } else if !remote_exists {
            if !slot_bodies(&s)?.is_empty() {
                state.for_account(&p.account_id).pending = None;
                return Err(CloudCmdError::new(
                    "not_ready",
                    "Another device just turned sync on. Try again.",
                ));
            }
            let recovery = recovery.as_ref().ok_or_else(expired)?;
            s.register(&p.username)?;
            s.put_key_slot(&device_id, &new_slot(&profile_id, &key_id, &key, recovery)?)?;
        }
        if profile_id != p.profile_id {
            accounts::adopt_profile_id(app, &p.account_id, &profile_id)?;
        }
        write_sealed(
            &p.dir.join(KEY_FILE),
            &SavedKey {
                profile_id: profile_id.clone(),
                key_id,
                key: hex::encode(*key),
                device_id: device_id.clone(),
                user_id,
                label,
            },
            &Sealer(app),
        )?;
        remove(&p.dir.join(JOIN_FILE))?;
        if let Some((device, expires)) = invite {
            // A used code should stop working now; if this fails it still expires.
            if let Err(e) = s.delete_invites(&device, expires) {
                eprintln!("could not remove a used add-device code: {e}");
            }
        }
        state.for_account(&p.account_id).pending = None;
        Ok(device_id)
    })
    .await
}

/// A copy of the profile as it is now, kept with the automatic pre-restore copies. Made before
/// "Use Google Drive's data" replaces anything.
#[tauri::command]
pub async fn cloud_backup_local<R: Runtime>(app: AppHandle<R>) -> Result<(), CloudCmdError> {
    operation(app, |app, p, _| {
        let bytes = crate::backup::export_current(app).map_err(|_| {
            CloudCmdError::new(
                "copy_failed",
                "This device's data could not be saved first, so nothing was changed.",
            )
        })?;
        let dir = p.dir.join("pre-restore");
        std::fs::create_dir_all(&dir).map_err(io)?;
        let target = dir.join(format!("pre-restore-{}.azubackup", now_ms()));
        let tmp = target.with_extension("tmp");
        std::fs::write(&tmp, bytes).map_err(io)?;
        std::fs::rename(&tmp, &target).map_err(io)
    })
    .await
}

/// Uploads one batch from the outbox. Repeating it with the same `seq` is safe.
#[tauri::command]
pub async fn cloud_push<R: Runtime>(
    app: AppHandle<R>,
    seq: u64,
    payload: String,
) -> Result<(), CloudCmdError> {
    operation(app, move |app, p, cancel| {
        let k = ready_key(app, p)?;
        let store = store_for(app, p, cancel)?;
        let retry = Retry::default();
        let s = session(&*store, &p.profile_id, cancel, &retry);
        check_not_replaced(&s, &k.key_id)?;
        Ok(s.push(&k.key, &k.device_id, seq, payload.as_bytes())?)
    })
    .await
}

/// Forgets the sign-in and the sync key on this device. The data in Drive stays, and the
/// Google grant is left alone: revoking it would sign out the person's other devices too.
#[tauri::command]
pub async fn cloud_disconnect<R: Runtime>(app: AppHandle<R>) -> Result<(), CloudCmdError> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = accounts::cloud_profile(&app)?;
        let state = app.state::<CloudState>();
        {
            let mut s = state.for_account(&p.account_id);
            s.cancel.cancel();
            *s = Inner {
                account_id: p.account_id.clone(),
                ..Inner::default()
            };
        }
        // After the cancel, so this waits at most for the request in flight.
        let _op = state.op.lock().unwrap_or_else(|p| p.into_inner());
        remove(&p.dir.join(KEY_FILE))?;
        remove(&p.dir.join(JOIN_FILE))?;
        remove(&p.dir.join(ACCOUNT_FILE))
    })
    .await
    .map_err(|e| CloudCmdError::new("internal", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: &str = "0123456789abcdef0123456789abcdef";
    const RECOVERY: &str = "ABCDE12345ABCDE12345ABCDE";

    #[test]
    fn a_new_device_unlocks_the_sync_key_with_the_recovery_key() {
        let (id, key) = (crypto::new_id().unwrap(), crypto::new_key().unwrap());
        let body = new_slot(P, &id, &key, RECOVERY).unwrap();
        let bodies = vec![b"junk".to_vec(), body];
        let (found, unlocked) = open_slots(P, &bodies, RECOVERY).unwrap();
        assert_eq!(found, id);
        assert_eq!(*unlocked, *key);
        assert!(open_slots(P, &bodies, "ZZZZZ12345ABCDE12345ABCDE").is_none());
    }

    #[test]
    fn an_add_device_code_unlocks_the_key_as_typed_by_a_person() {
        let (id, key) = (crypto::new_id().unwrap(), crypto::new_key().unwrap());
        let code = new_code().unwrap();
        let body = new_invite(P, &id, &key, &code, 5_000).unwrap();
        let typed = normalised_code(&format!(
            " {}-{} {}",
            code[..4].to_lowercase(),
            &code[4..10],
            code[10..].replace('0', "o")
        ))
        .unwrap();
        let (found, unlocked) = open_invite(P, &body, 5_000, &typed).unwrap();
        assert_eq!((found, *unlocked), (id, *key));
    }

    #[test]
    fn a_code_is_bound_to_its_profile_and_its_expiry() {
        let (id, key) = (crypto::new_id().unwrap(), crypto::new_key().unwrap());
        let code = new_code().unwrap();
        let body = new_invite(P, &id, &key, &code, 5_000).unwrap();
        assert!(open_invite(P, &body, 9_999_999, &code).is_none());
        assert!(open_invite(&"f".repeat(32), &body, 5_000, &code).is_none());
        assert!(open_invite(P, &body, 5_000, "0000000000000000").is_none());
    }

    #[test]
    fn a_recovery_key_is_not_mistaken_for_a_code() {
        assert!(normalised_code(RECOVERY).is_none());
        assert!(normalised_code("short").is_none());
    }

    #[test]
    fn only_the_linked_google_account_is_accepted() {
        let link = ("123".to_owned(), "me@example.test".to_owned());
        let who = |id: &str| Account {
            id: id.into(),
            email: "whoever@example.test".into(),
        };
        assert!(check_account(Some(&link), &who("123")).is_ok());
        assert!(check_account(None, &who("999")).is_ok());
        let e = check_account(Some(&link), &who("999")).unwrap_err();
        assert_eq!(e.code, "wrong_account");
        assert!(e.message.contains("me@example.test"));
    }

    #[test]
    fn a_wifi_link_carries_no_token() {
        let json = serde_json::to_string(&Link {
            profile_id: P.into(),
            key_id: P.into(),
            key: "00".repeat(32),
            user_id: "123".into(),
            label: "me@example.test".into(),
        })
        .unwrap();
        assert!(!json.to_lowercase().contains("token"));
    }

    #[test]
    fn a_slot_copied_to_another_profile_does_not_open() {
        let (id, key) = (crypto::new_id().unwrap(), crypto::new_key().unwrap());
        let bodies = vec![new_slot(P, &id, &key, RECOVERY).unwrap()];
        assert!(open_slots(&"f".repeat(32), &bodies, RECOVERY).is_none());
    }
}
