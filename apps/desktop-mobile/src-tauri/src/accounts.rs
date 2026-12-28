//! Accounts on one device: each has its own database file, and an optional password that the
//! Rust side checks before it opens that file for the webview. The registry (`accounts.json`
//! in the app data folder) holds names, pictures, styles and Argon2id password hashes.
//!
//! The first account adopts the data that already exists (`azu.sqlite` in the data folder), so
//! an update moves no files. Later accounts live in `accounts/<id>/`.
//!
//! Limits: the password gates the app, and repeated wrong guesses are slowed down, but the
//! database files are not encrypted, so someone with the device's files can still read them.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use argon2::Argon2;

use crate::vault::{self, Key, KeySlots, VaultError};
use argon2::password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash};
use azu_db::Db;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use crate::now_ms;

const REGISTRY: &str = "accounts.json";
const REGISTRY_VERSION: u32 = 2;
const MAX_ACCOUNTS: usize = 20;
const MAX_AVATAR_CHARS: usize = 400_000;
/// Wrong guesses allowed before each one adds a wait that doubles, up to an hour.
const FREE_ATTEMPTS: u32 = 5;
const BASE_LOCKOUT_MS: i64 = 30_000;
const MAX_LOCKOUT_MS: i64 = 3_600_000;

#[derive(Debug, Serialize)]
pub struct AccountError {
    code: &'static str,
    message: String,
    /// For `locked_out`: how long until the next try is allowed.
    #[serde(rename = "retryAfterMs", skip_serializing_if = "Option::is_none")]
    retry_after_ms: Option<i64>,
}

impl AccountError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        AccountError {
            code,
            message: message.into(),
            retry_after_ms: None,
        }
    }
}

fn io(e: impl std::fmt::Display) -> AccountError {
    AccountError::new("io", e.to_string())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Style {
    Handheld,
    Line,
    Paper,
    Neon,
    Minimal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    id: String,
    /// Shared across devices: a synced or imported profile keeps the id it was made with.
    /// Empty only in registries from before version 2; `load` fills it.
    #[serde(default)]
    profile_id: String,
    /// Set while a copy from another device is being written into this new profile. One
    /// still set at start belongs to an import that was cut off.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    importing: bool,
    username: String,
    nickname: String,
    /// The webview's AvatarPref, checked by `checked_avatar` before it is stored.
    avatar: Value,
    style: Style,
    /// Relative to the data folder: "" for the adopted first account, else `accounts/<id>`.
    dir: String,
    password_hash: Option<String>,
    /// Argon2id hash of the recovery key, which can reset a forgotten password (DESIGN.md §9.3.1).
    #[serde(default)]
    recovery_hash: Option<String>,
    /// The backup key wrapped by the password and the recovery key (`vault`). None until a
    /// password-locked profile is first opened with its password.
    #[serde(default)]
    backup_keys: Option<KeySlots>,
    #[serde(default)]
    failed_attempts: u32,
    #[serde(default)]
    locked_until_ms: i64,
    created_at_ms: i64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Registry {
    version: u32,
    last_used: Option<String>,
    accounts: Vec<Account>,
}

/// What the webview may see of an account: never the hash.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSummary {
    pub(crate) id: String,
    profile_id: String,
    username: String,
    nickname: String,
    avatar: Value,
    style: Style,
    has_password: bool,
    has_recovery_key: bool,
}

impl From<&Account> for AccountSummary {
    fn from(a: &Account) -> Self {
        AccountSummary {
            id: a.id.clone(),
            profile_id: a.profile_id.clone(),
            username: a.username.clone(),
            nickname: a.nickname.clone(),
            avatar: a.avatar.clone(),
            style: a.style.clone(),
            has_password: a.password_hash.is_some(),
            has_recovery_key: a.recovery_hash.is_some(),
        }
    }
}

/// The open account, if any. Every database command goes through it.
pub struct Session {
    pub id: String,
    pub dir: PathBuf,
    pub db: Result<Db, String>,
    /// The unwrapped backup key, in memory only while the profile is open.
    pub backup: Option<(Key, KeySlots)>,
}

#[derive(Default)]
pub struct DbState(pub Mutex<Option<Session>>);

impl DbState {
    pub fn lock(&self) -> std::sync::MutexGuard<'_, Option<Session>> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// One writer of the registry at a time (two windows, or two quick taps).
#[derive(Default)]
pub struct RegistryLock(Mutex<()>);

// ---- validation at the IPC edge (§3) ----

fn checked_username(raw: &str) -> Result<String, AccountError> {
    let u = raw.trim().to_lowercase();
    let ok = (3..=20).contains(&u.len())
        && u.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'.'))
        && !u.starts_with('.')
        && !u.ends_with('.');
    if ok {
        Ok(u)
    } else {
        Err(AccountError::new(
            "invalid",
            "A username has 3 to 20 letters, digits, _ or . (not at the start or end).",
        ))
    }
}

fn checked_nickname(raw: &str) -> Result<String, AccountError> {
    let n = raw.trim();
    if n.is_empty() || n.chars().count() > 40 || n.chars().any(char::is_control) {
        return Err(AccountError::new(
            "invalid",
            "A nickname has 1 to 40 characters.",
        ));
    }
    Ok(n.to_string())
}

fn checked_avatar(v: &Value) -> Result<Value, AccountError> {
    let bad = || AccountError::new("invalid", "That picture cannot be used.");
    let look_id = |v: &Value| {
        v.as_str()
            .filter(|id| {
                (1..=32).contains(&id.len())
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            })
            .map(str::to_owned)
            .ok_or_else(bad)
    };
    let mut avatar = match v.get("kind").and_then(Value::as_str) {
        Some("none") => serde_json::json!({ "kind": "none" }),
        Some("preset") => {
            let id = look_id(v.get("id").ok_or_else(bad)?)?;
            serde_json::json!({ "kind": "preset", "id": id })
        }
        Some("image") => {
            let url = v.get("dataUrl").and_then(Value::as_str).ok_or_else(bad)?;
            let body = url
                .strip_prefix("data:image/jpeg;base64,")
                .or_else(|| url.strip_prefix("data:image/png;base64,"))
                .ok_or_else(bad)?;
            let ok = url.len() <= MAX_AVATAR_CHARS
                && !body.is_empty()
                && body
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
            if !ok {
                return Err(bad());
            }
            serde_json::json!({ "kind": "image", "dataUrl": url })
        }
        _ => return Err(bad()),
    };
    if let Some(frame) = v.get("frame") {
        avatar["frame"] = look_id(frame)?.into();
    }
    Ok(avatar)
}

fn checked_password(p: &str) -> Result<&str, AccountError> {
    let n = p.chars().count();
    if (6..=128).contains(&n) {
        Ok(p)
    } else {
        Err(AccountError::new(
            "invalid",
            "A password or PIN needs 6 to 128 characters.",
        ))
    }
}

fn hash_password(p: &str) -> Result<String, AccountError> {
    // Argon2id with the crate's defaults (19 MiB, 2 passes): OWASP's recommended minimum.
    Argon2::default()
        .hash_password(p.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| AccountError::new("internal", e.to_string()))
}

