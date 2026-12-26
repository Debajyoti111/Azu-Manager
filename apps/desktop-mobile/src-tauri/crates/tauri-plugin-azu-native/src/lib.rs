//! Rust face of the Kotlin plugin. The webview calls the reminder commands directly; file
//! access goes through Rust so a raw descriptor never reaches the webview (DESIGN.md §10.2).

use serde::Deserialize;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("not available on this platform")]
    Unsupported,
    #[error("the user cancelled")]
    Cancelled,
    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
}

/// A file descriptor Kotlin opened through ContentResolver and detached for one read or write.
#[derive(Debug, Deserialize)]
pub struct DetachedFd {
    pub fd: Option<i32>,
    pub cancelled: Option<bool>,
}

pub struct AzuNative<R: Runtime> {
    #[cfg(target_os = "android")]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(target_os = "android"))]
    _marker: std::marker::PhantomData<fn() -> R>,
}

#[cfg(target_os = "android")]
impl<R: Runtime> AzuNative<R> {
    fn fd(&self, command: &str, args: serde_json::Value) -> Result<i32, Error> {
        let r: DetachedFd = self.handle.run_mobile_plugin(command, args)?;
        match (r.fd, r.cancelled) {
            (Some(fd), _) if fd >= 0 => Ok(fd),
            _ => Err(Error::Cancelled),
        }
    }
    /// ACTION_CREATE_DOCUMENT, opened for writing ("wt").
    pub fn create_document(&self, suggested_name: &str, mime: &str) -> Result<i32, Error> {
        self.fd(
            "createDocument",
            serde_json::json!({ "name": suggested_name, "mime": mime }),
        )
    }
    /// Opens a web page in the person's browser. The caller has checked the address.
    pub fn open_link(&self, url: &str) -> Result<(), Error> {
        let _: serde_json::Value = self
            .handle
            .run_mobile_plugin("openLink", serde_json::json!({ "url": url }))?;
        Ok(())
    }
    /// ACTION_OPEN_DOCUMENT, opened for reading.
    pub fn open_document(&self, mime: &str) -> Result<i32, Error> {
        self.fd("openDocument", serde_json::json!({ "mime": mime }))
    }
    /// ACTION_OPEN_DOCUMENT_TREE with a persisted permission; returns whether a folder is set.
    pub fn pick_folder(&self) -> Result<bool, Error> {
        #[derive(Deserialize)]
        struct Picked {
            picked: bool,
        }
        let r: Picked = self.handle.run_mobile_plugin("pickFolder", ())?;
        Ok(r.picked)
    }
    /// Seals a small secret with a key that never leaves the Android Keystore.
    pub fn seal_secret(&self, plain: &[u8]) -> Result<Vec<u8>, Error> {
        self.secret("sealSecret", plain)
    }
    pub fn open_secret(&self, sealed: &[u8]) -> Result<Vec<u8>, Error> {
        self.secret("openSecret", sealed)
    }
    fn secret(&self, command: &str, bytes: &[u8]) -> Result<Vec<u8>, Error> {
        #[derive(Deserialize)]
        struct Hex {
            hex: String,
        }
        let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let r: Hex = self
            .handle
            .run_mobile_plugin(command, serde_json::json!({ "hex": hex }))?;
        (0..r.hex.len())
            .step_by(2)
            .map(|i| {
                r.hex
                    .get(i..i + 2)
                    .and_then(|h| u8::from_str_radix(h, 16).ok())
            })
            .collect::<Option<Vec<u8>>>()
            .filter(|_| r.hex.len() % 2 == 0)
            .ok_or(Error::Cancelled)
    }
    /// A short-lived Google access token for `drive.appdata` from Play services. With
    /// `interactive` it may show the account picker and consent; otherwise it fails when those
    /// would be needed. The error is a code: offline, timeout, cancelled or unauthorized.
    pub fn drive_token(&self, interactive: bool, account: Option<&str>) -> Result<String, String> {
        use tauri::plugin::mobile::PluginInvokeError;
        #[derive(Deserialize)]
        struct Granted {
            token: String,
        }
        let handle = self.handle.clone();
        let account = account.map(str::to_owned);
        let (tx, rx) = std::sync::mpsc::channel();
        // Waited on with a deadline, so a Play services call that never answers cannot hold
        // the sync forever. An interactive call waits for a person.
        std::thread::spawn(move || {
            let _ = tx.send(handle.run_mobile_plugin::<Granted>(
                "driveToken",
                serde_json::json!({ "interactive": interactive, "account": account }),
            ));
        });
        let wait = std::time::Duration::from_secs(if interactive { 300 } else { 15 });
        match rx.recv_timeout(wait) {
            Ok(Ok(granted)) => Ok(granted.token),
            Ok(Err(PluginInvokeError::InvokeRejected(e))) => {
                Err(e.code.unwrap_or_else(|| "unauthorized".into()))
            }
            Ok(Err(_)) => Err("unauthorized".into()),
            Err(_) => Err("timeout".into()),
        }
    }
    /// Always asks which Google account to use; the answer is its address. Errors as above.
    pub fn pick_google_account(&self) -> Result<String, String> {
        use tauri::plugin::mobile::PluginInvokeError;
        #[derive(Deserialize)]
        struct Picked {
            account: String,
        }
        self.handle
            .run_mobile_plugin::<Picked>("pickGoogleAccount", ())
            .map(|p| p.account)
            .map_err(|e| match e {
                PluginInvokeError::InvokeRejected(e) => {
                    e.code.unwrap_or_else(|| "unauthorized".into())
                }
                _ => "unauthorized".into(),
            })
    }
    /// Drops a token Drive refused from Play services' cache.
    pub fn drive_clear_token(&self, token: &str) {
        let _ = self.handle.run_mobile_plugin::<serde_json::Value>(
            "driveClearToken",
            serde_json::json!({ "token": token }),
        );
    }
    /// Creates (or replaces) a file in the persisted backup folder, opened for writing.
    pub fn create_in_folder(&self, name: &str, mime: &str) -> Result<i32, Error> {
        self.fd(
            "createInFolder",
            serde_json::json!({ "name": name, "mime": mime }),
        )
    }
}

