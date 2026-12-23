//! QR + Wi-Fi sync commands (DESIGN.md §9.3.1). The webview gets only these narrow commands:
//! no sockets, keys or addresses beyond the QR it shows. Every command asks the open profile's
//! password first, and only password-locked profiles with a recovery key may sync.
//!
//! This layer opens the encrypted channel and moves messages and whole-profile copies; the
//! TypeScript side runs the session (counts, consent, merge) on top of it.

use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use azu_sync::{Channel, DeviceKey, Hello, Invite, LinkRole, Listener, SyncError, link_role};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::accounts;

const KEY_FILE: &str = "sync-device.key";

#[derive(Debug, Serialize)]
pub struct SyncCmdError {
    code: &'static str,
    message: String,
}

impl SyncCmdError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        SyncCmdError {
            code,
            message: message.into(),
        }
    }
}

impl From<SyncError> for SyncCmdError {
    fn from(e: SyncError) -> Self {
        SyncCmdError::new(e.code(), e.to_string())
    }
}

impl From<accounts::AccountError> for SyncCmdError {
    fn from(e: accounts::AccountError) -> Self {
        SyncCmdError::new(e.code(), e.message())
    }
}

/// What the webview may know about a session.
#[derive(Clone, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SyncStatus {
    Idle,
    Waiting,
    Connected {
        #[serde(rename = "peer")]
        peer: Hello,
        #[serde(rename = "peerFingerprint")]
        peer_fingerprint: String,
        /// This device's own, so a person can match it against the other screen.
        #[serde(rename = "myFingerprint")]
        my_fingerprint: String,
        #[serde(rename = "linkRole")]
        link_role: LinkRole,
    },
    Failed {
        code: &'static str,
        message: String,
    },
}

#[derive(Default)]
struct Inner {
    stop: Option<Arc<AtomicBool>>,
    status: Option<SyncStatus>,
    /// Held between commands; taken out while one runs (`with_channel`).
    channel: Option<Channel>,
    /// Cuts the socket from `sync_stop` while a command holds the channel.
    closer: Option<azu_sync::Closer>,
    /// What this device said in the handshake.
    mine: Option<Hello>,
    /// This device's person agreed to this session: nothing of the profile is sent before.
    approved: bool,
    /// The other device's sync link, waiting for this device's person. It outlives the
    /// session and is dropped when the next one starts.
    offered: Option<zeroize::Zeroizing<Vec<u8>>>,
    /// Bumped by every start and stop, so a finished listener thread from an earlier
    /// session cannot overwrite a newer one's state.
    generation: u64,
}

#[derive(Default)]
pub struct SyncState(Mutex<Inner>);

impl SyncState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// QR modules as rows of booleans; the webview draws them, so no markup crosses the bridge.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShownCode {
    width: usize,
    modules: Vec<bool>,
    /// The same text as the QR, for a typed fallback and for tests.
    text: String,
    fingerprint: String,
    expires_in_ms: u64,
}

fn connected(ch: &Channel, mine: &Hello, my_fingerprint: String) -> SyncStatus {
    SyncStatus::Connected {
        peer: ch.peer.clone(),
        peer_fingerprint: azu_sync::fingerprint(&ch.peer_key),
        my_fingerprint,
        link_role: link_role(mine, &ch.peer),
    }
}

/// The address other devices on this Wi-Fi reach us at. Connecting a UDP socket only picks a
/// route; nothing is sent. A non-private address means no usable Wi-Fi: fail closed.
fn lan_ip() -> Result<Ipv4Addr, SyncCmdError> {
    let no_wifi = || SyncCmdError::new("no_wifi", "Connect this device to Wi-Fi first.");
    let sock = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).map_err(|_| no_wifi())?;
    sock.connect((Ipv4Addr::new(192, 0, 2, 1), 9))
        .map_err(|_| no_wifi())?;
    match sock.local_addr().map_err(|_| no_wifi())?.ip() {
        IpAddr::V4(ip) if ip.is_private() => Ok(ip),
        _ => Err(no_wifi()),
    }
}

