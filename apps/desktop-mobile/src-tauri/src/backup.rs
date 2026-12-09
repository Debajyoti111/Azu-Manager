//! M6 backups over the Kotlin plugin's documents (DESIGN.md §9.2, §10.2): the user picks where
//! a `.azubackup` goes or comes from in Android's system picker, Kotlin hands Rust a detached
//! descriptor, and Rust reads or writes the bytes. The webview sees neither paths nor bytes.

use std::io::{Read, Write};
use std::path::PathBuf;

use azu_db::{Db, DbError, ImportReport, Limits};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_azu_native::AzuNativeExt;

use crate::files::{FileError, with_fd};
use crate::{DbState, now_ms};

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const MIME: &str = "application/octet-stream";

impl From<DbError> for FileError {
    fn from(e: DbError) -> Self {
        FileError::new(e.code(), e.to_string())
    }
}

/// Suggested names come from the webview, so only a plain `.azubackup` file name is accepted.
fn checked_name(name: &str) -> Result<&str, FileError> {
    let ok = name.len() <= 80
        && name.ends_with(".azubackup")
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    if ok {
        Ok(name)
    } else {
        Err(FileError::new(
            "invalid_name",
            format!("not a backup file name: {name:?}"),
        ))
    }
}

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, FileError> {
    app.path()
        .app_data_dir()
        .map_err(|e| FileError::new("io", e.to_string()))
}

fn ready_db<R: Runtime>(app: &AppHandle<R>) -> Result<Db, FileError> {
    match &*app.state::<DbState>() {
        DbState::Ready(db) => Ok(db.clone()),
        DbState::Failed(m) => Err(FileError::new("unavailable", m.clone())),
    }
}

/// When the last backup left the device; drives the "last backup N days ago" banner.
fn record_backup<R: Runtime>(app: &AppHandle<R>) -> Result<(), FileError> {
    let dir = data_dir(app)?;
    std::fs::write(dir.join("last-backup-utc"), now_ms().to_string())?;
    std::fs::write(dir.join("last-backup-version"), APP_VERSION)?;
    Ok(())
}

fn write_fd(fd: i32, bytes: &[u8]) -> Result<(), FileError> {
    Ok(with_fd(fd, |f| {
        f.write_all(bytes)?;
        f.sync_all()
    })?)
}

async fn off_thread<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, FileError> + Send + 'static,
) -> Result<T, FileError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| FileError::new("internal", e.to_string()))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    saved: bool,
}

/// "Export backup": the user picks where to save it.
#[tauri::command]
pub async fn backup_export<R: Runtime>(
    app: AppHandle<R>,
    name: String,
) -> Result<Saved, FileError> {
    off_thread(move || {
        let name = checked_name(&name)?;
        let bytes = ready_db(&app)?.export_backup(APP_VERSION, now_ms())?;
        match app.azu_native().create_document(name, MIME) {
            Ok(fd) => write_fd(fd, &bytes)?,
            Err(tauri_plugin_azu_native::Error::Cancelled) => return Ok(Saved { saved: false }),
            Err(e) => return Err(e.into()),
        }
        record_backup(&app)?;
        Ok(Saved { saved: true })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "outcome")]
pub enum Restore {
    Cancelled,
    Restored { report: ImportReport },
}

/// "Restore from backup" (Replace everything). The current data is saved first (§9.2).
#[tauri::command]
pub async fn backup_import<R: Runtime>(app: AppHandle<R>) -> Result<Restore, FileError> {
    off_thread(move || {
        let limits = Limits::default();
        let fd = match app.azu_native().open_document(MIME) {
            Ok(fd) => fd,
            Err(tauri_plugin_azu_native::Error::Cancelled) => return Ok(Restore::Cancelled),
            Err(e) => return Err(e.into()),
        };
        let bytes = with_fd(fd, |f| {
            let mut buf = Vec::new();
            f.take(limits.max_total_bytes + 1).read_to_end(&mut buf)?;
            Ok(buf)
        })?;
        if bytes.len() as u64 > limits.max_total_bytes {
            return Err(FileError::new("invalid_backup", "the file is too large"));
        }
        let report = ready_db(&app)?.import_backup(
            &bytes,
            APP_VERSION,
            now_ms(),
            &data_dir(&app)?.join("pre-restore"),
            &limits,
        )?;
        Ok(Restore::Restored { report })
    })
    .await
}

/// "Pick a backup folder": Kotlin keeps the folder's permission across restarts.
#[tauri::command]
pub async fn backup_pick_folder<R: Runtime>(app: AppHandle<R>) -> Result<bool, FileError> {
    off_thread(move || {
        let picked = app.azu_native().pick_folder()?;
        if picked {
            std::fs::write(data_dir(&app)?.join("backup-folder-set"), b"1")?;
        }
        Ok(picked)
    })
    .await
}

/// Automatic backup into the picked folder (on a new app version, and daily after changes).
#[tauri::command]
pub async fn backup_to_folder<R: Runtime>(
    app: AppHandle<R>,
    name: String,
) -> Result<(), FileError> {
    off_thread(move || {
        let name = checked_name(&name)?;
        let bytes = ready_db(&app)?.export_backup(APP_VERSION, now_ms())?;
        let fd = app.azu_native().create_in_folder(name, MIME)?;
        write_fd(fd, &bytes)?;
        record_backup(&app)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatus {
    last_backup_utc: Option<i64>,
    /// App version that wrote the last backup: a different one means "new version installed".
    last_backup_version: Option<String>,
    folder_set: bool,
    app_version: &'static str,
}

#[tauri::command]
pub fn backup_status<R: Runtime>(app: AppHandle<R>) -> Result<BackupStatus, FileError> {
    let dir = data_dir(&app)?;
    let last = std::fs::read_to_string(dir.join("last-backup-utc"))
        .ok()
        .and_then(|s| s.trim().parse().ok());
    Ok(BackupStatus {
        last_backup_utc: last,
        last_backup_version: std::fs::read_to_string(dir.join("last-backup-version")).ok(),
        folder_set: dir.join("backup-folder-set").exists(),
        app_version: APP_VERSION,
    })
}

#[cfg(test)]
mod tests {
    use super::checked_name;

    #[test]
    fn only_plain_backup_names() {
        assert!(checked_name("azu-2026-12-09.azubackup").is_ok());
        for bad in [
            "../x.azubackup",
            "a/b.azubackup",
            ".azubackup",
            "x.txt",
            "x .azubackup",
        ] {
            assert!(checked_name(bad).is_err(), "{bad}");
        }
    }
}
