//! M6 backups (DESIGN.md §9.2, §10.2): the user picks where a `.azubackup` goes or comes from
//! in the system picker (Android's through the Kotlin plugin's detached descriptors, the
//! desktop's file dialog), and Rust reads or writes the bytes. The webview sees neither paths
//! nor bytes.

use std::path::PathBuf;

use azu_db::{Db, DbError, ImportReport, Limits};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::accounts::normalised_recovery_key;
use crate::files::FileError;
use crate::vault::{self, Key, KeySlots, VaultError};
use crate::{DbState, now_ms};

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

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

/// The open account's folder: its backup markers, folder choice and pre-restore copies.
fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, FileError> {
    app.state::<DbState>()
        .lock()
        .as_ref()
        .map(|s| s.dir.clone())
        .ok_or_else(|| FileError::new("locked", "No account is open."))
}

pub(crate) fn ready_db<R: Runtime>(app: &AppHandle<R>) -> Result<Db, FileError> {
    match app.state::<DbState>().lock().as_ref() {
        Some(s) => s.db.clone().map_err(|m| FileError::new("unavailable", m)),
        None => Err(FileError::new("locked", "No account is open.")),
    }
}

/// The open profile as `.azubackup` bytes, for Wi-Fi sync to send (DESIGN.md §9.3.1).
pub(crate) fn export_current<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<u8>, FileError> {
    Ok(ready_db(app)?.export_backup(APP_VERSION, now_ms())?)
}

/// A Wi-Fi copy for a peer that may be too old to read field clocks.
pub(crate) fn export_for_peer<R: Runtime>(
    app: &AppHandle<R>,
    reads_clocks: bool,
) -> Result<Vec<u8>, FileError> {
    if reads_clocks {
        return export_current(app);
    }
    Ok(ready_db(app)?.export_backup_without_clocks(APP_VERSION, now_ms())?)
}

/// Replaces the open profile's data with backup bytes from another device. Same checks and
/// automatic pre-restore copy as "Restore from backup".
pub(crate) fn replace_current<R: Runtime>(
    app: &AppHandle<R>,
    bytes: &[u8],
) -> Result<ImportReport, FileError> {
    let limits = Limits::default();
    if bytes.len() as u64 > limits.max_total_bytes {
        return Err(FileError::new("invalid_backup", "the copy is too large"));
    }
    Ok(ready_db(app)?.import_backup(
        bytes,
        APP_VERSION,
        now_ms(),
        &data_dir(app)?.join("pre-restore"),
        &limits,
    )?)
}

fn session_backup<R: Runtime>(app: &AppHandle<R>) -> Option<(Key, KeySlots)> {
    app.state::<DbState>()
        .lock()
        .as_ref()
        .and_then(|s| s.backup.clone())
}

fn session_id<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    app.state::<DbState>().lock().as_ref().map(|s| s.id.clone())
}

fn vault_error(e: VaultError) -> FileError {
    match e {
        VaultError::Wrong => FileError::new(
            "wrong_password",
            "That password or recovery key does not open this backup.",
        ),
        VaultError::Damaged => FileError::new("invalid_backup", "the backup file is damaged"),
        VaultError::Internal(m) => FileError::new("internal", m),
    }
}

/// A backup file leaving the device: encrypted when the profile has a password, so a copy in
/// a cloud folder or on a USB stick cannot be read without it or the recovery key.
fn sealed_export<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<u8>, FileError> {
    let plain = ready_db(app)?.export_backup(APP_VERSION, now_ms())?;
    match session_backup(app) {
        Some((key, slots)) => vault::encrypt(&plain, &key, &slots).map_err(vault_error),
        None => Ok(plain),
    }
}

/// A locked backup waiting for its password or recovery key. Kept in memory for 5 minutes and
/// only for the profile that picked it, so the webview never holds the bytes.
#[derive(Default)]
pub struct PendingRestore(std::sync::Mutex<Option<(Vec<u8>, i64, String)>>);

const PENDING_MS: i64 = 5 * 60 * 1000;

fn restore_plain<R: Runtime>(app: &AppHandle<R>, bytes: &[u8]) -> Result<Restore, FileError> {
    let report = ready_db(app)?.import_backup(
        bytes,
        APP_VERSION,
        now_ms(),
        &data_dir(app)?.join("pre-restore"),
        &Limits::default(),
    )?;
    Ok(Restore::Restored { report })
}

