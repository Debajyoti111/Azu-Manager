//! M0 spike step 7: Android documents through the Kotlin plugin, with Rust doing the reading
//! and writing on a descriptor Kotlin detached (DESIGN.md §10.2). The webview passes only
//! content, never a path, URI or descriptor. The M6 backup commands (backup.rs) build on this.

use tauri::AppHandle;
use tauri_plugin_azu_native::AzuNativeExt;

#[derive(Debug, serde::Serialize)]
pub struct FileError {
    code: &'static str,
    message: String,
}

impl FileError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        FileError {
            code,
            message: message.into(),
        }
    }
}

impl From<tauri_plugin_azu_native::Error> for FileError {
    fn from(e: tauri_plugin_azu_native::Error) -> Self {
        let code = match e {
            tauri_plugin_azu_native::Error::Cancelled => "cancelled",
            tauri_plugin_azu_native::Error::Unsupported => "unsupported",
            #[allow(unreachable_patterns)]
            _ => "plugin",
        };
        FileError {
            code,
            message: e.to_string(),
        }
    }
}

impl From<std::io::Error> for FileError {
    fn from(e: std::io::Error) -> Self {
        FileError {
            code: "io",
            message: e.to_string(),
        }
    }
}

const MAX_SPIKE_BYTES: u64 = 1024 * 1024;

#[cfg(unix)]
pub fn with_fd<T>(
    fd: i32,
    f: impl FnOnce(&mut std::fs::File) -> std::io::Result<T>,
) -> std::io::Result<T> {
    use std::os::fd::FromRawFd;
    // SAFETY: Kotlin detached this descriptor for us alone; File takes ownership and closes it.
    let mut file = unsafe { std::fs::File::from_raw_fd(fd) };
    f(&mut file)
}

#[cfg(not(unix))]
pub fn with_fd<T>(
    _fd: i32,
    _f: impl FnOnce(&mut std::fs::File) -> std::io::Result<T>,
) -> std::io::Result<T> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "descriptors are Android-only",
    ))
}

fn write_all(fd: i32, content: &str) -> Result<(), FileError> {
    use std::io::Write;
    Ok(with_fd(fd, |f| {
        f.write_all(content.as_bytes())?;
        f.sync_all()
    })?)
}

#[tauri::command]
pub async fn spike_save_document(app: AppHandle, content: String) -> Result<(), FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        let fd = app
            .azu_native()
            .create_document("azu-spike.txt", "text/plain")?;
        write_all(fd, &content)
    })
    .await
    .map_err(|e| FileError {
        code: "internal",
        message: e.to_string(),
    })?
}

#[tauri::command]
pub async fn spike_open_document(app: AppHandle) -> Result<String, FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        let fd = app.azu_native().open_document("text/plain")?;
        let text = with_fd(fd, |f| {
            let mut s = String::new();
            f.take(MAX_SPIKE_BYTES).read_to_string(&mut s)?;
            Ok(s)
        })?;
        Ok(text)
    })
    .await
    .map_err(|e| FileError {
        code: "internal",
        message: e.to_string(),
    })?
}

#[tauri::command]
pub async fn spike_pick_folder(app: AppHandle) -> Result<bool, FileError> {
    tauri::async_runtime::spawn_blocking(move || Ok(app.azu_native().pick_folder()?))
        .await
        .map_err(|e| FileError {
            code: "internal",
            message: e.to_string(),
        })?
}

#[tauri::command]
pub async fn spike_write_to_folder(app: AppHandle, content: String) -> Result<(), FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        let fd = app
            .azu_native()
            .create_in_folder("azu-spike-folder.txt", "text/plain")?;
        write_all(fd, &content)
    })
    .await
    .map_err(|e| FileError {
        code: "internal",
        message: e.to_string(),
    })?
}