fn device_name() -> String {
    let name = std::env::var("COMPUTERNAME").unwrap_or_else(|_| {
        if cfg!(target_os = "android") {
            "Android phone".into()
        } else {
            "This device".into()
        }
    });
    name.chars().take(64).collect()
}

// ---- device key in platform secret storage ----

#[cfg(windows)]
mod secret {
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    };
    use windows::core::PCWSTR;

    fn blob(b: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB {
            cbData: b.len() as u32,
            pbData: b.as_ptr() as *mut u8,
        }
    }

    fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        // SAFETY: DPAPI returned a LocalAlloc'd buffer of cbData bytes, freed right after copying.
        unsafe {
            let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
            let _ = LocalFree(Some(HLOCAL(out.pbData.cast())));
            v
        }
    }

    /// DPAPI, current-user scope: only this Windows user on this PC can unwrap it.
    pub fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = CRYPT_INTEGER_BLOB::default();
        // SAFETY: input blob borrows `plain` for the call; output is owned and freed in `take`.
        unsafe {
            CryptProtectData(
                &blob(plain),
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        }
        .map_err(|e| e.to_string())?;
        Ok(take(out))
    }

    pub fn unprotect(sealed: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = CRYPT_INTEGER_BLOB::default();
        // SAFETY: as in `protect`.
        unsafe {
            CryptUnprotectData(
                &blob(sealed),
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        }
        .map_err(|e| e.to_string())?;
        Ok(take(out))
    }
}

/// Seal and open with the platform's secret store: DPAPI on Windows, the Android Keystore
/// (through the Kotlin plugin) on Android. Anything else refuses rather than keep the key in
/// plain text.
pub(crate) struct Sealer<'a, R: Runtime>(#[allow(dead_code)] pub(crate) &'a AppHandle<R>);

pub(crate) trait Seal {
    fn seal(&self, b: &[u8]) -> Result<Vec<u8>, String>;
    fn open(&self, b: &[u8]) -> Result<Vec<u8>, String>;
}

impl<R: Runtime> Seal for Sealer<'_, R> {
    #[cfg(windows)]
    fn seal(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        secret::protect(b)
    }
    #[cfg(windows)]
    fn open(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        secret::unprotect(b)
    }
    #[cfg(not(windows))]
    fn seal(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        use tauri_plugin_azu_native::AzuNativeExt;
        self.0
            .azu_native()
            .seal_secret(b)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    fn open(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        use tauri_plugin_azu_native::AzuNativeExt;
        self.0
            .azu_native()
            .open_secret(b)
            .map_err(|e| e.to_string())
    }
}

/// One key per device, shared by its profiles: it names the device, not the person.
fn device_key(dir: &Path, sealer: &impl Seal) -> Result<DeviceKey, SyncCmdError> {
    let unsupported = || {
        SyncCmdError::new(
            "unsupported",
            "Wi-Fi sync is not available on this device yet.",
        )
    };
    let path = dir.join(KEY_FILE);
    match std::fs::read(&path) {
        Ok(sealed) => {
            let plain = sealer.open(&sealed).map_err(|_| unsupported())?;
            DeviceKey::from_bytes(&plain)
                .ok_or_else(|| SyncCmdError::new("corrupt", "The sync key is damaged."))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let key = DeviceKey::generate();
            let sealed = sealer.seal(&key.to_bytes()).map_err(|_| unsupported())?;
            std::fs::create_dir_all(dir).map_err(|e| SyncCmdError::new("io", e.to_string()))?;
            let tmp = dir.join(format!("{KEY_FILE}.tmp"));
            std::fs::write(&tmp, sealed).map_err(|e| SyncCmdError::new("io", e.to_string()))?;
            std::fs::rename(&tmp, &path).map_err(|e| SyncCmdError::new("io", e.to_string()))?;
            Ok(key)
        }
        Err(e) => Err(SyncCmdError::new("io", e.to_string())),
    }
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, SyncCmdError> + Send + 'static,
) -> Result<T, SyncCmdError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| SyncCmdError::new("internal", e.to_string()))?
}

