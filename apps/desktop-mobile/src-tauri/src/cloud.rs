//! Cloud sync commands (DESIGN.md §9.3). Sign-in, tokens, the sync key, encryption and the
//! network all stay here; the webview gets narrow commands that move plaintext batches and
//! state. Secrets on disk are sealed with the same `Seal` as the Wi-Fi device key, in the open
//! profile's own folder.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use azu_cloud::cloud_sync::{Retry, Session};
use azu_cloud::crypto::{self, Key};
use azu_cloud::drive::{DriveStore, TokenSource};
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
}

struct SyncKey {
    key_id: String,
    key: Key,
    device_id: String,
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

/// A key unlocked (or made) for a connect that has not been confirmed yet.
struct Pending {
    key_id: String,
    key: Key,
    recovery: Zeroizing<String>,
    remote_exists: bool,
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
) -> Result<Option<SyncKey>, CloudCmdError> {
    let Some(saved) = read_sealed::<SavedKey>(&p.dir.join(KEY_FILE), &Sealer(app))? else {
        return Ok(None);
    };
    let bytes = Zeroizing::new(hex::decode(&saved.key).unwrap_or_default());
    match <[u8; 32]>::try_from(bytes.as_slice()) {
        Ok(key) if saved.profile_id == p.profile_id && is_id(&saved.device_id) => {
            Ok(Some(SyncKey {
                key_id: saved.key_id,
                key: Zeroizing::new(key),
                device_id: saved.device_id,
            }))
        }
        _ => Ok(None),
    }
}

fn ready_key<R: Runtime>(
    app: &AppHandle<R>,
    p: &accounts::CloudProfile,
) -> Result<SyncKey, CloudCmdError> {
    load_key(app, p)?.ok_or_else(|| CloudCmdError::new("not_ready", "Connect sync first."))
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
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        let client = client().ok_or(CloudError::Unauthorized)?;
        let t = client.sign_in(open_browser, cancel, SIGN_IN_TIMEOUT)?;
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
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        let token = app
            .azu_native()
            .drive_token(true)
            .map_err(|code| token_error(&code))?;
        cancel.check()?;
        Ok((None, token))
    }

    pub struct Tokens<R: Runtime> {
        pub app: AppHandle<R>,
        #[allow(dead_code)]
        pub account_id: String,
        #[allow(dead_code)]
        pub dir: PathBuf,
    }