/// Restores plain backups at once, and this profile's own encrypted ones with the key it
/// already holds. Any other encrypted backup waits for `backup_unlock`.
fn restore_bytes<R: Runtime>(app: &AppHandle<R>, bytes: Vec<u8>) -> Result<Restore, FileError> {
    if !vault::is_encrypted(&bytes) {
        return restore_plain(app, &bytes);
    }
    let locked = vault::read(&bytes).map_err(vault_error)?;
    if let Some((key, slots)) = session_backup(app)
        && slots.key_id == locked.key_id()
    {
        let plain = locked.decrypt(&key).map_err(vault_error)?;
        return restore_plain(app, &plain);
    }
    let id = session_id(app).ok_or_else(|| FileError::new("locked", "No account is open."))?;
    let pending = app.state::<PendingRestore>();
    *pending.0.lock().unwrap_or_else(|p| p.into_inner()) = Some((bytes, now_ms() + PENDING_MS, id));
    Ok(Restore::Locked)
}

/// When the last backup left the device; drives the "last backup N days ago" banner.
fn record_backup<R: Runtime>(app: &AppHandle<R>) -> Result<(), FileError> {
    let dir = data_dir(app)?;
    std::fs::write(dir.join("last-backup-utc"), now_ms().to_string())?;
    std::fs::write(dir.join("last-backup-version"), APP_VERSION)?;
    Ok(())
}

/// Written when a backup folder is set; on desktop it holds the folder's path.
pub(crate) const FOLDER_MARK: &str = "backup-folder";

/// Where backups go: Android's system pickers through the Kotlin plugin.
#[cfg(mobile)]
mod place {
    use std::io::{Read, Write};
    use std::path::Path;

    use tauri::{AppHandle, Runtime};
    use tauri_plugin_azu_native::{AzuNativeExt, Error};

    use super::FOLDER_MARK;

    const MIME: &str = "application/octet-stream";
    use crate::files::{FileError, with_fd};

    fn write_fd(fd: i32, bytes: &[u8]) -> Result<(), FileError> {
        Ok(with_fd(fd, |f| {
            f.write_all(bytes)?;
            f.sync_all()
        })?)
    }

    pub fn save_picked<R: Runtime>(
        app: &AppHandle<R>,
        name: &str,
        bytes: &[u8],
    ) -> Result<bool, FileError> {
        match app.azu_native().create_document(name, MIME) {
            Ok(fd) => write_fd(fd, bytes).map(|()| true),
            Err(Error::Cancelled) => Ok(false),
            Err(e) => Err(e.into()),
        }
    }

    pub fn open_picked<R: Runtime>(
        app: &AppHandle<R>,
        max: u64,
    ) -> Result<Option<Vec<u8>>, FileError> {
        let fd = match app.azu_native().open_document(MIME) {
            Ok(fd) => fd,
            Err(Error::Cancelled) => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        Ok(Some(with_fd(fd, |f| {
            let mut buf = Vec::new();
            f.take(max).read_to_end(&mut buf)?;
            Ok(buf)
        })?))
    }

    pub fn pick_folder<R: Runtime>(app: &AppHandle<R>, data: &Path) -> Result<bool, FileError> {
        let picked = app.azu_native().pick_folder()?;
        if picked {
            std::fs::write(data.join(FOLDER_MARK), b"saf")?;
        }
        Ok(picked)
    }

    pub fn save_in_folder<R: Runtime>(
        app: &AppHandle<R>,
        _data: &Path,
        name: &str,
        bytes: &[u8],
    ) -> Result<(), FileError> {
        let fd = app.azu_native().create_in_folder(name, MIME)?;
        write_fd(fd, bytes)
    }
}

/// Where backups go on desktop: the system file dialogs, called from Rust only, so the
/// webview never gets a path or a filesystem permission.
#[cfg(desktop)]
mod place {
    use std::io::Read;
    use std::path::{Path, PathBuf};

    use tauri::{AppHandle, Runtime};
    use tauri_plugin_dialog::{DialogExt, FilePath};

    use super::FOLDER_MARK;
    use crate::files::FileError;

    /// Automatic backups kept in the folder (§11.1 item 7).
    const KEEP: usize = 7;

    fn path_of(p: FilePath) -> Result<PathBuf, FileError> {
        p.into_path()
            .map_err(|e| FileError::new("io", e.to_string()))
    }