/// Who this device says it is. With `import`, it has no profile yet and asks for a full copy;
/// otherwise the open profile's password is checked first.
fn prepare<R: Runtime>(
    app: &AppHandle<R>,
    password: Option<&str>,
    import: bool,
) -> Result<(DeviceKey, Hello), SyncCmdError> {
    let hello = if import {
        Hello::importer(device_name())
    } else {
        let password =
            password.ok_or_else(|| SyncCmdError::new("wrong_password", "Enter your password."))?;
        let (profile_id, username) = accounts::sync_identity(app, password)?;
        let mut hello = Hello::new(profile_id, username, device_name());
        match crate::cloud::link_for_copy(app) {
            Ok(frame) => hello.linked = has_link(&frame),
            // Unknown: take no part in passing a link, so nothing can be overwritten.
            Err(e) => {
                eprintln!("the sync link could not be read: {e}");
                hello.link_share = false;
            }
        }
        hello
    };
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| SyncCmdError::new("io", e.to_string()))?;
    let key = device_key(&dir, &Sealer(app))?;
    Ok((key, hello))
}

/// Ends any earlier session and returns the new session's generation.
fn begin(state: &SyncState, stop: Option<Arc<AtomicBool>>) -> u64 {
    let mut s = state.lock();
    end_locked(&mut s);
    s.offered = None;
    s.stop = stop;
    s.status = Some(SyncStatus::Waiting);
    s.generation
}

fn end_locked(s: &mut Inner) {
    if let Some(stop) = s.stop.take() {
        stop.store(true, Ordering::Relaxed);
    }
    if let Some(c) = s.closer.take() {
        c.close();
    }
    s.channel = None;
    s.mine = None;
    s.approved = false;
    s.generation += 1;
    s.status = None;
}

/// `link_for_copy` answers `null` for a profile without online sync. The rest of the frame
/// belongs to `cloud` and is passed on unread.
fn has_link(frame: &[u8]) -> bool {
    frame != NO_LINK
}

const NO_LINK: &[u8] = b"null";

fn store_channel(s: &mut Inner, ch: Channel, mine: Hello, my_fingerprint: String) {
    s.status = Some(connected(&ch, &mine, my_fingerprint));
    s.closer = ch.closer().ok();
    s.channel = Some(ch);
    s.mine = Some(mine);
}

fn fail(s: &mut Inner, e: &SyncCmdError) {
    s.status = Some(SyncStatus::Failed {
        code: e.code,
        message: e.message.clone(),
    });
}

/// Opens a listener for one session and returns the QR to show. Any earlier session ends.
#[tauri::command]
pub async fn sync_show_code<R: Runtime>(
    app: AppHandle<R>,
    password: Option<String>,
    import: bool,
) -> Result<ShownCode, SyncCmdError> {
    blocking(move || {
        let (key, hello) = prepare(&app, password.as_deref(), import)?;
        let fingerprint = key.fingerprint();
        let (listener, invite) = Listener::bind(lan_ip()?, key)?;
        let text = invite.to_text();
        let qr = qrcode::QrCode::with_error_correction_level(&text, qrcode::EcLevel::M)
            .map_err(|e| SyncCmdError::new("internal", e.to_string()))?;
        let modules = qr
            .to_colors()
            .into_iter()
            .map(|c| c == qrcode::Color::Dark)
            .collect();

        let generation = begin(&app.state::<SyncState>(), Some(listener.stop_flag()));
        let handle = app.clone();
        let own = fingerprint.clone();
        std::thread::spawn(move || {
            let result = listener.accept(&hello);
            let state = handle.state::<SyncState>();
            let mut s = state.lock();
            if s.generation != generation {
                return;
            }
            s.stop = None;
            match result
                .map_err(SyncCmdError::from)
                .and_then(|ch| check_peer(&hello, ch))
            {
                Ok(ch) => store_channel(&mut s, ch, hello, own),
                Err(e) => fail(&mut s, &e),
            }
        });

        Ok(ShownCode {
            width: qr.width(),
            modules,
            text,
            fingerprint,
            expires_in_ms: azu_sync::INVITE_TTL.as_millis() as u64,
        })
    })
    .await
}

