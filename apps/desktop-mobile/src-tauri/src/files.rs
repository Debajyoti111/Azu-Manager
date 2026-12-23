//! M0 spike step 7: Android documents through the Kotlin plugin, with Rust doing the reading
//! and writing on a descriptor Kotlin detached (DESIGN.md §10.2). The webview passes only
//! content, never a path, URI or descriptor. The M6 backup commands (backup.rs) build on this.
//! Also here: opening a web link outside the app, and saving a copy of a stored file.

use base64::Engine;
use serde_json::{Value, json};
use tauri::{AppHandle, Runtime};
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

// ---- web links ----

/// Links come from notes and projects, which sync: only a web page may be opened, never a file,
/// a program or another app's address.
fn web_link(text: &str) -> Result<tauri::Url, FileError> {
    tauri::Url::parse(text)
        .ok()
        .filter(|u| {
            text.len() <= 2048
                && matches!(u.scheme(), "http" | "https")
                && u.has_host()
                && u.username().is_empty()
                && u.password().is_none()
        })
        .ok_or_else(|| FileError::new("invalid", "This is not a web address."))
}

#[cfg(windows)]
pub(crate) fn open_in_browser(url: &str) -> Result<(), FileError> {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::{PCWSTR, w};
    // The shell would also run a program: the check is repeated where it matters.
    let url = web_link(url)?;
    let wide: Vec<u16> = url.as_str().encode_utf16().chain(Some(0)).collect();
    // SAFETY: every pointer is null or a NUL-terminated string that outlives the call.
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
        Err(FileError::new("io", "The browser could not be opened."))
    }
}

/// Opens a web page in the browser, outside the app.
#[tauri::command]
pub async fn open_link<R: Runtime>(app: AppHandle<R>, url: String) -> Result<(), FileError> {
    let url = web_link(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            let _ = app;
            open_in_browser(url.as_str())
        }
        #[cfg(not(windows))]
        Ok(app.azu_native().open_link(url.as_str())?)
    })
    .await
    .map_err(|e| FileError::new("internal", e.to_string()))?
}

// ---- saving a copy of a stored file ----

/// Larger than any file the app stores (10 MB).
const MAX_PARTS: i64 = 64;

/// A stored name may come from another device: no folders, no reserved characters.
fn file_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let clean = clean.trim().trim_matches('.');
    if clean.is_empty() {
        "file".into()
    } else {
        clean.to_owned()
    }
}

/// Reads a stored file from the open profile. The webview names it by id only.
fn stored_file(db: &azu_db::Db, id: &str) -> Result<(String, String, Vec<u8>), FileError> {
    let missing = || FileError::new("not_found", "That file no longer exists.");
    let text = |v: Option<&Value>| v.and_then(Value::as_str).map(str::to_owned);
    let rows = db.query(
        "SELECT name, mime, size, chunk_count FROM attachments WHERE id = ?1",
        &[json!(id)],
        None,
    )?;
    let row = rows.first().ok_or_else(missing)?;
    let name = text(row.get("name")).ok_or_else(missing)?;
    let mime = text(row.get("mime")).ok_or_else(missing)?;
    let size = row
        .get("size")
        .and_then(Value::as_u64)
        .ok_or_else(missing)?;
    let parts = row
        .get("chunk_count")
        .and_then(Value::as_i64)
        .ok_or_else(missing)?;
    let mut bytes = Vec::new();
    for seq in 0..parts.min(MAX_PARTS) {
        let part = db.query(
            "SELECT data FROM attachment_chunks WHERE attachment_id = ?1 AND seq = ?2",
            &[json!(id), json!(seq)],
            None,
        )?;
        let data = part
            .first()
            .and_then(|r| r.get("data"))
            .and_then(Value::as_str)
            .and_then(|d| base64::engine::general_purpose::STANDARD.decode(d).ok())
            .ok_or_else(|| {
                FileError::new(
                    "incomplete",
                    "Part of this file has not arrived from your other device yet.",
                )
            })?;
        bytes.extend(data);
    }
    if bytes.len() as u64 != size {
        return Err(FileError::new("damaged", "This file is damaged."));
    }
    Ok((name, mime, bytes))
}

#[cfg(mobile)]
fn save_picked<R: Runtime>(
    app: &AppHandle<R>,
    name: &str,
    mime: &str,
    bytes: &[u8],
) -> Result<bool, FileError> {
    use std::io::Write;
    match app.azu_native().create_document(name, mime) {
        Ok(fd) => {
            with_fd(fd, |f| {
                f.write_all(bytes)?;
                f.sync_all()
            })?;
            Ok(true)
        }
        Err(tauri_plugin_azu_native::Error::Cancelled) => Ok(false),
        Err(e) => Err(e.into()),
    }
}

#[cfg(desktop)]
fn save_picked<R: Runtime>(
    app: &AppHandle<R>,
    name: &str,
    _mime: &str,
    bytes: &[u8],
) -> Result<bool, FileError> {
    use tauri_plugin_dialog::DialogExt;
    let Some(p) = app.dialog().file().set_file_name(name).blocking_save_file() else {
        return Ok(false);
    };
    let path = p
        .into_path()
        .map_err(|e| FileError::new("io", e.to_string()))?;
    std::fs::write(path, bytes)?;
    Ok(true)
}

/// Saves a copy of a stored file where the person picks. False: cancelled.
#[tauri::command]
pub async fn save_attachment<R: Runtime>(app: AppHandle<R>, id: String) -> Result<bool, FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        let (name, mime, bytes) = stored_file(&crate::backup::ready_db(&app)?, &id)?;
        save_picked(&app, &file_name(&name), &mime, &bytes)
    })
    .await
    .map_err(|e| FileError::new("internal", e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::{file_name, web_link};

    #[test]
    fn only_web_pages_open() {
        for ok in ["https://example.com/a?b=1", "http://192.168.1.2:8080/"] {
            assert!(web_link(ok).is_ok(), "{ok}");
        }
        for bad in [
            "file:///C:/Windows/System32/calc.exe",
            "C:\\Windows\\System32\\calc.exe",
            "javascript:alert(1)",
            "intent://scan/#Intent;end",
            "https://name:secret@example.com",
            "https://",
            "example.com",
        ] {
            assert!(web_link(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn saved_names_have_no_folders() {
        assert_eq!(file_name("..\\..\\plan.pdf"), "_.._plan.pdf");
        assert_eq!(file_name("a/b:c.txt"), "a_b_c.txt");
        assert_eq!(file_name(" .. "), "file");
    }
}
