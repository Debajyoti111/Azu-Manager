//! QR + Wi-Fi sync commands (DESIGN.md §9.3.1). The webview gets only these narrow commands:
//! no sockets, keys or addresses beyond the QR it shows. Every command asks the open profile's
//! password first, and only password-locked profiles with a recovery key may sync.
//!
//! This layer opens the encrypted channel and exchanges `Hello`s; the op and snapshot exchange
//! on top of it comes with the consent screen.

use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use azu_sync::{Channel, DeviceKey, Hello, Invite, Listener, SyncError};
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
        let mut message = e.to_string();
        // Windows asks once, on the showing PC, whether the app may listen on private
        // networks. A "No" there looks like an unreachable device from the phone.
        if cfg!(windows) && matches!(e, SyncError::Unreachable | SyncError::Timeout) {
            message.push_str(
                " On a Windows PC, allow Questline on private networks in Windows Security.",
            );
        }
        SyncCmdError::new(e.code(), message)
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
    /// Held for the op exchange; dropped (closing the socket) on stop.
    channel: Option<Channel>,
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

fn connected(ch: &Channel) -> SyncStatus {
    SyncStatus::Connected {
        peer: ch.peer.clone(),
        peer_fingerprint: azu_sync::fingerprint(&ch.peer_key),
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
struct Sealer<'a, R: Runtime>(#[allow(dead_code)] &'a AppHandle<R>);

trait Seal {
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
        self.0.azu_native().seal_secret(b).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    fn open(&self, b: &[u8]) -> Result<Vec<u8>, String> {
        use tauri_plugin_azu_native::AzuNativeExt;
        self.0.azu_native().open_secret(b).map_err(|e| e.to_string())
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

fn prepare<R: Runtime>(
    app: &AppHandle<R>,
    password: &str,
) -> Result<(DeviceKey, Hello), SyncCmdError> {
    let (profile_id, username) = accounts::sync_identity(app, password)?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| SyncCmdError::new("io", e.to_string()))?;
    let key = device_key(&dir, &Sealer(app))?;
    Ok((key, Hello::new(profile_id, username, device_name())))
}

/// Opens a listener for one session and returns the QR to show. Any earlier session ends.
#[tauri::command]
pub async fn sync_show_code<R: Runtime>(
    app: AppHandle<R>,
    password: String,
) -> Result<ShownCode, SyncCmdError> {
    blocking(move || {
        let (key, hello) = prepare(&app, &password)?;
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

        let state = app.state::<SyncState>();
        let generation = {
            let mut s = state.lock();
            if let Some(stop) = s.stop.take() {
                stop.store(true, Ordering::Relaxed);
            }
            s.channel = None;
            s.generation += 1;
            s.stop = Some(listener.stop_flag());
            s.status = Some(SyncStatus::Waiting);
            s.generation
        };
        let handle = app.clone();
        std::thread::spawn(move || {
            let result = listener.accept(&hello);
            let state = handle.state::<SyncState>();
            let mut s = state.lock();
            if s.generation != generation {
                return;
            }
            s.stop = None;
            match result {
                Ok(ch) => {
                    s.status = Some(connected(&ch));
                    s.channel = Some(ch);
                }
                Err(e) => {
                    let e = SyncCmdError::from(e);
                    s.status = Some(SyncStatus::Failed {
                        code: e.code,
                        message: e.message,
                    });
                }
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

/// Connects to a scanned code. Bounded: at most three connect tries, then fixed timeouts.
#[tauri::command]
pub async fn sync_connect<R: Runtime>(
    app: AppHandle<R>,
    password: String,
    code: String,
) -> Result<SyncStatus, SyncCmdError> {
    blocking(move || {
        let invite = Invite::parse(&code)?;
        let (key, hello) = prepare(&app, &password)?;
        let state = app.state::<SyncState>();
        let generation = {
            let mut s = state.lock();
            if let Some(stop) = s.stop.take() {
                stop.store(true, Ordering::Relaxed);
            }
            s.channel = None;
            s.generation += 1;
            s.status = Some(SyncStatus::Waiting);
            s.generation
        };
        let result = azu_sync::connect(&invite, &key, &hello);
        let mut s = state.lock();
        if s.generation != generation {
            return Err(SyncCmdError::new("stopped", "Stopped."));
        }
        match result {
            Ok(ch) => {
                let status = connected(&ch);
                s.status = Some(status.clone());
                s.channel = Some(ch);
                Ok(status)
            }
            Err(e) => {
                let e = SyncCmdError::from(e);
                s.status = Some(SyncStatus::Failed {
                    code: e.code,
                    message: e.message.clone(),
                });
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

/// Closes the QR, the listener and any open channel.
#[tauri::command]
pub fn sync_stop(state: tauri::State<'_, SyncState>) {
    let mut s = state.lock();
    if let Some(stop) = s.stop.take() {
        stop.store(true, Ordering::Relaxed);
    }
    s.channel = None;
    s.generation += 1;
    s.status = None;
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
        assert_eq!(device_key(tmp.path(), &sealer).unwrap().public(), a.public());
    }

    #[test]
    fn lan_ip_is_private_or_refused() {
        match lan_ip() {
            Ok(ip) => assert!(ip.is_private()),
            Err(e) => assert_eq!(e.code, "no_wifi"),
        }
    }
}