/// Two importers have nothing to give each other, and an importer must reach a profile.
fn check_peer(mine: &Hello, ch: Channel) -> Result<Channel, SyncCmdError> {
    if mine.import && ch.peer.import {
        return Err(SyncCmdError::new(
            "both_importing",
            "Both devices are waiting for a profile. On the device that has it, open Settings → Sync.",
        ));
    }
    // Same rule as `matchProfile` in core, enforced here too so the webview cannot merge two
    // different profiles (DESIGN.md §9.3.1).
    if !mine.import && !ch.peer.import {
        if ch.peer.profile_id == mine.profile_id && ch.peer.username == mine.username {
            return Ok(ch);
        }
        return Err(if ch.peer.username == mine.username {
            SyncCmdError::new(
                "similar_exists",
                "Each device made its own profile with this name, so they cannot sync. If one is new and empty, delete it there and choose Import existing profile.",
            )
        } else {
            SyncCmdError::new(
                "different_profile",
                "The other device has a different profile open. Open the same profile on both, or choose Import existing profile on a new device.",
            )
        });
    }
    Ok(ch)
}

/// Connects to a scanned code. Bounded: at most three connect tries, then fixed timeouts.
#[tauri::command]
pub async fn sync_connect<R: Runtime>(
    app: AppHandle<R>,
    password: Option<String>,
    code: String,
    import: bool,
) -> Result<SyncStatus, SyncCmdError> {
    blocking(move || {
        let invite = Invite::parse(&code)?;
        let (key, hello) = prepare(&app, password.as_deref(), import)?;
        let state = app.state::<SyncState>();
        let generation = begin(&state, None);
        let own = key.fingerprint();
        let result = azu_sync::connect(&invite, &key, &hello)
            .map_err(SyncCmdError::from)
            .and_then(|ch| check_peer(&hello, ch));
        let mut s = state.lock();
        if s.generation != generation {
            return Err(SyncCmdError::new("stopped", "Stopped."));
        }
        match result {
            Ok(ch) => {
                store_channel(&mut s, ch, hello, own);
                Ok(s.status.clone().unwrap_or(SyncStatus::Idle))
            }
            Err(e) => {
                fail(&mut s, &e);
                Err(e)
            }
        }
    })
    .await
}

#[tauri::command]
pub fn sync_status(state: tauri::State<'_, SyncState>) -> SyncStatus {
    state.lock().status.clone().unwrap_or(SyncStatus::Idle)
}

/// Closes the QR, the listener and any open channel, also cutting a blocked send or receive.
#[tauri::command]
pub fn sync_stop(state: tauri::State<'_, SyncState>) {
    end_locked(&mut state.lock());
}

/// Runs `f` on the open channel without holding the state lock, so `sync_stop` and
/// `sync_status` stay responsive. A failure ends the session: the stream may be mid-frame.
fn with_channel<R: Runtime, T>(
    app: &AppHandle<R>,
    f: impl FnOnce(&mut Channel, &Hello) -> Result<T, SyncCmdError>,
) -> Result<T, SyncCmdError> {
    let state = app.state::<SyncState>();
    let (mut ch, mine, generation) = {
        let mut s = state.lock();
        let ch = s
            .channel
            .take()
            .ok_or_else(|| SyncCmdError::new("not_connected", "No device is connected."))?;
        (ch, s.mine.clone(), s.generation)
    };
    let mine = mine.ok_or_else(|| SyncCmdError::new("not_connected", "No device is connected."))?;
    let result = f(&mut ch, &mine);
    let mut s = state.lock();
    if s.generation == generation {
        match &result {
            Ok(_) => s.channel = Some(ch),
            Err(e) => {
                fail(&mut s, e);
                s.closer = None;
            }
        }
    }
    result
}

#[tauri::command]
pub fn sync_approve(state: tauri::State<'_, SyncState>) {
    state.lock().approved = true;
}

fn expect_approved<R: Runtime>(app: &AppHandle<R>) -> Result<(), SyncCmdError> {
    if app.state::<SyncState>().lock().approved {
        Ok(())
    } else {
        Err(SyncCmdError::new(
            "invalid",
            "This was not allowed on this device.",
        ))
    }
}