    /// Temp file, fsync, rename: a crash never leaves a half-written backup under the name.
    fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), FileError> {
        use std::io::Write;
        let tmp = target.with_extension("azubackup.tmp");
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, target)?;
        Ok(())
    }

    pub fn save_picked<R: Runtime>(
        app: &AppHandle<R>,
        name: &str,
        bytes: &[u8],
    ) -> Result<bool, FileError> {
        let Some(p) = app
            .dialog()
            .file()
            .set_file_name(name)
            .add_filter("Azu backup", &["azubackup"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        write_atomic(&path_of(p)?, bytes)?;
        Ok(true)
    }

    pub fn open_picked<R: Runtime>(
        app: &AppHandle<R>,
        max: u64,
    ) -> Result<Option<Vec<u8>>, FileError> {
        let Some(p) = app
            .dialog()
            .file()
            .add_filter("Azu backup", &["azubackup"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let mut buf = Vec::new();
        std::fs::File::open(path_of(p)?)?
            .take(max)
            .read_to_end(&mut buf)?;
        Ok(Some(buf))
    }

    pub fn pick_folder<R: Runtime>(app: &AppHandle<R>, data: &Path) -> Result<bool, FileError> {
        let Some(p) = app.dialog().file().blocking_pick_folder() else {
            return Ok(false);
        };
        let dir = path_of(p)?;
        let text = dir
            .to_str()
            .ok_or_else(|| FileError::new("io", "the folder path is not valid text"))?;
        std::fs::write(data.join(FOLDER_MARK), text)?;
        Ok(true)
    }

    pub fn save_in_folder<R: Runtime>(
        _app: &AppHandle<R>,
        data: &Path,
        name: &str,
        bytes: &[u8],
    ) -> Result<(), FileError> {
        let dir = PathBuf::from(std::fs::read_to_string(data.join(FOLDER_MARK))?);
        write_atomic(&dir.join(name), bytes)?;
        // Only our own automatic files are pruned; names sort by date.
        let mut ours: Vec<PathBuf> = std::fs::read_dir(&dir)?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("azu-auto-") && n.ends_with(".azubackup"))
            })
            .collect();
        ours.sort();
        while ours.len() > KEEP {
            let _ = std::fs::remove_file(ours.remove(0));
        }
        Ok(())
    }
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
        let bytes = sealed_export(&app)?;
        if !place::save_picked(&app, name, &bytes)? {
            return Ok(Saved { saved: false });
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
    Restored {
        report: ImportReport,
    },
    /// Encrypted by another device or an older password: `backup_unlock` with the secret.
    Locked,
}

/// "Restore from backup" (Replace everything). The current data is saved first (§9.2).
#[tauri::command]
pub async fn backup_import<R: Runtime>(app: AppHandle<R>) -> Result<Restore, FileError> {
    off_thread(move || {
        let limits = Limits::default();
        let Some(bytes) = place::open_picked(&app, limits.max_total_bytes + 1)? else {
            return Ok(Restore::Cancelled);
        };
        if bytes.len() as u64 > limits.max_total_bytes {
            return Err(FileError::new("invalid_backup", "the file is too large"));
        }
        restore_bytes(&app, bytes)
    })
    .await
}

/// Opens the locked backup `backup_import` kept, with the password or recovery key it was
/// made with. A wrong secret keeps it waiting; Argon2id makes each guess slow.
#[tauri::command]
pub async fn backup_unlock<R: Runtime>(
    app: AppHandle<R>,
    secret: String,
) -> Result<Restore, FileError> {
    off_thread(move || {
        if secret.is_empty() || secret.len() > 256 {
            return Err(vault_error(VaultError::Wrong));
        }
        let id = session_id(&app).ok_or_else(|| FileError::new("locked", "No account is open."))?;
        let taken = app
            .state::<PendingRestore>()
            .0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        let Some((bytes, until, owner)) =
            taken.filter(|(_, until, owner)| *until > now_ms() && *owner == id)
        else {
            return Err(FileError::new("expired", "Pick the backup again."));
        };
        let locked = vault::read(&bytes).map_err(vault_error)?;
        let recovery = normalised_recovery_key(&secret).ok();
        match locked.key_from_secret(&secret, recovery.as_deref()) {
            Ok(key) => {
                let plain = locked.decrypt(&key).map_err(vault_error)?;
                restore_plain(&app, &plain)
            }
            Err(e) => {
                drop(locked);
                *app.state::<PendingRestore>()
                    .0
                    .lock()
                    .unwrap_or_else(|p| p.into_inner()) = Some((bytes, until, owner));
                Err(vault_error(e))
            }
        }
    })
    .await
}

/// "Pick a backup folder". On Android Kotlin keeps the folder's permission across restarts.
#[tauri::command]
pub async fn backup_pick_folder<R: Runtime>(app: AppHandle<R>) -> Result<bool, FileError> {
    off_thread(move || place::pick_folder(&app, &data_dir(&app)?)).await
}

/// Automatic backup into the picked folder (on a new app version, and daily after changes).
#[tauri::command]
pub async fn backup_to_folder<R: Runtime>(
    app: AppHandle<R>,
    name: String,
) -> Result<(), FileError> {
    off_thread(move || {
        let name = checked_name(&name)?;
        let bytes = sealed_export(&app)?;
        place::save_in_folder(&app, &data_dir(&app)?, name, &bytes)?;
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
        folder_set: dir.join(FOLDER_MARK).exists(),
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