fn password_matches(p: &str, stored: &str) -> bool {
    PasswordHash::new(stored)
        .is_ok_and(|h| Argon2::default().verify_password(p.as_bytes(), &h).is_ok())
}

fn new_id() -> Result<String, AccountError> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|e| AccountError::new("internal", e.to_string()))?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// A stored dir is trusted only in the two shapes this file writes.
fn checked_dir(a: &Account) -> Result<&str, AccountError> {
    let id_ok = is_hex_id(&a.id);
    let expected = format!("accounts/{}", a.id);
    if id_ok && (a.dir.is_empty() || a.dir == expected) {
        Ok(&a.dir)
    } else {
        Err(AccountError::new("corrupt", "The account list is damaged."))
    }
}

// ---- registry file ----

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, AccountError> {
    app.path().app_data_dir().map_err(io)
}

/// A missing file is an empty registry; a damaged one is an error, never "empty", so a broken
/// file can not be used to start over and adopt someone's data. Callers hold `RegistryLock`:
/// an older file is upgraded and saved here, and two racing upgrades would pick different ids.
fn load(dir: &Path) -> Result<Registry, AccountError> {
    let mut reg: Registry = match std::fs::read(dir.join(REGISTRY)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| AccountError::new("corrupt", "The account list is damaged."))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Registry {
                version: REGISTRY_VERSION,
                ..Registry::default()
            });
        }
        Err(e) => return Err(io(e)),
    };
    if migrate(&mut reg)? {
        save(dir, &reg)?;
    }
    Ok(reg)
}

/// Version 1 to 2: every profile gets a random `profile_id`. Returns whether anything changed.
fn migrate(reg: &mut Registry) -> Result<bool, AccountError> {
    if reg.version > REGISTRY_VERSION {
        return Err(AccountError::new(
            "corrupt",
            "The account list is from a newer version of the app.",
        ));
    }
    let mut changed = reg.version != REGISTRY_VERSION;
    for a in &mut reg.accounts {
        if a.profile_id.is_empty() {
            a.profile_id = new_id()?;
            changed = true;
        } else if !is_hex_id(&a.profile_id) {
            return Err(AccountError::new("corrupt", "The account list is damaged."));
        }
    }
    reg.version = REGISTRY_VERSION;
    Ok(changed)
}

fn is_hex_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Temp file, fsync, rename: a crash leaves the old list or the new one, never half.
fn save(dir: &Path, reg: &Registry) -> Result<(), AccountError> {
    use std::io::Write;
    std::fs::create_dir_all(dir).map_err(io)?;
    let tmp = dir.join(format!("{REGISTRY}.tmp"));
    let mut f = std::fs::File::create(&tmp).map_err(io)?;
    f.write_all(&serde_json::to_vec_pretty(reg).map_err(io)?)
        .map_err(io)?;
    f.sync_all().map_err(io)?;
    drop(f);
    std::fs::rename(&tmp, dir.join(REGISTRY)).map_err(io)
}

// ---- moving from the website version to the Microsoft Store version ----

#[cfg(any(windows, test))]
#[derive(Debug)]
pub enum CopyError {
    /// The other version has a profile open.
    InUse,
    Failed(String),
}

#[cfg(any(windows, test))]
impl From<std::io::Error> for CopyError {
    fn from(e: std::io::Error) -> Self {
        // ERROR_SHARING_VIOLATION
        if cfg!(windows) && e.raw_os_error() == Some(32) {
            CopyError::InUse
        } else {
            CopyError::Failed(e.to_string())
        }
    }
}

/// Opens a file so that nobody can write to it meanwhile, or fails when somebody can already.
#[cfg(any(windows, test))]
fn open_still(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ
    }
    options.open(path)
}

/// Copies one profile's database, and the choice of backup folder. Sign-ins, sync keys and
/// assistant access stay behind: two apps acting as one device would overwrite each other
/// online. A database without them is the same as one whose sync was disconnected.
#[cfg(any(windows, test))]
fn copy_profile(from: &Path, to: &Path) -> Result<(), CopyError> {
    let not_there = |e: &std::io::Error| e.kind() == std::io::ErrorKind::NotFound;
    let copy = |name: &str| match open_still(&from.join(name)) {
        Ok(mut source) => {
            let mut target = std::fs::File::create(to.join(name))?;
            std::io::copy(&mut source, &mut target)?;
            target.sync_all()?;
            Ok(Some(source))
        }
        // Left by a try that was cut off, it would not belong to this copy.
        Err(e) if not_there(&e) => match std::fs::remove_file(to.join(name)) {
            Err(e) if !not_there(&e) => Err(CopyError::from(e)),
            _ => Ok(None),
        },
        Err(e) => Err(CopyError::from(e)),
    };
    std::fs::create_dir_all(to)?;
    // Held until the write-ahead log is copied as well, so the two belong together.
    let _database = copy("azu.sqlite")?;
    copy("azu.sqlite-wal")?;
    copy(crate::backup::FOLDER_MARK)?;
    Ok(())
}

/// Copies the profiles in `from` to `to`, which must have none. False: nothing to copy, or `to`
/// is in use already. `from` is only read. The account list is written last, so a copy that was
/// cut off starts over.
#[cfg(any(windows, test))]
pub fn copy_profiles(from: &Path, to: &Path) -> Result<bool, CopyError> {
    if to.join(REGISTRY).exists() {
        return Ok(false);
    }
    let bytes = match std::fs::read(from.join(REGISTRY)) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    let failed = |e: AccountError| CopyError::Failed(e.message);
    let mut reg: Registry = serde_json::from_slice(&bytes)
        .map_err(|_| CopyError::Failed("The account list is damaged.".into()))?;
    migrate(&mut reg).map_err(failed)?;
    reg.accounts.retain(|a| !a.importing);
    if reg.accounts.is_empty() {
        return Ok(false);
    }
    for a in &reg.accounts {
        let dir = checked_dir(a).map_err(failed)?;
        copy_profile(&from.join(dir), &to.join(dir))?;
    }
    save(to, &reg).map_err(failed)?;
    Ok(true)
}

fn open_session(
    root: &Path,
    a: &Account,
    backup: Option<(Key, KeySlots)>,
) -> Result<Session, AccountError> {
    let rel = checked_dir(a)?;
    let dir = if rel.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel)
    };
    std::fs::create_dir_all(&dir).map_err(io)?;
    let db = match Db::open_app(&dir.join("azu.sqlite"), &dir.join("snapshots"), now_ms()) {
        Ok(db) => {
            db.spawn_reaper();
            Ok(db)
        }
        Err(e) => Err(e.to_string()),
    };
    Ok(Session {
        id: a.id.clone(),
        dir,
        db,
        backup,
    })
}

fn vault_err(e: VaultError) -> AccountError {
    match e {
        VaultError::Internal(m) => AccountError::new("internal", m),
        _ => AccountError::new("internal", "The backup key could not be read."),
    }
}