/// Longest a receive waits for the other person to decide on their device.
const MAX_WAIT_MS: u64 = 10 * 60 * 1000;
/// Blob frames stay well under the transport's 16 MiB cap.
const BLOB_CHUNK: usize = 8 << 20;
/// Same cap as a backup file.
const MAX_BLOB: usize = 256 << 20;

/// Sends one protocol message (JSON text, checked by the TypeScript side on arrival).
#[tauri::command]
pub async fn sync_send<R: Runtime>(app: AppHandle<R>, message: String) -> Result<(), SyncCmdError> {
    blocking(move || with_channel(&app, |ch, _| Ok(ch.send(message.as_bytes())?))).await
}

#[tauri::command]
pub async fn sync_recv<R: Runtime>(
    app: AppHandle<R>,
    wait_ms: u64,
) -> Result<String, SyncCmdError> {
    blocking(move || {
        with_channel(&app, |ch, _| {
            let wait = std::time::Duration::from_millis(wait_ms.clamp(1_000, MAX_WAIT_MS));
            String::from_utf8(ch.recv_waiting(wait)?)
                .map_err(|_| SyncCmdError::new("protocol", "The other device sent bad text."))
        })
    })
    .await
}

/// Frames of the copy exchange, used when both builds have `copy_receipt`.
const READY: &[u8] = b"ready";
const SAVED: &[u8] = b"saved";
const NOT_SAVED: &[u8] = b"not saved";

fn receipts(mine: &Hello, peer: &Hello) -> bool {
    mine.copy_receipt && peer.copy_receipt
}

fn expect_frame(ch: &mut Channel, wanted: &[u8]) -> Result<(), SyncCmdError> {
    let got = ch.recv_waiting(std::time::Duration::from_millis(MAX_WAIT_MS))?;
    if got == wanted {
        Ok(())
    } else {
        Err(SyncCmdError::new(
            "protocol",
            "The other device is out of step.",
        ))
    }
}

/// Sends this profile's whole data as a backup, for "Keep this device" and imports. The bytes
/// never pass through the webview. Waits until the other device is ready for them, and then
/// until it says it saved them; returns false when it is too old to say.
#[tauri::command]
pub async fn sync_send_copy<R: Runtime>(app: AppHandle<R>) -> Result<bool, SyncCmdError> {
    blocking(move || {
        expect_approved(&app)?;
        let reads_clocks = app
            .state::<SyncState>()
            .lock()
            .channel
            .as_ref()
            .is_some_and(|c| c.peer.field_clocks);
        let bytes = crate::backup::export_for_peer(&app, reads_clocks).map_err(file_err)?;
        let link = crate::cloud::link_for_copy(&app);
        with_channel(&app, |ch, mine| {
            if mine.import {
                return Err(SyncCmdError::new(
                    "invalid",
                    "This device has no profile to send.",
                ));
            }
            let receipts = receipts(mine, &ch.peer);
            // The other person may still be typing a password: writing now would time out.
            if receipts {
                expect_frame(ch, READY)?;
            }
            ch.send(&(bytes.len() as u64).to_be_bytes())?;
            for chunk in bytes.chunks(BLOB_CHUNK) {
                ch.send(chunk)?;
            }
            // Only a device being added gets the sync key; a copy between two devices that
            // already have the profile does not.
            if ch.peer.import && ch.peer.cloud_link {
                let frame = link.unwrap_or_else(|e| {
                    eprintln!("the profile was sent without its sync link: {e}");
                    NO_LINK.to_vec()
                });
                ch.send(&frame)?;
            }
            if !receipts {
                return Ok(false);
            }
            match ch.recv_waiting(std::time::Duration::from_millis(MAX_WAIT_MS))? {
                got if got == SAVED => Ok(true),
                _ => Err(SyncCmdError::new(
                    "not_saved",
                    "The other device could not save the copy. Its screen says why.",
                )),
            }
        })
    })
    .await
}

/// What a received copy brought with it.
#[derive(Serialize)]
pub struct Received {
    /// Whether online sync came along with an imported profile.
    link: LinkArrival,
}

/// A link that arrived is only described; `sync_keep_link` keeps it once the person agrees.
#[derive(Serialize)]
#[serde(untagged)]
pub enum LinkArrival {
    Done(LinkResult),
    Ask(crate::cloud::Offer),
}

