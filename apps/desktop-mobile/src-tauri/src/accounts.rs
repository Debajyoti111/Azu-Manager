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
use argon2::password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash};
use azu_db::Db;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use crate::now_ms;

const REGISTRY: &str = "accounts.json";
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
    Neon,
    Minimal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    id: String,
    username: String,
    nickname: String,
    /// The webview's AvatarPref, checked by `checked_avatar` before it is stored.
    avatar: Value,
    style: Style,
    /// Relative to the data folder: "" for the adopted first account, else `accounts/<id>`.
    dir: String,
    password_hash: Option<String>,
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
    id: String,
    username: String,
    nickname: String,
    avatar: Value,
    style: Style,
    has_password: bool,
}

impl From<&Account> for AccountSummary {
    fn from(a: &Account) -> Self {
        AccountSummary {
            id: a.id.clone(),
            username: a.username.clone(),
            nickname: a.nickname.clone(),
            avatar: a.avatar.clone(),
            style: a.style.clone(),
            has_password: a.password_hash.is_some(),
        }
    }
}

/// The open account, if any. Every database command goes through it.
pub struct Session {
    pub id: String,
    pub dir: PathBuf,
    pub db: Result<Db, String>,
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
    match v.get("kind").and_then(Value::as_str) {
        Some("none") => Ok(serde_json::json!({ "kind": "none" })),
        Some("preset") => {
            let id = v.get("id").and_then(Value::as_str).ok_or_else(bad)?;
            let ok = (1..=32).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
            if ok {
                Ok(serde_json::json!({ "kind": "preset", "id": id }))
            } else {
                Err(bad())
            }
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
            if ok {
                Ok(serde_json::json!({ "kind": "image", "dataUrl": url }))
            } else {
                Err(bad())
            }
        }
        _ => Err(bad()),
    }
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
    let id_ok = a.id.len() == 32 && a.id.bytes().all(|b| b.is_ascii_hexdigit());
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
/// file can not be used to start over and adopt someone's data.
fn load(dir: &Path) -> Result<Registry, AccountError> {
    match std::fs::read(dir.join(REGISTRY)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| AccountError::new("corrupt", "The account list is damaged.")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Registry {
            version: 1,
            ..Registry::default()
        }),
        Err(e) => Err(io(e)),
    }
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

fn open_session(root: &Path, a: &Account) -> Result<Session, AccountError> {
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
    })
}

/// Wrong-guess bookkeeping, saved before the answer goes back so a restart does not reset it.
fn check_password(
    root: &Path,
    reg: &mut Registry,
    idx: usize,
    password: Option<&str>,
) -> Result<(), AccountError> {
    let now = now_ms();
    let a = &reg.accounts[idx];
    let Some(stored) = a.password_hash.clone() else {
        return Ok(());
    };
    if a.locked_until_ms > now {
        return Err(AccountError {
            code: "locked_out",
            message: "Too many wrong tries. Wait, then try again.".into(),
            retry_after_ms: Some(a.locked_until_ms - now),
        });
    }
    if password.is_some_and(|p| password_matches(p, &stored)) {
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
    Err(AccountError::new(
        "wrong_password",
        "That password is not right.",
    ))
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
        let password_hash = match input.password.as_deref() {
            Some(p) => Some(hash_password(checked_password(p)?)?),
            None => None,
        };
        let root = data_dir(&app)?;
        let lock = app.state::<RegistryLock>();
        let _guard = lock.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut reg = load(&root)?;
        if reg.accounts.iter().any(|a| a.username == username) {
            return Err(AccountError::new(
                "taken",
                "That username is already used on this device.",
            ));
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
        let account = Account {
            id: id.clone(),
            username,
            nickname,
            avatar,
            style: input.style,
            dir,
            password_hash,
            failed_attempts: 0,
            locked_until_ms: 0,
            created_at_ms: now_ms(),
        };
        let session = open_session(&root, &account)?;
        let summary = AccountSummary::from(&account);
        reg.accounts.push(account);
        reg.last_used = Some(id);
        save(&root, &reg)?;
        *app.state::<DbState>().lock() = Some(session);
        Ok(summary)
    })
    .await
    .map_err(|e| AccountError::new("internal", e.to_string()))?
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
        let session = open_session(&root, &reg.accounts[idx])?;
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
pub fn account_close(state: tauri::State<'_, DbState>) {
    *state.lock() = None;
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
        reg.accounts[idx].password_hash = next_hash;
        save(&root, &reg)
    })
    .await
    .map_err(|e| AccountError::new("internal", e.to_string()))?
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
            id: "0123456789abcdef0123456789abcdef".into(),
            username: "neo".into(),
            nickname: "Neo".into(),
            avatar: serde_json::json!({"kind": "none"}),
            style: Style::Neon,
            dir: String::new(),
            password_hash: password.map(|p| hash_password(p).unwrap()),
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
}