#[cfg(not(target_os = "android"))]
impl<R: Runtime> AzuNative<R> {
    pub fn open_link(&self, _: &str) -> Result<(), Error> {
        Err(Error::Unsupported)
    }
    pub fn create_document(&self, _: &str, _: &str) -> Result<i32, Error> {
        Err(Error::Unsupported)
    }
    pub fn open_document(&self, _: &str) -> Result<i32, Error> {
        Err(Error::Unsupported)
    }
    pub fn pick_folder(&self) -> Result<bool, Error> {
        Err(Error::Unsupported)
    }
    pub fn create_in_folder(&self, _: &str, _: &str) -> Result<i32, Error> {
        Err(Error::Unsupported)
    }
    pub fn seal_secret(&self, _: &[u8]) -> Result<Vec<u8>, Error> {
        Err(Error::Unsupported)
    }
    pub fn open_secret(&self, _: &[u8]) -> Result<Vec<u8>, Error> {
        Err(Error::Unsupported)
    }
}

pub trait AzuNativeExt<R: Runtime> {
    fn azu_native(&self) -> &AzuNative<R>;
}

impl<R: Runtime, T: Manager<R>> AzuNativeExt<R> for T {
    fn azu_native(&self) -> &AzuNative<R> {
        self.state::<AzuNative<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("azu-native")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let state = AzuNative {
                handle: _api.register_android_plugin("app.azu.nativebridge", "AzuNativePlugin")?,
            };
            #[cfg(not(target_os = "android"))]
            let state = AzuNative::<R> {
                _marker: std::marker::PhantomData,
            };
            app.manage(state);
            Ok(())
        })
        .build()
}