/// The profile's backup key after a correct password. A profile without slots (made before
/// encrypted backups) or with a damaged wrap gets a new key; the caller saves the registry.
fn unlock_backup(
    a: &mut Account,
    password: Option<&str>,
) -> Result<Option<(Key, KeySlots)>, AccountError> {
    let (Some(_), Some(p)) = (&a.password_hash, password) else {
        return Ok(None);
    };
    if let Some(s) = &a.backup_keys
        && let Ok(k) = vault::unwrap(&s.password, &s.key_id, p)
    {
        return Ok(Some((k, s.clone())));
    }
    let (key, slots) = vault::new_slots(p).map_err(vault_err)?;
    a.backup_keys = Some(slots.clone());
    Ok(Some((key, slots)))
}

/// Puts a changed backup key into the open session, when that session is this account's.
fn set_session_backup<R: Runtime>(app: &AppHandle<R>, id: &str, b: Option<(Key, KeySlots)>) {
    if let Some(s) = app.state::<DbState>().lock().as_mut()
        && s.id == id
    {
        s.backup = b;
    }
}

/// Wrong-guess bookkeeping, saved before the answer goes back so a restart does not reset it.
fn check_password(
    root: &Path,
    reg: &mut Registry,
    idx: usize,
    password: Option<&str>,
) -> Result<(), AccountError> {
    let Some(stored) = reg.accounts[idx].password_hash.clone() else {
        return Ok(());
    };
    check_secret(
        root,
        reg,
        idx,
        password,
        &stored,
        "That password is not right.",
    )
}

/// Password and recovery key share one wrong-guess counter, so the recovery key is not a
/// second, unthrottled way to guess.
fn check_secret(
    root: &Path,
    reg: &mut Registry,
    idx: usize,
    given: Option<&str>,
    stored: &str,
    wrong_message: &str,
) -> Result<(), AccountError> {
    let now = now_ms();
    let a = &reg.accounts[idx];
    if a.locked_until_ms > now {
        return Err(AccountError {
            code: "locked_out",
            message: "Too many wrong tries. Wait, then try again.".into(),
            retry_after_ms: Some(a.locked_until_ms - now),
        });
    }
    if given.is_some_and(|p| password_matches(p, stored)) {
        let a = &mut reg.accounts[idx];
        if a.failed_attempts != 0 {
            a.failed_attempts = 0;
            a.locked_until_ms = 0;
            save(root, reg)?;
        }
        return Ok(());
    }
    let a = &mut reg.accounts[idx];
    a.failed_attempts = a.failed_attempts.saturating_add(1);
    if a.failed_attempts >= FREE_ATTEMPTS {
        let doublings = (a.failed_attempts - FREE_ATTEMPTS).min(7);
        a.locked_until_ms = now + (BASE_LOCKOUT_MS << doublings).min(MAX_LOCKOUT_MS);
    }
    save(root, reg)?;
    Err(AccountError::new("wrong_password", wrong_message))
}

/// 25 characters from a 32-letter alphabet without look-alikes (no I, L, O, U): 125 bits.
/// Shown as five groups of five so it can be written down.
const RECOVERY_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

fn new_recovery_key() -> Result<String, AccountError> {
    let mut b = [0u8; 25];
    getrandom::fill(&mut b).map_err(|e| AccountError::new("internal", e.to_string()))?;
    let chars: Vec<char> = b
        .iter()
        .map(|x| RECOVERY_ALPHABET[(x & 31) as usize] as char)
        .collect();
    Ok(chars
        .chunks(5)
        .map(|c| c.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("-"))
}

/// Accepts what a person types: any case, spaces or dashes, and the usual look-alikes.
pub(crate) fn normalised_recovery_key(raw: &str) -> Result<String, AccountError> {
    let mut out = String::with_capacity(25);
    for ch in raw.chars() {
        let c = match ch.to_ascii_uppercase() {
            ' ' | '-' => continue,
            'O' => '0',
            'I' | 'L' => '1',
            c if RECOVERY_ALPHABET.contains(&(c as u8)) && c.is_ascii() => c,
            _ => {
                return Err(AccountError::new(
                    "invalid",
                    "That recovery key is not valid.",
                ));
            }
        };
        out.push(c);
    }
    if out.len() != 25 {
        return Err(AccountError::new(
            "invalid",
            "That recovery key is not valid.",
        ));
    }
    Ok(out)
}

// ---- commands ----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountsState {
    accounts: Vec<AccountSummary>,
    current: Option<String>,
    last_used: Option<String>,
    /// Data from before accounts existed, which the first new account takes over.
    has_earlier_data: bool,
}