    impl<R: Runtime> TokenSource for Tokens<R> {
        fn token(&self, cancel: &Cancel) -> Result<String, CloudError> {
            cancel.check()?;
            self.app
                .azu_native()
                .drive_token(false)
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

/// The open profile's store. Other backends will be chosen here.
fn store_for<R: Runtime>(app: &AppHandle<R>, p: &accounts::CloudProfile) -> Box<dyn CloudStore> {
    Box::new(DriveStore::new(provider::Tokens {
        app: app.clone(),
        account_id: p.account_id.clone(),
        dir: p.dir.clone(),
    }))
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
    p: &'a accounts::CloudProfile,
    cancel: &'a Cancel,
    retry: &'a Retry,
) -> Session<'a, dyn CloudStore> {
    Session {
        store,
        profile_id: &p.profile_id,
        cancel,
        retry,
    }
}

fn slot_bodies(s: &Session<'_, dyn CloudStore>) -> Result<Vec<Vec<u8>>, CloudError> {
    Ok(s.key_slots()?.into_iter().map(|slot| slot.body).collect())
}

/// Fails once another device has replaced the cloud copy (and with it the sync key).
fn check_not_replaced(s: &Session<'_, dyn CloudStore>, key: &SyncKey) -> Result<(), CloudCmdError> {
    let bodies = slot_bodies(s)?;
    if bodies
        .iter()
        .any(|b| parse_slot(b).is_some_and(|slot| slot.key_id == key.key_id))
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
    Connected {
        account: String,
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
        let Some(saved) = read_sealed::<SavedAccount>(&p.dir.join(ACCOUNT_FILE), &Sealer(&app))?
        else {
            return Ok(CloudStatus::Disconnected);
        };
        Ok(match load_key(&app, &p)? {
            Some(k) => CloudStatus::Ready {
                account: saved.label,
                device_id: k.device_id,
            },
            None => CloudStatus::Connected {
                account: saved.label,
            },
        })
    })
    .await
    .map_err(|e| CloudCmdError::new("internal", e.to_string()))?
}

/// Signs in to Google. Nothing is uploaded or changed by this.
#[tauri::command]
pub async fn cloud_connect<R: Runtime>(app: AppHandle<R>) -> Result<(), CloudCmdError> {
    operation(app, |app, p, cancel| {
        p.require_sync_allowed()?;
        if !provider::available() {
            return Err(CloudCmdError::new(
                "unsupported",
                "Google Drive sync is not set up in this build of Questline.",
            ));
        }
        let (refresh_token, access) = provider::sign_in(app, cancel)?;
        let label = DriveStore::new(FixedToken(access)).account_label(cancel)?;
        cancel.check()?;
        // Signing in again to the same account keeps syncing as before; another Google
        // account starts over at the consent screen.
        let before = read_sealed::<SavedAccount>(&p.dir.join(ACCOUNT_FILE), &Sealer(app))
            .ok()
            .flatten();
        if before.is_none_or(|b| b.label != label) {
            remove(&p.dir.join(KEY_FILE))?;
        }
        app.state::<CloudState>().for_account(&p.account_id).access = None;
        write_sealed(
            &p.dir.join(ACCOUNT_FILE),
            &SavedAccount {
                label,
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

/// Unwraps the cloud copy's sync key with a recovery key, or prepares a new key when the cloud
/// has none. Nothing is stored or uploaded until `cloud_activate`.
#[tauri::command]
pub async fn cloud_unlock<R: Runtime>(
    app: AppHandle<R>,
    recovery_key: String,
) -> Result<(), CloudCmdError> {
    let recovery_key = Zeroizing::new(recovery_key);
    operation(app, move |app, p, cancel| {
        p.require_sync_allowed()?;
        let typed = Zeroizing::new(accounts::normalised_recovery_key(&recovery_key)?);
        let store = store_for(app, p);
        let retry = Retry::default();
        let bodies = slot_bodies(&session(&*store, p, cancel, &retry))?;
        let (key_id, key, remote_exists) = if bodies.is_empty() {
            // The first device to connect wraps the new key under its own recovery key.
            accounts::verify_recovery_key(app, &typed)?;
            (crypto::new_id()?, crypto::new_key()?, false)
        } else {
            let (key_id, key) = open_slots(&p.profile_id, &bodies, &typed).ok_or_else(|| {
                CloudCmdError::new(
                    "wrong_key",
                    "That recovery key does not open your data in Google Drive. Use the recovery key of the device that turned sync on.",
                )
            })?;
            (key_id, key, true)
        };
        app.state::<CloudState>().for_account(&p.account_id).pending = Some(Pending {
            key_id,
            key,
            recovery: typed,
            remote_exists,
            made: Instant::now(),
        });
        Ok(())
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
        let store = store_for(app, p);
        let retry = Retry::default();
        let s = session(&*store, p, cancel, &retry);
        let pending = app
            .state::<CloudState>()
            .for_account(&p.account_id)
            .pending
            .as_ref()
            .filter(|x| x.made.elapsed() < PENDING_TTL)
            .map(|x| (x.key.clone(), x.remote_exists));
        let pulled = match pending {
            Some((_, false)) => Default::default(),
            Some((key, true)) => s.pull(&key, None, &HashMap::new())?,
            None => {
                let k = ready_key(app, p)?;
                check_not_replaced(&s, &k)?;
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
        let (mut key_id, mut key, recovery, remote_exists) = {
            let s = state.for_account(&p.account_id);
            let x = s
                .pending
                .as_ref()
                .filter(|x| x.made.elapsed() < PENDING_TTL)
                .ok_or_else(expired)?;
            (
                x.key_id.clone(),
                x.key.clone(),
                x.recovery.clone(),
                x.remote_exists,
            )
        };
        let device_id = crypto::new_id()?;
        let store = store_for(app, p);
        let retry = Retry::default();
        let s = session(&*store, p, cancel, &retry);
        if replace {
            s.wipe()?;
            (key_id, key) = (crypto::new_id()?, crypto::new_key()?);
            s.put_key_slot(
                &device_id,
                &new_slot(&p.profile_id, &key_id, &key, &recovery)?,
            )?;
        } else if !remote_exists {
            if !slot_bodies(&s)?.is_empty() {
                state.for_account(&p.account_id).pending = None;
                return Err(CloudCmdError::new(
                    "not_ready",
                    "Another device just turned sync on. Enter its recovery key.",
                ));
            }
            s.put_key_slot(
                &device_id,
                &new_slot(&p.profile_id, &key_id, &key, &recovery)?,
            )?;
        }
        write_sealed(
            &p.dir.join(KEY_FILE),
            &SavedKey {
                profile_id: p.profile_id.clone(),
                key_id,
                key: hex::encode(*key),
                device_id: device_id.clone(),
            },
            &Sealer(app),
        )?;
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
        let store = store_for(app, p);
        let retry = Retry::default();
        let s = session(&*store, p, cancel, &retry);
        check_not_replaced(&s, &k)?;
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
    fn a_slot_copied_to_another_profile_does_not_open() {
        let (id, key) = (crypto::new_id().unwrap(), crypto::new_key().unwrap());
        let bodies = vec![new_slot(P, &id, &key, RECOVERY).unwrap()];
        assert!(open_slots(&"f".repeat(32), &bodies, RECOVERY).is_none());
    }
}