fn arrived<R: Runtime>(app: &AppHandle<R>, frame: zeroize::Zeroizing<Vec<u8>>) -> LinkArrival {
    if !has_link(&frame) {
        return LinkArrival::Done(LinkResult::None);
    }
    match crate::cloud::offer_link(app, &frame) {
        Ok(Some(offer)) => {
            app.state::<SyncState>().lock().offered = Some(frame);
            LinkArrival::Ask(offer)
        }
        Ok(None) => LinkArrival::Done(LinkResult::None),
        Err(e) => {
            eprintln!("the sync link could not be read: {e}");
            LinkArrival::Done(LinkResult::Failed)
        }
    }
}

/// Keeps or drops the link that is waiting for this device's person.
#[tauri::command]
pub async fn sync_keep_link<R: Runtime>(
    app: AppHandle<R>,
    keep: bool,
) -> Result<LinkResult, SyncCmdError> {
    blocking(move || {
        let frame = app.state::<SyncState>().lock().offered.take();
        let frame = frame
            .ok_or_else(|| SyncCmdError::new("invalid", "There is no sync link waiting here."))?;
        Ok(if keep {
            keep_link(&app, &frame)
        } else {
            LinkResult::None
        })
    })
    .await
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkResult {
    Received,
    /// The sending device has no online sync, or did not share it.
    None,
    Failed,
}

/// Keeps a link frame for the open profile.
fn keep_link<R: Runtime>(app: &AppHandle<R>, frame: &[u8]) -> LinkResult {
    match crate::cloud::accept_link(app, frame) {
        Ok(()) => LinkResult::Received,
        Err(e) => {
            eprintln!("the sync link could not be kept: {e}");
            LinkResult::Failed
        }
    }
}

/// Receives the other device's copy and replaces this profile's data with it, after the
/// automatic pre-restore copy. For an import, `password` creates the profile here first,
/// with the other device's `profileId` and username.
#[tauri::command]
pub async fn sync_receive_copy<R: Runtime>(
    app: AppHandle<R>,
    password: Option<String>,
) -> Result<Received, SyncCmdError> {
    blocking(move || {
        let (bytes, link, peer, importing, receipts) = with_channel(&app, |ch, mine| {
            let receipts = receipts(mine, &ch.peer);
            if receipts {
                ch.send(READY)?;
            }
            let len = ch.recv_waiting(std::time::Duration::from_millis(MAX_WAIT_MS))?;
            let len: [u8; 8] = len
                .try_into()
                .map_err(|_| SyncCmdError::new("protocol", "bad copy header"))?;
            let len = u64::from_be_bytes(len) as usize;
            if len > MAX_BLOB {
                return Err(SyncCmdError::new("protocol", "the copy is too large"));
            }
            let mut bytes = Vec::with_capacity(len);
            while bytes.len() < len {
                let part = ch.recv()?;
                if part.is_empty() || bytes.len() + part.len() > len {
                    return Err(SyncCmdError::new("protocol", "bad copy"));
                }
                bytes.extend_from_slice(&part);
            }
            let link = if mine.import && ch.peer.cloud_link {
                Some(zeroize::Zeroizing::new(ch.recv()?))
            } else {
                None
            };
            Ok((bytes, link, ch.peer.clone(), mine.import, receipts))
        })?;
        let saved = save_copy(&app, &bytes, &peer, importing, password);
        if receipts {
            let answer = if saved.is_ok() { SAVED } else { NOT_SAVED };
            // The copy is saved or not either way; a lost receipt only leaves the sender unsure.
            if let Err(e) = with_channel(&app, |ch, _| Ok(ch.send(answer)?)) {
                eprintln!("the receipt for the copy was not sent: {}", e.message);
            }
        }
        saved?;
        // The import itself is done. Without the link this device joins sync with a code.
        let link = link.map_or(LinkArrival::Done(LinkResult::None), |frame| {
            arrived(&app, frame)
        });
        Ok(Received { link })
    })
    .await
}

fn save_copy<R: Runtime>(
    app: &AppHandle<R>,
    bytes: &[u8],
    peer: &Hello,
    importing: bool,
    password: Option<String>,
) -> Result<(), SyncCmdError> {
    if peer.import {
        return Err(SyncCmdError::new(
            "invalid",
            "The other device has no profile.",
        ));
    }
    let created = if importing {
        let password = password.ok_or_else(|| {
            SyncCmdError::new("wrong_password", "Set a password for this profile.")
        })?;
        Some(accounts::create_imported(
            app,
            &peer.profile_id,
            &peer.username,
            &password,
        )?)
    } else {
        None
    };
    if let Err(e) = crate::backup::replace_current(app, bytes) {
        // Fail closed: no half-imported, empty profile stays behind.
        if let Some(c) = &created {
            let _ = accounts::remove_imported(app, &c.id);
        }
        return Err(file_err(e));
    }
    if let Some(c) = &created {
        accounts::finish_import(app, &c.id)?;
    }
    Ok(())
}

/// Answers the other device's wait for the sync link: the link itself only when this
/// device's person said yes, a refusal otherwise. Refused unless the handshake showed that
/// this device has a link and the other has none.
#[tauri::command]
pub async fn sync_share_link<R: Runtime>(
    app: AppHandle<R>,
    approved: bool,
) -> Result<(), SyncCmdError> {
    blocking(move || {
        let link = if approved {
            expect_approved(&app)?;
            zeroize::Zeroizing::new(
                crate::cloud::link_for_copy(&app)
                    .map_err(|e| SyncCmdError::new("link_failed", e))?,
            )
        } else {
            zeroize::Zeroizing::new(NO_LINK.to_vec())
        };
        with_channel(&app, |ch, mine| {
            if link_role(mine, &ch.peer) != LinkRole::Offer {
                return Err(SyncCmdError::new("invalid", "There is no link to share."));
            }
            Ok(ch.send(&link)?)
        })
    })
    .await
}

/// Waits for the other device's person to decide, and describes the link if it comes.
#[tauri::command]
pub async fn sync_take_link<R: Runtime>(app: AppHandle<R>) -> Result<LinkArrival, SyncCmdError> {
    blocking(move || {
        let frame = with_channel(&app, |ch, mine| {
            if link_role(mine, &ch.peer) != LinkRole::Await {
                return Err(SyncCmdError::new("invalid", "No link is expected."));
            }
            Ok(zeroize::Zeroizing::new(ch.recv_waiting(
                std::time::Duration::from_millis(MAX_WAIT_MS),
            )?))
        })?;
        // Checked again: a link made here meanwhile is never replaced.
        let none = crate::cloud::link_for_copy(&app)
            .map(|mine| !has_link(&mine))
            .map_err(|e| SyncCmdError::new("link_failed", e))?;
        Ok(if none {
            arrived(&app, frame)
        } else {
            LinkArrival::Done(LinkResult::None)
        })
    })
    .await
}

fn file_err(e: crate::files::FileError) -> SyncCmdError {
    let v = serde_json::to_value(&e).unwrap_or_default();
    SyncCmdError::new(
        "copy_failed",
        v.get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("The copy failed.")
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn device_key_is_sealed_and_reloaded() {
        let tmp = tempfile::tempdir().unwrap();
        struct Dpapi;
        impl Seal for Dpapi {
            fn seal(&self, b: &[u8]) -> Result<Vec<u8>, String> {
                secret::protect(b)
            }
            fn open(&self, b: &[u8]) -> Result<Vec<u8>, String> {
                secret::unprotect(b)
            }
        }
        let sealer = Dpapi;
        let a = device_key(tmp.path(), &sealer).unwrap();
        let sealed = std::fs::read(tmp.path().join(KEY_FILE)).unwrap();
        assert!(!sealed.windows(32).any(|w| w == &a.to_bytes()[..32]));
        assert_eq!(
            device_key(tmp.path(), &sealer).unwrap().public(),
            a.public()
        );
    }

    #[test]
    fn lan_ip_is_private_or_refused() {
        match lan_ip() {
            Ok(ip) => assert!(ip.is_private()),
            Err(e) => assert_eq!(e.code, "no_wifi"),
        }
    }
}