#[tauri::command]
pub fn accounts_state<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, DbState>,
) -> Result<AccountsState, AccountError> {
    let root = data_dir(&app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let reg = load(&root)?;
    Ok(AccountsState {
        accounts: reg.accounts.iter().map(AccountSummary::from).collect(),
        current: state.lock().as_ref().map(|s| s.id.clone()),
        last_used: reg.last_used.clone(),
        has_earlier_data: reg.accounts.is_empty() && root.join("azu.sqlite").exists(),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewAccount {
    username: String,
    nickname: String,
    avatar: Value,
    style: Style,
    password: Option<String>,
}

/// Creates an account and opens it. Usernames are unique on this device, ignoring case.
#[tauri::command]
pub async fn account_create<R: Runtime>(
    app: AppHandle<R>,
    input: NewAccount,
) -> Result<AccountSummary, AccountError> {
    tauri::async_runtime::spawn_blocking(move || {
        let username = checked_username(&input.username)?;
        let nickname = checked_nickname(&input.nickname)?;
        let avatar = checked_avatar(&input.avatar)?;
        insert_account(
            &app,
            username,
            nickname,
            avatar,
            input.style,
            input.password.as_deref(),
            None,
        )
    })
    .await
    .map_err(|e| AccountError::new("internal", e.to_string()))?
}

/// Creates a profile copied from another device: same `profile_id` and username, a new
/// password set here. Refused when either already exists on this device (DESIGN.md §9.3.1).
pub(crate) fn create_imported<R: Runtime>(
    app: &AppHandle<R>,
    profile_id: &str,
    username: &str,
    password: &str,
) -> Result<AccountSummary, AccountError> {
    if !is_hex_id(profile_id) {
        return Err(AccountError::new(
            "invalid",
            "The other device sent a bad profile.",
        ));
    }
    let username = checked_username(username)?;
    insert_account(
        app,
        username.clone(),
        username,
        serde_json::json!({ "kind": "none" }),
        Style::Handheld,
        Some(password),
        Some(profile_id.to_string()),
    )
}

/// The copy is in: the profile is complete and stays.
pub(crate) fn finish_import<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<(), AccountError> {
    let root = data_dir(app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let mut reg = load(&root)?;
    if let Some(a) = reg.accounts.iter_mut().find(|a| a.id == id) {
        a.importing = false;
        save(&root, &reg)?;
    }
    Ok(())
}

/// Removes what an import that was cut off (the app closed or the power went) left behind.
/// Only at start, when no import can be running.
pub(crate) fn drop_half_imported<R: Runtime>(app: &AppHandle<R>) -> Result<(), AccountError> {
    let root = data_dir(app)?;
    let cut_off: Vec<String> = {
        let lock = app.state::<RegistryLock>();
        let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        let reg = load(&root)?;
        let half = reg.accounts.into_iter().filter(|a| a.importing);
        half.map(|a| a.id).collect()
    };
    cut_off.iter().try_for_each(|id| remove_imported(app, id))
}

/// Undoes `create_imported` when the copy then fails, so the import can be tried again
/// instead of leaving an empty profile that blocks the next try. Only that account's own
/// folder is removed; a first account uses the data root, which is left as it was.
pub(crate) fn remove_imported<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
) -> Result<(), AccountError> {
    let root = data_dir(app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let mut reg = load(&root)?;
    let Some(idx) = reg.accounts.iter().position(|a| a.id == id) else {
        return Ok(());
    };
    {
        let db = app.state::<DbState>();
        let mut open = db.lock();
        if open.as_ref().is_some_and(|s| s.id == id) {
            *open = None;
        }
    }
    let rel = checked_dir(&reg.accounts[idx])?.to_string();
    reg.accounts.remove(idx);
    if reg.last_used.as_deref() == Some(id) {
        reg.last_used = None;
    }
    save(&root, &reg)?;
    if !rel.is_empty() {
        // Best effort: a file still held open only wastes space, it is no longer listed.
        let _ = std::fs::remove_dir_all(root.join(rel));
    }
    Ok(())
}

fn insert_account<R: Runtime>(
    app: &AppHandle<R>,
    username: String,
    nickname: String,
    avatar: Value,
    style: Style,
    password: Option<&str>,
    imported_profile_id: Option<String>,
) -> Result<AccountSummary, AccountError> {
    let password_hash = match password {
        Some(p) => Some(hash_password(checked_password(p)?)?),
        None => None,
    };
    {
        let root = data_dir(app)?;
        let lock = app.state::<RegistryLock>();
        let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = load(&root)?;
        if reg
            .accounts
            .iter()
            .any(|a| a.username == username || Some(&a.profile_id) == imported_profile_id.as_ref())
        {
            return Err(match imported_profile_id {
                Some(_) => AccountError::new(
                    "similar_exists",
                    "A similar profile already exists on this device",
                ),
                None => AccountError::new("taken", "That username is already used on this device."),
            });
        }
        if reg.accounts.len() >= MAX_ACCOUNTS {
            return Err(AccountError::new(
                "invalid",
                "This device has too many accounts.",
            ));
        }
        let id = new_id()?;
        // Only the very first account takes over the data folder's existing file.
        let dir = if reg.accounts.is_empty() {
            String::new()
        } else {
            format!("accounts/{id}")
        };
        let importing = imported_profile_id.is_some();
        let mut account = Account {
            id: id.clone(),
            profile_id: match imported_profile_id {
                Some(p) => p,
                None => new_id()?,
            },
            importing,
            username,
            nickname,
            avatar,
            style,
            dir,
            password_hash,
            recovery_hash: None,
            backup_keys: None,
            failed_attempts: 0,
            locked_until_ms: 0,
            created_at_ms: now_ms(),
        };
        let backup = unlock_backup(&mut account, password)?;
        let session = open_session(&root, &account, backup)?;
        let summary = AccountSummary::from(&account);
        reg.accounts.push(account);
        reg.last_used = Some(id);
        save(&root, &reg)?;
        *app.state::<DbState>().lock() = Some(session);
        Ok(summary)
    }
}

/// Opens an account, after its password when it has one.
#[tauri::command]
pub async fn account_open<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    password: Option<String>,
) -> Result<(), AccountError> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = data_dir(&app)?;
        let lock = app.state::<RegistryLock>();
        let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = load(&root)?;
        let idx = reg
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
        check_password(&root, &mut reg, idx, password.as_deref())?;
        let backup = unlock_backup(&mut reg.accounts[idx], password.as_deref())?;
        let session = open_session(&root, &reg.accounts[idx], backup)?;
        reg.last_used = Some(id);
        save(&root, &reg)?;
        *app.state::<DbState>().lock() = Some(session);
        Ok(())
    })
    .await
    .map_err(|e| AccountError::new("internal", e.to_string()))?
}

/// Closes the open account (switching or locking). Its database closes with the last handle.
#[tauri::command]
pub fn account_close<R: Runtime>(app: AppHandle<R>) {
    *app.state::<DbState>().lock() = None;
    #[cfg(windows)]
    crate::agents::profile_closed(&app);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePatch {
    nickname: Option<String>,
    avatar: Option<Value>,
    style: Option<Style>,
}

/// Changes the open account's own profile; no other account can be touched from here.
#[tauri::command]
pub fn account_update<R: Runtime>(
    app: AppHandle<R>,
    patch: ProfilePatch,
) -> Result<AccountSummary, AccountError> {
    let current = current_id(&app)?;
    let root = data_dir(&app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let mut reg = load(&root)?;
    let a = reg
        .accounts
        .iter_mut()
        .find(|a| a.id == current)
        .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
    if let Some(n) = &patch.nickname {
        a.nickname = checked_nickname(n)?;
    }
    if let Some(v) = &patch.avatar {
        a.avatar = checked_avatar(v)?;
    }
    if let Some(s) = patch.style {
        a.style = s;
    }
    let summary = AccountSummary::from(&*a);
    save(&root, &reg)?;
    Ok(summary)
}

/// Sets, changes or removes the open account's password; the current one is needed first.
#[tauri::command]
pub async fn account_set_password<R: Runtime>(
    app: AppHandle<R>,
    current: Option<String>,
    next: Option<String>,
) -> Result<(), AccountError> {
    tauri::async_runtime::spawn_blocking(move || {
        let id = current_id(&app)?;
        let next_hash = match next.as_deref() {
            Some(p) => Some(hash_password(checked_password(p)?)?),
            None => None,
        };
        let root = data_dir(&app)?;
        let lock = app.state::<RegistryLock>();
        let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = load(&root)?;
        let idx = reg
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
        check_password(&root, &mut reg, idx, current.as_deref())?;
        let a = &mut reg.accounts[idx];
        let unlocked = unlock_backup(a, current.as_deref())?;
        // The same backup key under the new password, so older backups still open with it
        // or the recovery key. No password: backups go back to plain files.
        let backup = match next.as_deref() {
            Some(n) => {
                let (key, mut slots) = match unlocked {
                    Some(x) => x,
                    None => vault::new_slots(n).map_err(vault_err)?,
                };
                slots.password = vault::wrap(&key, &slots.key_id, n).map_err(vault_err)?;
                Some((key, slots))
            }
            None => None,
        };
        a.backup_keys = backup.as_ref().map(|(_, s)| s.clone());
        a.password_hash = next_hash;
        save(&root, &reg)?;
        set_session_backup(&app, &id, backup);
        Ok(())
    })
    .await
    .map_err(|e| AccountError::new("internal", e.to_string()))?
}

/// Makes a new recovery key for the open, password-locked account and returns it once; only
/// its hash is kept. A new key replaces the old one. Sync stays off until this has run.
#[tauri::command]
pub async fn account_create_recovery_key<R: Runtime>(
    app: AppHandle<R>,
    password: String,
) -> Result<String, AccountError> {
    tauri::async_runtime::spawn_blocking(move || {
        let id = current_id(&app)?;
        let root = data_dir(&app)?;
        let lock = app.state::<RegistryLock>();
        let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = load(&root)?;
        let idx = reg
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
        if reg.accounts[idx].password_hash.is_none() {
            return Err(AccountError::new(
                "no_password",
                "Set a password before making a recovery key.",
            ));
        }
        check_password(&root, &mut reg, idx, Some(&password))?;
        let key = new_recovery_key()?;
        let typed = normalised_recovery_key(&key)?;
        let a = &mut reg.accounts[idx];
        let (backup_key, mut slots) = unlock_backup(a, Some(&password))?
            .ok_or_else(|| AccountError::new("internal", "The backup key is missing."))?;
        slots.recovery = Some(vault::wrap(&backup_key, &slots.key_id, &typed).map_err(vault_err)?);
        a.backup_keys = Some(slots.clone());
        a.recovery_hash = Some(hash_password(&typed)?);
        save(&root, &reg)?;
        set_session_backup(&app, &id, Some((backup_key, slots)));
        Ok(key)
    })
    .await
    .map_err(|e| AccountError::new("internal", e.to_string()))?
}

/// Sets a new password on a locked account with its recovery key, for a forgotten password.
/// Works from the sign-in screen, so no account needs to be open.
#[tauri::command]
pub async fn account_reset_password<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    recovery_key: String,
    next: String,
) -> Result<(), AccountError> {
    tauri::async_runtime::spawn_blocking(move || {
        let next_hash = hash_password(checked_password(&next)?)?;
        let root = data_dir(&app)?;
        let lock = app.state::<RegistryLock>();
        let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = load(&root)?;
        reset_password(&root, &mut reg, &id, &recovery_key, &next, next_hash)
    })
    .await
    .map_err(|e| AccountError::new("internal", e.to_string()))?
}

fn reset_password(
    root: &Path,
    reg: &mut Registry,
    id: &str,
    recovery_key: &str,
    next: &str,
    next_hash: String,
) -> Result<(), AccountError> {
    let idx = reg
        .accounts
        .iter()
        .position(|a| a.id == id)
        .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
    let Some(stored) = reg.accounts[idx].recovery_hash.clone() else {
        return Err(AccountError::new(
            "no_recovery_key",
            "This account has no recovery key.",
        ));
    };
    // A malformed key still counts as a wrong guess.
    let given = normalised_recovery_key(recovery_key).ok();
    check_secret(
        root,
        reg,
        idx,
        given.as_deref(),
        &stored,
        "That recovery key is not right.",
    )?;
    let a = &mut reg.accounts[idx];
    // Rewrap the backup key under the new password. Without a recovery wrap the key is lost
    // with the old password; the next sign-in makes a new one and older backups need the
    // old password.
    a.backup_keys = match (a.backup_keys.take(), given.as_deref()) {
        (Some(mut s), Some(typed)) => match s
            .recovery
            .as_ref()
            .map(|r| vault::unwrap(r, &s.key_id, typed))
        {
            Some(Ok(k)) => {
                s.password = vault::wrap(&k, &s.key_id, next).map_err(vault_err)?;
                Some(s)
            }
            _ => None,
        },
        _ => None,
    };
    a.password_hash = Some(next_hash);
    save(root, reg)
}

/// What a person types to confirm a delete; checked here too, not only in the webview.
const DELETE_WORD: &str = "DELETE";

/// The adopted first account shares the data folder with the account list and the device's
/// sync key, so only these entries of that folder are its own.
const ROOT_ACCOUNT_FILES: &[&str] = &[
    "azu.sqlite",
    "azu.sqlite-wal",
    "azu.sqlite-shm",
    "azu.sqlite-journal",
    "snapshots",
    "pre-restore",
    "last-backup-utc",
    "last-backup-version",
    "backup-folder",
    crate::cloud::ACCOUNT_FILE,
    crate::cloud::KEY_FILE,
    crate::cloud::JOIN_FILE,
    #[cfg(windows)]
    azu_agents::store::FILE,
];

/// Deletes the open account: its files, then its entry in the list. Needs `DELETE` typed and,
/// for a locked profile, its password, which counts toward the same wrong-guess lockout.
#[tauri::command]
pub async fn account_delete<R: Runtime>(
    app: AppHandle<R>,
    confirm: String,
    password: Option<String>,
) -> Result<(), AccountError> {
    tauri::async_runtime::spawn_blocking(move || {
        if confirm != DELETE_WORD {
            return Err(AccountError::new("invalid", "Type DELETE to confirm."));
        }
        let id = current_id(&app)?;
        let root = data_dir(&app)?;
        let lock = app.state::<RegistryLock>();
        let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = load(&root)?;
        let idx = reg
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
        check_password(&root, &mut reg, idx, password.as_deref())?;
        // Close the database first: Windows can not delete a file that is still open.
        let delete = || {
            *app.state::<DbState>().lock() = None;
            delete_account(&root, &mut reg, idx)
        };
        #[cfg(windows)]
        return crate::agents::delete_account(&app, &id, delete);
        #[cfg(not(windows))]
        {
            let mut delete = delete;
            delete()
        }
    })
    .await
    .map_err(|e| AccountError::new("internal", e.to_string()))?
}

fn delete_account(root: &Path, reg: &mut Registry, idx: usize) -> Result<(), AccountError> {
    let rel = checked_dir(&reg.accounts[idx])?.to_string();
    if rel.is_empty() {
        // These must go before the entry does: left behind, the next first account on this
        // device would adopt them as "earlier data".
        for name in ROOT_ACCOUNT_FILES {
            remove_path(&root.join(name)).map_err(|e| {
                AccountError::new(
                    "busy",
                    format!("Could not delete this profile's files ({e}). Restart the app and try again."),
                )
            })?;
        }
    }
    let id = reg.accounts.remove(idx).id;
    if reg.last_used.as_deref() == Some(id.as_str()) {
        reg.last_used = None;
    }
    save(root, reg)?;
    if !rel.is_empty() {
        // No longer listed, so a folder that will not go only wastes space.
        let _ = remove_path(&root.join(rel));
    }
    Ok(())
}

/// A file or folder, gone when this returns Ok. Retries briefly: a command that started before
/// the close may still hold the database for a moment.
fn remove_path(path: &Path) -> std::io::Result<()> {
    let mut last = Ok(());
    for _ in 0..20 {
        let r = match std::fs::symlink_metadata(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => Err(e),
            Ok(m) if m.is_dir() => std::fs::remove_dir_all(path),
            Ok(_) => std::fs::remove_file(path),
        };
        match r {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => last = Err(e),
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    last
}

/// Who this device is in a sync session, after the open profile's password. Fails closed:
/// a profile without a password or recovery key cannot show or scan a sync code.
pub(crate) fn sync_identity<R: Runtime>(
    app: &AppHandle<R>,
    password: &str,
) -> Result<(String, String), AccountError> {
    let id = current_id(app)?;
    let root = data_dir(app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let mut reg = load(&root)?;
    let idx = reg
        .accounts
        .iter()
        .position(|a| a.id == id)
        .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
    let a = &reg.accounts[idx];
    if a.password_hash.is_none() {
        return Err(AccountError::new(
            "no_password",
            "Set a password before syncing.",
        ));
    }
    if a.recovery_hash.is_none() {
        return Err(AccountError::new(
            "no_recovery_key",
            "Save a recovery key before syncing.",
        ));
    }
    check_password(&root, &mut reg, idx, Some(password))?;
    let a = &reg.accounts[idx];
    Ok((a.profile_id.clone(), a.username.clone()))
}

/// The open profile's password, before assistant access is turned on or widened, or online
/// data is deleted. A profile without a password has nothing to ask.
pub(crate) fn confirm_password<R: Runtime>(
    app: &AppHandle<R>,
    password: Option<&str>,
) -> Result<String, AccountError> {
    let id = current_id(app)?;
    let root = data_dir(app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let mut reg = load(&root)?;
    let idx = reg
        .accounts
        .iter()
        .position(|a| a.id == id)
        .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
    check_password(&root, &mut reg, idx, password)?;
    Ok(id)
}

/// The open profile as cloud sync sees it.
pub(crate) struct CloudProfile {
    pub account_id: String,
    pub profile_id: String,
    pub username: String,
    pub dir: PathBuf,
    has_password: bool,
}

impl CloudProfile {
    /// Only a password-locked profile syncs online. The online copy has its own sync key, so a
    /// password recovery key is not needed for it.
    pub fn require_sync_allowed(&self) -> Result<(), AccountError> {
        if !self.has_password {
            return Err(AccountError::new(
                "no_password",
                "Set a password before syncing.",
            ));
        }
        Ok(())
    }
}

pub(crate) fn cloud_profile<R: Runtime>(app: &AppHandle<R>) -> Result<CloudProfile, AccountError> {
    let (id, dir) = app
        .state::<DbState>()
        .lock()
        .as_ref()
        .map(|s| (s.id.clone(), s.dir.clone()))
        .ok_or_else(|| AccountError::new("locked", "No account is open."))?;
    let root = data_dir(app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let reg = load(&root)?;
    let a = reg
        .accounts
        .iter()
        .find(|a| a.id == id)
        .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
    Ok(CloudProfile {
        profile_id: a.profile_id.clone(),
        username: a.username.clone(),
        has_password: a.password_hash.is_some(),
        account_id: id,
        dir,
    })
}

/// Gives a local profile the id of the profile it joined in the cloud, so both devices are
/// the same profile from then on. The list as it was is kept beside the new one.
pub(crate) fn adopt_profile_id<R: Runtime>(
    app: &AppHandle<R>,
    account_id: &str,
    profile_id: &str,
) -> Result<(), AccountError> {
    let root = data_dir(app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let mut reg = load(&root)?;
    adopt(&root, &mut reg, account_id, profile_id)
}

fn adopt(
    root: &Path,
    reg: &mut Registry,
    account_id: &str,
    profile_id: &str,
) -> Result<(), AccountError> {
    if !is_hex_id(profile_id) {
        return Err(AccountError::new(
            "invalid",
            "That profile id is not valid.",
        ));
    }
    if reg
        .accounts
        .iter()
        .any(|a| a.id != account_id && a.profile_id == profile_id)
    {
        return Err(AccountError::new(
            "similar_exists",
            "This profile is already on this device, under another account.",
        ));
    }
    let a = reg
        .accounts
        .iter_mut()
        .find(|a| a.id == account_id)
        .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
    let file = root.join(REGISTRY);
    std::fs::copy(&file, file.with_extension("json.before-cloud-join")).map_err(io)?;
    a.profile_id = profile_id.to_owned();
    save(root, reg)
}

/// The open profile's password, under the same wrong-guess lockout as unlocking. Fails closed
/// for a profile without one.
pub(crate) fn check_current_password<R: Runtime>(
    app: &AppHandle<R>,
    password: &str,
) -> Result<(), AccountError> {
    let id = current_id(app)?;
    let root = data_dir(app)?;
    let lock = app.state::<RegistryLock>();
    let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
    let mut reg = load(&root)?;
    let idx = reg
        .accounts
        .iter()
        .position(|a| a.id == id)
        .ok_or_else(|| AccountError::new("not_found", "That account no longer exists."))?;
    if reg.accounts[idx].password_hash.is_none() {
        return Err(AccountError::new(
            "no_password",
            "Set a password before syncing.",
        ));
    }
    check_password(&root, &mut reg, idx, Some(password))
}

impl AccountError {
    pub(crate) fn code(&self) -> &'static str {
        self.code
    }
    pub(crate) fn message(&self) -> &str {
        &self.message
    }
}

fn current_id<R: Runtime>(app: &AppHandle<R>) -> Result<String, AccountError> {
    app.state::<DbState>()
        .lock()
        .as_ref()
        .map(|s| s.id.clone())
        .ok_or_else(|| AccountError::new("locked", "No account is open."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_are_normalised_and_checked() {
        assert_eq!(checked_username("  Neo_99 ").unwrap(), "neo_99");
        assert!(checked_username("ab").is_err());
        assert!(checked_username("bad name").is_err());
        assert!(checked_username(".dot").is_err());
        assert!(checked_username("ünïcode").is_err());
    }

    #[test]
    fn avatars_pass_only_in_known_shapes() {
        assert!(checked_avatar(&serde_json::json!({"kind": "preset", "id": "kira"})).is_ok());
        assert!(checked_avatar(&serde_json::json!({"kind": "preset", "id": "../x"})).is_err());
        let ok = serde_json::json!({"kind": "image", "dataUrl": "data:image/png;base64,AAAA"});
        assert!(checked_avatar(&ok).is_ok());
        let script = serde_json::json!({"kind": "image", "dataUrl": "javascript:alert(1)"});
        assert!(checked_avatar(&script).is_err());
        let svg = serde_json::json!({"kind": "image", "dataUrl": "data:image/svg+xml;base64,AA"});
        assert!(checked_avatar(&svg).is_err());
        let framed = serde_json::json!({"kind": "none", "frame": "orbit"});
        assert_eq!(checked_avatar(&framed).unwrap(), framed);
        assert!(checked_avatar(&serde_json::json!({"kind": "none", "frame": "a b"})).is_err());
    }

    #[test]
    fn passwords_hash_and_verify() {
        let h = hash_password("correct horse").unwrap();
        assert!(h.starts_with("$argon2id$"));
        assert!(password_matches("correct horse", &h));
        assert!(!password_matches("wrong horse", &h));
        assert!(checked_password("12345").is_err());
    }

    fn account(password: Option<&str>) -> Account {
        Account {
            importing: false,
            id: "0123456789abcdef0123456789abcdef".into(),
            profile_id: "fedcba9876543210fedcba9876543210".into(),
            username: "neo".into(),
            nickname: "Neo".into(),
            avatar: serde_json::json!({"kind": "none"}),
            style: Style::Neon,
            dir: String::new(),
            password_hash: password.map(|p| hash_password(p).unwrap()),
            recovery_hash: None,
            backup_keys: None,
            failed_attempts: 0,
            locked_until_ms: 0,
            created_at_ms: 0,
        }
    }

    #[test]
    fn wrong_guesses_lock_out_and_persist() {
        let tmp = tempfile::tempdir().unwrap();
        let mut reg = Registry {
            version: 1,
            last_used: None,
            accounts: vec![account(Some("secret1"))],
        };
        for _ in 0..FREE_ATTEMPTS {
            let e = check_password(tmp.path(), &mut reg, 0, Some("nope")).unwrap_err();
            assert_eq!(e.code, "wrong_password");
        }
        // Even the right password waits once locked out.
        let e = check_password(tmp.path(), &mut reg, 0, Some("secret1")).unwrap_err();
        assert_eq!(e.code, "locked_out");
        let saved = load(tmp.path()).unwrap();
        assert_eq!(saved.accounts[0].failed_attempts, FREE_ATTEMPTS);
        assert!(saved.accounts[0].locked_until_ms > now_ms());
    }

    #[test]
    fn no_password_means_open_and_missing_password_is_wrong() {
        let tmp = tempfile::tempdir().unwrap();
        let mut reg = Registry {
            version: 1,
            last_used: None,
            accounts: vec![account(None), account(Some("secret1"))],
        };
        assert!(check_password(tmp.path(), &mut reg, 0, None).is_ok());
        assert!(check_password(tmp.path(), &mut reg, 1, None).is_err());
        assert!(check_password(tmp.path(), &mut reg, 1, Some("secret1")).is_ok());
    }

    #[test]
    fn a_damaged_registry_is_an_error_not_empty() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join(REGISTRY), b"{not json").unwrap();
        assert_eq!(load(tmp.path()).unwrap_err().code, "corrupt");
        assert!(
            load(&tmp.path().join("missing"))
                .unwrap()
                .accounts
                .is_empty()
        );
    }

    #[test]
    fn only_written_dir_shapes_are_trusted() {
        let mut a = account(None);
        assert!(checked_dir(&a).is_ok());
        a.dir = format!("accounts/{}", a.id);
        assert!(checked_dir(&a).is_ok());
        a.dir = "../../elsewhere".into();
        assert!(checked_dir(&a).is_err());
    }

    #[test]
    fn website_profiles_are_copied_once_without_their_sign_ins() {
        let tmp = tempfile::tempdir().unwrap();
        let (from, to) = (tmp.path().join("website"), tmp.path().join("store"));
        assert!(!copy_profiles(&from, &to).unwrap());

        // A list that can't be read stops the copy; it is not taken for "no profiles".
        std::fs::create_dir_all(&from).unwrap();
        std::fs::write(from.join(REGISTRY), b"{").unwrap();
        match copy_profiles(&from, &to) {
            Err(CopyError::Failed(why)) => assert_eq!(why, "The account list is damaged."),
            other => panic!("copied from a damaged list: {other:?}"),
        }
        assert!(load(&to).unwrap().accounts.is_empty());

        let mut second = account(Some("secret1"));
        second.id = "00000000000000000000000000000002".into();
        second.dir = format!("accounts/{}", second.id);
        let mut cut_off = account(None);
        cut_off.id = "00000000000000000000000000000003".into();
        cut_off.dir = format!("accounts/{}", cut_off.id);
        cut_off.importing = true;
        let dir = second.dir.clone();
        std::fs::create_dir_all(from.join(&dir)).unwrap();
        std::fs::write(from.join("azu.sqlite"), b"first").unwrap();
        std::fs::write(from.join("azu.sqlite-wal"), b"log").unwrap();
        std::fs::write(from.join("cloud-sync.sealed"), b"key").unwrap();
        std::fs::write(from.join(&dir).join("azu.sqlite"), b"second").unwrap();
        let reg = Registry {
            version: REGISTRY_VERSION,
            last_used: Some(second.id.clone()),
            accounts: vec![account(None), second, cut_off],
        };
        save(&from, &reg).unwrap();
        // What a copy that was cut off may have left.
        std::fs::create_dir_all(to.join(&dir)).unwrap();
        std::fs::write(to.join(&dir).join("azu.sqlite-wal"), b"old").unwrap();

        assert!(copy_profiles(&from, &to).unwrap());
        assert_eq!(std::fs::read(to.join("azu.sqlite")).unwrap(), b"first");
        assert_eq!(std::fs::read(to.join("azu.sqlite-wal")).unwrap(), b"log");
        assert!(!to.join("cloud-sync.sealed").exists());
        let copied = to.join(&dir);
        assert_eq!(std::fs::read(copied.join("azu.sqlite")).unwrap(), b"second");
        assert!(!copied.join("azu.sqlite-wal").exists());
        let got = load(&to).unwrap();
        assert_eq!(got.accounts.len(), 2);
        assert_eq!(got.last_used, reg.last_used);

        // From now on the two are apart.
        std::fs::write(from.join("azu.sqlite"), b"later").unwrap();
        assert!(!copy_profiles(&from, &to).unwrap());
        assert_eq!(std::fs::read(to.join("azu.sqlite")).unwrap(), b"first");
    }

    #[test]
    fn version_1_registry_gets_profile_ids_once() {
        let tmp = tempfile::tempdir().unwrap();
        let v1 = r#"{"version":1,"lastUsed":null,"accounts":[{"id":"0123456789abcdef0123456789abcdef","username":"neo","nickname":"Neo","avatar":{"kind":"none"},"style":"neon","dir":"","passwordHash":null,"createdAtMs":0}]}"#;
        std::fs::write(tmp.path().join(REGISTRY), v1).unwrap();
        let first = load(tmp.path()).unwrap();
        assert_eq!(first.version, REGISTRY_VERSION);
        let pid = first.accounts[0].profile_id.clone();
        assert!(is_hex_id(&pid));
        // Saved, so the id is stable across loads.
        assert_eq!(load(tmp.path()).unwrap().accounts[0].profile_id, pid);
    }

    #[test]
    fn newer_registry_and_bad_profile_ids_are_refused() {
        let mut reg = Registry {
            version: REGISTRY_VERSION + 1,
            last_used: None,
            accounts: vec![],
        };
        assert!(migrate(&mut reg).is_err());
        let mut a = account(None);
        a.profile_id = "../x".into();
        let mut reg = Registry {
            version: REGISTRY_VERSION,
            last_used: None,
            accounts: vec![a],
        };
        assert!(migrate(&mut reg).is_err());
    }

    #[test]
    fn deleting_the_first_account_removes_only_its_own_files() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for f in [
            "azu.sqlite",
            "azu.sqlite-wal",
            "last-backup-utc",
            "sync-device.key",
        ] {
            std::fs::write(root.join(f), b"x").unwrap();
        }
        std::fs::create_dir_all(root.join("snapshots")).unwrap();
        let mut second = account(None);
        second.id = "abcdefabcdefabcdefabcdefabcdefab".into();
        second.dir = format!("accounts/{}", second.id);
        std::fs::create_dir_all(root.join(&second.dir)).unwrap();
        std::fs::write(root.join(&second.dir).join("azu.sqlite"), b"y").unwrap();
        let first = account(None);
        let first_id = first.id.clone();
        let mut reg = Registry {
            version: REGISTRY_VERSION,
            last_used: Some(first_id.clone()),
            accounts: vec![first, second.clone()],
        };
        save(root, &reg).unwrap();

        delete_account(root, &mut reg, 0).unwrap();
        assert!(!root.join("azu.sqlite").exists());
        assert!(!root.join("azu.sqlite-wal").exists());
        assert!(!root.join("snapshots").exists());
        assert!(!root.join("last-backup-utc").exists());
        // The device's sync key, the list and the other profile stay.
        assert!(root.join("sync-device.key").exists());
        assert!(root.join(&second.dir).join("azu.sqlite").exists());
        let saved = load(root).unwrap();
        assert_eq!(saved.accounts.len(), 1);
        assert_eq!(saved.accounts[0].id, second.id);
        assert_eq!(saved.last_used, None);

        let mut reg = saved;
        delete_account(root, &mut reg, 0).unwrap();
        assert!(!root.join(&second.dir).exists());
        assert!(load(root).unwrap().accounts.is_empty());
    }

    #[test]
    fn a_joined_profile_takes_the_cloud_id_and_keeps_the_old_list() {
        let tmp = tempfile::tempdir().unwrap();
        let mut other = account(None);
        other.id = "abcdefabcdefabcdefabcdefabcdefab".into();
        other.profile_id = "1".repeat(32);
        let mine = account(None);
        let (id, old) = (mine.id.clone(), mine.profile_id.clone());
        let mut reg = Registry {
            version: REGISTRY_VERSION,
            last_used: None,
            accounts: vec![mine, other],
        };
        save(tmp.path(), &reg).unwrap();
        let e = adopt(tmp.path(), &mut reg, &id, &"1".repeat(32)).unwrap_err();
        assert_eq!(e.code, "similar_exists");
        adopt(tmp.path(), &mut reg, &id, &"2".repeat(32)).unwrap();
        assert_eq!(
            load(tmp.path()).unwrap().accounts[0].profile_id,
            "2".repeat(32)
        );
        let kept = std::fs::read_to_string(tmp.path().join("accounts.json.before-cloud-join"));
        assert!(kept.unwrap().contains(&old));
    }

    #[test]
    fn recovery_keys_round_trip_through_typing() {
        let key = new_recovery_key().unwrap();
        assert_eq!(key.len(), 29);
        let norm = normalised_recovery_key(&key).unwrap();
        let typed = key.to_lowercase().replace('-', " ").replace('0', "o");
        assert_eq!(normalised_recovery_key(&typed).unwrap(), norm);
        assert!(normalised_recovery_key("short").is_err());
        assert!(normalised_recovery_key(&format!("{key}!")).is_err());
    }

    #[test]
    fn recovery_key_resets_password_and_wrong_keys_count() {
        let tmp = tempfile::tempdir().unwrap();
        let key = new_recovery_key().unwrap();
        let mut a = account(Some("old password"));
        a.recovery_hash = Some(hash_password(&normalised_recovery_key(&key).unwrap()).unwrap());
        let id = a.id.clone();
        let mut reg = Registry {
            version: REGISTRY_VERSION,
            last_used: None,
            accounts: vec![a],
        };
        let next = hash_password("new password").unwrap();
        let e = reset_password(
            tmp.path(),
            &mut reg,
            &id,
            "garbage",
            "new password",
            next.clone(),
        )
        .unwrap_err();
        assert_eq!(e.code, "wrong_password");
        assert_eq!(reg.accounts[0].failed_attempts, 1);
        reset_password(
            tmp.path(),
            &mut reg,
            &id,
            &key.to_lowercase(),
            "new password",
            next,
        )
        .unwrap();
        assert!(check_password(tmp.path(), &mut reg, 0, Some("new password")).is_ok());
        assert_eq!(reg.accounts[0].failed_attempts, 0);
    }

    #[test]
    fn no_recovery_key_means_no_reset() {
        let tmp = tempfile::tempdir().unwrap();
        let a = account(Some("old password"));
        let id = a.id.clone();
        let mut reg = Registry {
            version: REGISTRY_VERSION,
            last_used: None,
            accounts: vec![a],
        };
        let e = reset_password(tmp.path(), &mut reg, &id, "x", "", String::new()).unwrap_err();
        assert_eq!(e.code, "no_recovery_key");
    }

    #[test]
    fn the_backup_key_survives_password_change_by_recovery_key() {
        let tmp = tempfile::tempdir().unwrap();
        let key = new_recovery_key().unwrap();
        let typed = normalised_recovery_key(&key).unwrap();
        let mut a = account(Some("old password"));
        let (backup_key, mut slots) = unlock_backup(&mut a, Some("old password"))
            .unwrap()
            .unwrap();
        slots.recovery = Some(vault::wrap(&backup_key, &slots.key_id, &typed).unwrap());
        a.backup_keys = Some(slots.clone());
        a.recovery_hash = Some(hash_password(&typed).unwrap());
        let id = a.id.clone();
        let mut reg = Registry {
            version: REGISTRY_VERSION,
            last_used: None,
            accounts: vec![a],
        };
        let next = hash_password("new password").unwrap();
        // The online sync files do not depend on either password secret.
        let cloud = [
            crate::cloud::ACCOUNT_FILE,
            crate::cloud::KEY_FILE,
            crate::cloud::JOIN_FILE,
        ];
        for file in cloud {
            std::fs::write(tmp.path().join(file), b"sealed").unwrap();
        }
        reset_password(tmp.path(), &mut reg, &id, &key, "new password", next).unwrap();
        for file in cloud {
            assert_eq!(std::fs::read(tmp.path().join(file)).unwrap(), b"sealed");
        }
        let (k, s) = unlock_backup(&mut reg.accounts[0], Some("new password"))
            .unwrap()
            .unwrap();
        assert_eq!(s.key_id, slots.key_id);
        assert_eq!(*k, *backup_key);
        assert!(vault::unwrap(&s.password, &s.key_id, "old password").is_err());
    }

    #[test]
    fn no_password_means_no_backup_key() {
        let mut a = account(None);
        assert!(unlock_backup(&mut a, Some("anything")).unwrap().is_none());
        assert!(a.backup_keys.is_none());
    }
}
