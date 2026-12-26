//! Online sync commands (DESIGN.md §9.3). Sign-in, tokens, keys, encryption and the network
//! all stay here; the webview gets narrow commands that move plaintext batches and state.
//! Secrets on disk are sealed with the same `Seal` as the Wi-Fi device key, in the open
//! profile's own folder.
//!
//! A profile has one saved [`Remote`]: Google Drive, or a Supabase or Firebase project of the
//! person's own. Connecting another one while linked only makes a candidate in memory; the
//! saved one is replaced, in a single file rename, when the data has arrived there
//! (`cloud_commit`). A device that got the data key over Wi-Fi holds it in `JOIN_FILE` and
//! does nothing online until it has signed in itself.

mod keys;
pub(crate) mod plus;
mod record;

pub(crate) use record::Offer;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use azu_cloud::cloud_sync::{Retry, Session};
use azu_cloud::crypto::{self, Key};
use azu_cloud::drive::{Account, DriveStore, TokenSource};
use azu_cloud::firebase::{self, FirestoreStore, Hosts};
use azu_cloud::keyslot::Survey;
use azu_cloud::project::{Grant, Project, ProjectStore, ProjectTokens, Vault, self_test};
use azu_cloud::supabase::{self, SupabaseStore};
use azu_cloud::{Cancel, CloudError, CloudStore, is_id};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};
use zeroize::Zeroizing;

use self::keys::{Carried, PendingSlot, Plan, Slots, Typed};
use self::record::{Files, Remote, SavedKey, name_of, parse_key};
use crate::sync::Sealer;
use crate::{accounts, now_ms};

/// The one remote this profile syncs with, sealed.
pub(crate) const ACCOUNT_FILE: &str = "cloud-account.sealed";
/// The data key and this device's id in Google Drive, sealed. A project remote keeps them
/// inside `ACCOUNT_FILE`, so that switching is one rename.
pub(crate) const KEY_FILE: &str = "cloud-sync.sealed";
/// The data key and remote a Wi-Fi import brought along, sealed. Removed once this device has
/// signed in and connected.
pub(crate) const JOIN_FILE: &str = "cloud-join.sealed";

/// How long an "Add a device" code works.
const CODE_TTL_MS: u64 = 10 * 60 * 1000;
/// How long an unlocked key waits for the person's choice on the consent screen. A move
/// uploads everything within it.
const PENDING_TTL: Duration = Duration::from_secs(30 * 60);

const DRIVE: &str = "Google Drive";

#[derive(Debug, Serialize)]
pub struct CloudCmdError {
    code: &'static str,
    /// `{remote}` stands for the provider's name until `worded` fills it in.
    message: String,
}

impl CloudCmdError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        CloudCmdError {
            code,
            message: message.into(),
        }
    }

    fn worded(mut self, name: &str) -> Self {
        self.message = self.message.replace("{remote}", name);
        self
    }
}

impl From<CloudError> for CloudCmdError {
    fn from(e: CloudError) -> Self {
        let message = match &e {
            CloudError::Offline => "No internet connection. Sync will try again.".into(),
            CloudError::Unauthorized => "Sign in to {remote} again to keep syncing.".into(),
            CloudError::Quota => {
                "Your {remote} storage or quota is full. Free some space, then sync again.".into()
            }
            CloudError::RateLimited {
                retry_after: Some(d),
            } => format!(
                "{{remote}} is busy. Try again in {} min.",
                d.as_secs().div_ceil(60).max(1)
            ),
            CloudError::RateLimited { retry_after: None } => {
                "{remote} is busy. Try again in a while.".into()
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

fn internal(e: impl std::fmt::Display) -> CloudCmdError {
    CloudCmdError::new("internal", e.to_string())
}

fn replaced() -> CloudCmdError {
    CloudCmdError::new(
        "replaced",
        "The data in {remote} was replaced from another device. Connect again to choose what to keep.",
    )
}

/// The body of an `invite` blob: the data key wrapped under an "Add a device" code.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InviteBody {
    v: u32,
    key_id: String,
    slot: crate::vault::Slot,
}

/// The expiry is part of the wrap's associated data, so it cannot be moved later.
fn invite_context(profile_id: &str, key_id: &str, expires_ms: u64) -> String {
    format!("azu-cloud:1|{profile_id}|{key_id}|invite|{expires_ms}")
}

fn new_invite(
    profile_id: &str,
    key_id: &str,
    key: &Key,
    code: &str,
    expires_ms: u64,
) -> Result<Vec<u8>, CloudCmdError> {
    let context = invite_context(profile_id, key_id, expires_ms);
    let slot = crate::vault::wrap(key, &context, code)
        .map_err(|_| CloudCmdError::new("internal", "The code could not be made."))?;
    serde_json::to_vec(&InviteBody {
        v: 1,
        key_id: key_id.into(),
        slot,
    })
    .map_err(internal)
}

fn open_invite(
    profile_id: &str,
    body: &[u8],
    expires_ms: u64,
    code: &str,
) -> Option<(String, Key)> {
    let i: InviteBody = serde_json::from_slice(body).ok()?;
    if i.v != 1 || !is_id(&i.key_id) {
        return None;
    }
    let context = invite_context(profile_id, &i.key_id, expires_ms);
    let key = crate::vault::unwrap(&i.slot, &context, code).ok()?;
    Some((i.key_id, key))
}

/// A key unlocked (or made) for a connect that has not been confirmed yet.
#[derive(Clone)]
struct Pending {
    /// For the candidate remote of a move, not the saved one.
    next: bool,
    /// The profile id in the store. Differs from the local one when this device found the
    /// profile by its username; `cloud_activate` then adopts it.
    profile_id: String,
    key_id: String,
    key: Key,
    carried: Option<Carried>,
    /// A typed or just made sync key.
    sync_key: Option<Zeroizing<String>>,
    remote_exists: bool,
    /// The store's data is under a key this device does not have: it can only be replaced.
    needs_key: bool,
    /// After the password: use a store this profile was moved away from.
    take_over: bool,
    /// The invite that unlocked this, to delete once it has been used.
    invite: Option<(String, u64)>,
    made: Instant,
}

/// A sync key made and shown, not yet confirmed as saved.
struct Made {
    sync_key: Zeroizing<String>,
    /// For a change: the data key wrapped under it, and that data key's id.
    slot: Option<(String, String)>,
}

#[derive(Default)]
struct Inner {
    /// The open account this state belongs to; anything kept for another one is dropped.
    account_id: String,
    cancel: Cancel,
    access: Option<(Zeroizing<String>, Instant)>,
    /// The candidate remote of a move. In memory only: until `cloud_commit`, a restart
    /// simply leaves the saved remote in charge.
    next: Option<Remote>,
    next_access: Option<(Zeroizing<String>, Instant)>,
    pending: Option<Pending>,
    made: Option<Made>,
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

/// The open profile and everything a command needs about it.
struct Ctx<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    p: accounts::CloudProfile,
    seal: Sealer<'a, R>,
    cancel: Cancel,
    retry: Retry,
}

impl<R: Runtime> Ctx<'_, R> {
    fn files(&self) -> Files<'_, Sealer<'_, R>> {
        files(&self.p, &self.seal)
    }

    fn state(&self) -> MutexGuard<'_, Inner> {
        self.app
            .state::<CloudState>()
            .inner()
            .for_account(&self.p.account_id)
    }

    fn session<'s>(
        &'s self,
        store: &'s (dyn CloudStore + 'static),
        profile_id: &'s str,
    ) -> Session<'s, dyn CloudStore> {
        Session {
            store,
            profile_id,
            cancel: &self.cancel,
            retry: &self.retry,
        }
    }

    /// The candidate remote when `next`, else the saved one.
    fn remote(&self, next: bool) -> Result<Remote, CloudCmdError> {
        let found = if next {
            self.state().next.clone()
        } else {
            self.files().remote()?
        };
        found.ok_or_else(|| CloudError::Unauthorized.into())
    }

    /// The data key this device syncs with for that remote.
    fn key(&self, next: bool) -> Result<SavedKey, CloudCmdError> {
        let remote = self.remote(next)?;
        let key = if next {
            remote.key
        } else {
            self.files().key(Some(&remote))?
        };
        key.ok_or_else(|| CloudCmdError::new("not_ready", "Connect sync first."))
    }

    fn save_key(&self, next: bool, key: SavedKey) -> Result<(), CloudCmdError> {
        if next {
            let mut s = self.state();
            let remote = s.next.as_mut().ok_or_else(expired)?;
            remote.key = Some(key);
            Ok(())
        } else {
            self.files().save_key(&key)
        }
    }

    fn tokens(&self, remote: &Remote, next: bool) -> Box<dyn TokenSource> {
        match &remote.project {
            None => Box::new(provider::Tokens {
                app: self.app.clone(),
                account_id: self.p.account_id.clone(),
                label: remote.label.clone(),
                refresh: remote.refresh_token.clone().map(Zeroizing::new),
                next,
            }),
            Some(project) => Box::new(ProjectTokens::new(
                SessionVault {
                    app: self.app.clone(),
                    account_id: self.p.account_id.clone(),
                    dir: self.p.dir.clone(),
                    profile_id: self.p.profile_id.clone(),
                    next,
                },
                remote.user_id.clone(),
                refresher(project.clone()),
            )),
        }
    }

    /// The store of a signed-in remote. For Drive, only while the token still belongs to the
    /// linked Google account.
    fn store(&self, next: bool) -> Result<Box<dyn CloudStore>, CloudCmdError> {
        let remote = self.remote(next)?;
        let store = store_with(&remote, self.tokens(&remote, next));
        if remote.project.is_none() {
            let who = DriveStore::new(self.tokens(&remote, next)).account(&self.cancel)?;
            let bound = if next { None } else { linked(&self.files())? };
            let bound = bound.map_or((remote.user_id.clone(), remote.label.clone()), |b| {
                (b.user_id, b.label)
            });
            check_account(Some(&bound), &who)?;
        }
        Ok(store)
    }

    /// `check_copy`, keeping what it learned.
    fn check(
        &self,
        store: &(dyn CloudStore + 'static),
        next: bool,
        leaving: bool,
    ) -> Result<SavedKey, CloudCmdError> {
        let mut mine = self.key(next)?;
        let before = mine.slots.clone();
        let data = mine.data_key()?;
        let checked = keys::check_copy(
            &self.session(store, &mine.profile_id),
            &mine.key_id,
            &data,
            &mut mine.slots,
            leaving,
        );
        if mine.slots != before {
            self.save_key(next, mine.clone())?;
        }
        checked.map(|()| mine)
    }
}

fn files<'a, S: crate::sync::Seal>(p: &accounts::CloudProfile, seal: &'a S) -> Files<'a, S> {
    Files {
        dir: p.dir.clone(),
        profile_id: p.profile_id.clone(),
        seal,
    }
}

/// Who the profile is bound to, if it is bound.
struct Bound {
    user_id: String,
    label: String,
    project: Option<Project>,
}

fn linked<S: crate::sync::Seal>(files: &Files<'_, S>) -> Result<Option<Bound>, CloudCmdError> {
    let remote = files.remote()?;
    if let Some(k) = files.key(remote.as_ref())? {
        return Ok(Some(Bound {
            user_id: k.user_id,
            label: k.label,
            project: remote.and_then(|r| r.project),
        }));
    }
    Ok(files.join()?.map(|l| Bound {
        user_id: l.owner().to_owned(),
        label: l.label,
        project: l.project,
    }))
}

fn check_account(linked_to: Option<&(String, String)>, who: &Account) -> Result<(), CloudCmdError> {
    match linked_to {
        Some((id, label)) if *id != who.id => Err(CloudCmdError::new(
            "wrong_account",
            format!("This profile syncs with {label}. Try again and pick that Google account."),
        )),
        _ => Ok(()),
    }
}

/// What a Wi-Fi import or sync sends so the other device can join this profile's online sync.
/// `null` when the open profile has none. Never contains a token.
pub(crate) fn link_for_copy<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<u8>, String> {
    let p = accounts::cloud_profile(app).map_err(|e| e.message().to_owned())?;
    let link = files(&p, &Sealer(app)).link().map_err(|e| e.message)?;
    serde_json::to_vec(&link).map_err(|e| e.to_string())
}

/// Where another device's link points, for the person to agree to before it is kept.
pub(crate) fn offer_link<R: Runtime>(
    app: &AppHandle<R>,
    frame: &[u8],
) -> Result<Option<Offer>, String> {
    let p = accounts::cloud_profile(app).map_err(|e| e.message().to_owned())?;
    files(&p, &Sealer(app)).offer(frame)
}

/// Keeps what `link_for_copy` produced on the other device, for the open profile.
pub(crate) fn accept_link<R: Runtime>(app: &AppHandle<R>, frame: &[u8]) -> Result<(), String> {
    let p = accounts::cloud_profile(app).map_err(|e| e.message().to_owned())?;
    files(&p, &Sealer(app)).accept(frame)
}

// ---- the platform edge: where Google tokens come from ----

fn access(s: &mut Inner, next: bool) -> &mut Option<(Zeroizing<String>, Instant)> {
    if next {
        &mut s.next_access
    } else {
        &mut s.access
    }
}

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
        crate::files::open_in_browser(url)
            .map_err(|_| CloudError::Protocol("could not open the browser".into()))
    }

    /// Signs in and returns what to save, plus the first access token.
    pub fn sign_in<R: Runtime>(
        _app: &AppHandle<R>,
        hint: Option<&str>,
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        let client = client().ok_or(CloudError::Unauthorized)?;
        let t = client.sign_in(hint, open_browser, cancel, SIGN_IN_TIMEOUT)?;
        Ok((t.refresh, t.access))
    }

    /// Google's own page asks for the account.
    pub fn choose_and_sign_in<R: Runtime>(
        app: &AppHandle<R>,
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        sign_in(app, None, cancel)
    }

    /// An access token for a sign-in kept outside the profiles (Questline Plus).
    pub fn fresh_token<R: Runtime>(
        _app: &AppHandle<R>,
        _label: &str,
        refresh: Option<&str>,
    ) -> Result<String, CloudError> {
        let refresh = refresh.ok_or(CloudError::Unauthorized)?;
        let t = client().ok_or(CloudError::Unauthorized)?.refresh(refresh)?;
        Ok(t.access)
    }

    pub fn forget_token<R: Runtime>(_app: &AppHandle<R>, _token: &str) {}

    pub struct Tokens<R: Runtime> {
        pub app: AppHandle<R>,
        pub account_id: String,
        #[allow(dead_code)]
        pub label: String,
        pub refresh: Option<Zeroizing<String>>,
        pub next: bool,
    }

    impl<R: Runtime> TokenSource for Tokens<R> {
        fn token(&self, cancel: &Cancel) -> Result<String, CloudError> {
            let state = self.app.state::<CloudState>();
            if let Some((token, until)) =
                access(&mut state.for_account(&self.account_id), self.next).as_ref()
                && Instant::now() < *until
            {
                return Ok(token.to_string());
            }
            cancel.check()?;
            let refresh = self.refresh.as_ref().ok_or(CloudError::Unauthorized)?;
            let t = client().ok_or(CloudError::Unauthorized)?.refresh(refresh)?;
            let until = Instant::now() + t.expires_in.saturating_sub(Duration::from_secs(60));
            *access(&mut state.for_account(&self.account_id), self.next) =
                Some((Zeroizing::new(t.access.clone()), until));
            Ok(t.access)
        }

        fn rejected(&self, _token: &str) {
            let state = self.app.state::<CloudState>();
            *access(&mut state.for_account(&self.account_id), self.next) = None;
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
        hint: Option<&str>,
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        let token = app
            .azu_native()
            .drive_token(true, hint)
            .map_err(|code| token_error(&code))?;
        cancel.check()?;
        Ok((None, token))
    }

    /// Without a named account, Play services may quietly take the one that syncs.
    pub fn choose_and_sign_in<R: Runtime>(
        app: &AppHandle<R>,
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        let account = app
            .azu_native()
            .pick_google_account()
            .map_err(|code| token_error(&code))?;
        cancel.check()?;
        sign_in(app, Some(&account), cancel)
    }

    /// An access token for a sign-in kept outside the profiles (Questline Plus).
    pub fn fresh_token<R: Runtime>(
        app: &AppHandle<R>,
        label: &str,
        _refresh: Option<&str>,
    ) -> Result<String, CloudError> {
        app.azu_native()
            .drive_token(false, Some(label))
            .map_err(|code| token_error(&code))
    }

    pub fn forget_token<R: Runtime>(app: &AppHandle<R>, token: &str) {
        app.azu_native().drive_clear_token(token);
    }

    pub struct Tokens<R: Runtime> {
        pub app: AppHandle<R>,
        #[allow(dead_code)]
        pub account_id: String,
        pub label: String,
        #[allow(dead_code)]
        pub refresh: Option<Zeroizing<String>>,
        #[allow(dead_code)]
        pub next: bool,
    }

    impl<R: Runtime> TokenSource for Tokens<R> {
        fn token(&self, cancel: &Cancel) -> Result<String, CloudError> {
            cancel.check()?;
            // Play services can hold grants for several accounts: ask for this profile's.
            self.app
                .azu_native()
                .drive_token(false, Some(&self.label))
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
        _hint: Option<&str>,
        _cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        Err(CloudError::Unauthorized)
    }

    pub fn choose_and_sign_in<R: Runtime>(
        app: &AppHandle<R>,
        cancel: &Cancel,
    ) -> Result<(Option<String>, String), CloudError> {
        sign_in(app, None, cancel)
    }

    pub fn fresh_token<R: Runtime>(
        _app: &AppHandle<R>,
        _label: &str,
        _refresh: Option<&str>,
    ) -> Result<String, CloudError> {
        Err(CloudError::Unauthorized)
    }

    pub fn forget_token<R: Runtime>(_app: &AppHandle<R>, _token: &str) {}

    #[allow(dead_code)]
    pub struct Tokens<R: Runtime> {
        pub app: AppHandle<R>,
        pub account_id: String,
        pub label: String,
        pub refresh: Option<Zeroizing<String>>,
        pub next: bool,
    }

    impl<R: Runtime> TokenSource for Tokens<R> {
        fn token(&self, _: &Cancel) -> Result<String, CloudError> {
            Err(CloudError::Unauthorized)
        }
        fn rejected(&self, _: &str) {}
    }
}

// ---- building stores ----

/// Refresh tokens of a project, kept with the remote they belong to.
struct SessionVault<R: Runtime> {
    app: AppHandle<R>,
    account_id: String,
    dir: PathBuf,
    profile_id: String,
    next: bool,
}

impl<R: Runtime> SessionVault<R> {
    fn state(&self) -> MutexGuard<'_, Inner> {
        self.app
            .state::<CloudState>()
            .inner()
            .for_account(&self.account_id)
    }

    fn with_files<T>(&self, f: impl FnOnce(&Files<'_, Sealer<'_, R>>) -> T) -> T {
        f(&Files {
            dir: self.dir.clone(),
            profile_id: self.profile_id.clone(),
            seal: &Sealer(&self.app),
        })
    }
}

impl<R: Runtime> Vault for SessionVault<R> {
    fn access(&self) -> Option<(Zeroizing<String>, Instant)> {
        access(&mut self.state(), self.next).clone()
    }

    fn set_access(&self, token: Option<(Zeroizing<String>, Instant)>) {
        *access(&mut self.state(), self.next) = token;
    }

    fn refresh_token(&self) -> Result<Zeroizing<String>, CloudError> {
        let remote = if self.next {
            self.state().next.clone()
        } else {
            self.with_files(|f| f.remote().ok().flatten())
        };
        remote
            .and_then(|r| r.session)
            .map(Zeroizing::new)
            .ok_or(CloudError::Unauthorized)
    }

    fn save_refresh_token(&self, token: &str) -> Result<(), CloudError> {
        let unsaved = || CloudError::Setup("The new sign-in could not be saved.".into());
        if self.next {
            let mut s = self.state();
            s.next.as_mut().ok_or_else(unsaved)?.session = Some(token.into());
            return Ok(());
        }
        self.with_files(|f| {
            let mut remote = f.remote().ok().flatten().ok_or_else(unsaved)?;
            remote.session = Some(token.into());
            f.save_remote(&remote).map_err(|_| unsaved())
        })
    }
}

/// A sign-in that is not saved yet, for the self-test.
struct MemoryVault {
    access: Mutex<Option<(Zeroizing<String>, Instant)>>,
    refresh: Mutex<Zeroizing<String>>,
}

impl MemoryVault {
    fn refresh(&self) -> Zeroizing<String> {
        self.refresh
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }
}

impl Vault for MemoryVault {
    fn access(&self) -> Option<(Zeroizing<String>, Instant)> {
        self.access
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }
    fn set_access(&self, token: Option<(Zeroizing<String>, Instant)>) {
        *self.access.lock().unwrap_or_else(|p| p.into_inner()) = token;
    }
    fn refresh_token(&self) -> Result<Zeroizing<String>, CloudError> {
        Ok(self.refresh())
    }
    fn save_refresh_token(&self, token: &str) -> Result<(), CloudError> {
        *self.refresh.lock().unwrap_or_else(|p| p.into_inner()) = Zeroizing::new(token.into());
        Ok(())
    }
}

fn refresher(
    project: Project,
) -> impl Fn(&str, &Cancel) -> Result<Grant, CloudError> + Send + Sync + 'static {
    move |token, cancel| match &project {
        Project::Supabase { url, key } => supabase::Auth::new(url, key).refresh(token, cancel),
        Project::Firebase { api_key, .. } => {
            firebase::Auth::new(api_key, Hosts::default()).refresh(token, cancel)
        }
    }
}

fn project_store<T: TokenSource + 'static>(
    project: &Project,
    user_id: &str,
    tokens: T,
) -> Box<dyn ProjectStore> {
    match project {
        Project::Supabase { url, key } => Box::new(SupabaseStore::new(url, key, tokens)),
        Project::Firebase {
            api_key,
            project_id,
        } => Box::new(FirestoreStore::new(
            project_id,
            api_key,
            user_id,
            &Hosts::default(),
            tokens,
        )),
    }
}

fn store_with(remote: &Remote, tokens: Box<dyn TokenSource>) -> Box<dyn CloudStore> {
    match &remote.project {
        None => Box::new(DriveStore::new(tokens)),
        Some(p) => project_store(p, &remote.user_id, tokens),
    }
}

struct FixedToken(String);

impl TokenSource for FixedToken {
    fn token(&self, _: &Cancel) -> Result<String, CloudError> {
        Ok(self.0.clone())
    }
    fn rejected(&self, _: &str) {}
}

/// Runs one cloud operation off the async workers, alone, with the open profile. Errors name
/// the remote the operation was aimed at.
async fn operation<R: Runtime, T: Send + 'static>(
    app: AppHandle<R>,
    next: bool,
    f: impl FnOnce(&Ctx<'_, R>) -> Result<T, CloudCmdError> + Send + 'static,
) -> Result<T, CloudCmdError> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = accounts::cloud_profile(&app)?;
        let state = app.state::<CloudState>();
        let cancel = state.for_account(&p.account_id).cancel.clone();
        let _op = state.op.lock().unwrap_or_else(|p| p.into_inner());
        cancel.check()?;
        let ctx = Ctx {
            app: &app,
            p,
            seal: Sealer(&app),
            cancel,
            retry: Retry::default(),
        };
        f(&ctx).map_err(|e| {
            let name = ctx.remote(next).map_or(DRIVE, |r| r.name());
            e.worded(name)
        })
    })
    .await
    .map_err(internal)?
}

// ---- commands ----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    /// "unavailable", "disconnected", "signinNeeded", "connected" or "ready".
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    account: Option<String>,
    /// The data key is already here, so no code or key is needed.
    joined: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    device_id: Option<String>,
    provider: &'static str,
    /// Public values only.
    project: Option<Project>,
    /// "active", "pending", "none" (the copy still uses recovery keys) or "unknown".
    key_state: &'static str,
    /// "lost" or "changed".
    key_notice: Option<String>,
    drive_available: bool,
}

fn provider_id(project: Option<&Project>) -> &'static str {
    match project {
        None => "drive",
        Some(Project::Supabase { .. }) => "supabase",
        Some(Project::Firebase { .. }) => "firebase",
    }
}

fn status_of<S: crate::sync::Seal>(
    files: &Files<'_, S>,
    drive_available: bool,
) -> Result<CloudStatus, CloudCmdError> {
    let remote = files.remote()?;
    let join = files.join()?;
    let key = files.key(remote.as_ref())?;
    let project = match &remote {
        Some(r) => r.project.clone(),
        None => join.as_ref().and_then(|l| l.project.clone()),
    };
    let (state, account) = match (&remote, &join) {
        (None, None) => ("disconnected", None),
        (None, Some(l)) => ("signinNeeded", Some(l.label.clone())),
        (Some(r), _) if key.is_some() => ("ready", Some(r.label.clone())),
        (Some(r), _) => ("connected", Some(r.label.clone())),
    };
    Ok(CloudStatus {
        state,
        account,
        joined: join.is_some(),
        provider: provider_id(project.as_ref()),
        project,
        key_state: key.as_ref().map_or("unknown", |k| k.slots.state()),
        key_notice: key.as_ref().and_then(|k| k.slots.notice.clone()),
        device_id: key.map(|k| k.device_id),
        drive_available,
    })
}

#[tauri::command]
pub async fn cloud_status<R: Runtime>(app: AppHandle<R>) -> Result<CloudStatus, CloudCmdError> {
    // Not an `operation`: Settings must get an answer while a long sync is running.
    tauri::async_runtime::spawn_blocking(move || {
        let drive = provider::available();
        // A project of one's own needs no build-time setup, only a sealed place for keys.
        if !cfg!(any(windows, target_os = "android")) {
            return Ok(CloudStatus {
                state: "unavailable",
                account: None,
                joined: false,
                device_id: None,
                provider: "drive",
                project: None,
                key_state: "unknown",
                key_notice: None,
                drive_available: drive,
            });
        }
        let p = accounts::cloud_profile(&app)?;
        status_of(&files(&p, &Sealer(&app)), drive)
    })
    .await
    .map_err(internal)?
}

/// Whether the sign-in became the candidate for a move rather than the profile's remote.
#[derive(Serialize)]
pub struct Connected {
    next: bool,
}

/// Puts a fresh sign-in in its place. Signing in again to the linked storage renews it; a
/// different storage, while one is in use, only becomes the candidate for a move.
fn adopt_sign_in<S: crate::sync::Seal>(
    files: &Files<'_, S>,
    mut new: Remote,
) -> Result<Option<Remote>, CloudCmdError> {
    let other_account = |label: &str| {
        CloudCmdError::new(
            "wrong_account",
            format!("This profile syncs with {label}. Sign in with that account."),
        )
    };
    let saved = files.remote()?;
    let key = files.key(saved.as_ref())?;
    if let (Some(saved), Some(key)) = (&saved, &key) {
        if !saved.same_place(new.project.as_ref()) {
            return Ok(Some(new));
        }
        if key.user_id != new.user_id {
            return Err(other_account(&key.label));
        }
        new.key = saved.key.clone();
    } else if let Some(join) = files.join()? {
        let here = Remote {
            project: join.project.clone(),
            ..new.clone()
        };
        if !here.same_place(new.project.as_ref()) {
            return Err(CloudCmdError::new(
                "wrong_account",
                format!(
                    "The other device syncs with {}. Sign in there to finish.",
                    name_of(join.project.as_ref())
                ),
            ));
        }
        if join.owner() != new.user_id {
            return Err(other_account(&join.label));
        }
    }
    files.save_remote(&new)?;
    Ok(None)
}

fn adopt<R: Runtime>(ctx: &Ctx<'_, R>, new: Remote) -> Result<Connected, CloudCmdError> {
    let candidate = adopt_sign_in(&ctx.files(), new)?;
    let next = candidate.is_some();
    let mut s = ctx.state();
    (s.access, s.next_access, s.pending) = (None, None, None);
    s.next = candidate;
    Ok(Connected { next })
}

/// Signs in to Google. Nothing is uploaded or changed by this, and nothing is saved unless
/// the account is the one the profile is already linked to (when it is linked to Drive).
#[tauri::command]
pub async fn cloud_connect<R: Runtime>(app: AppHandle<R>) -> Result<Connected, CloudCmdError> {
    operation(app, false, |ctx| {
        if !provider::available() {
            return Err(CloudCmdError::new(
                "unsupported",
                "Google Drive sync is not set up in this build of Questline.",
            ));
        }
        let bound = linked(&ctx.files())?.filter(|b| b.project.is_none());
        let hint = bound.as_ref().map(|b| b.label.as_str());
        let signed_in = (|| {
            let (refresh_token, access) = provider::sign_in(ctx.app, hint, &ctx.cancel)?;
            let who = DriveStore::new(FixedToken(access)).account(&ctx.cancel)?;
            Ok::<_, CloudCmdError>((refresh_token, who))
        })();
        let (refresh_token, who) = signed_in.map_err(|e| e.worded("Google"))?;
        let bound = bound.map(|b| (b.user_id, b.label));
        check_account(bound.as_ref(), &who)?;
        ctx.cancel.check()?;
        adopt(
            ctx,
            Remote {
                project: None,
                label: who.email,
                user_id: who.id,
                refresh_token,
                session: None,
                key: None,
            },
        )
    })
    .await
}

fn checked_email(email: &str) -> Result<String, CloudCmdError> {
    let email = email.trim();
    let ok = email.len() <= 254
        && email
            .split_once('@')
            .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
        && !email.chars().any(|c| c.is_control() || c == ' ');
    ok.then(|| email.to_owned())
        .ok_or_else(|| CloudCmdError::new("invalid", "Enter your email address."))
}

/// Emails a Supabase sign-in code.
#[tauri::command]
pub async fn cloud_send_code<R: Runtime>(
    app: AppHandle<R>,
    project: Project,
    email: String,
) -> Result<(), CloudCmdError> {
    operation(app, false, move |ctx| {
        let email = checked_email(&email)?;
        let Project::Supabase { url, key } = project.checked()? else {
            return Err(CloudCmdError::new("invalid", "Only Supabase sends codes."));
        };
        supabase::Auth::new(&url, &key)
            .send_code(&email, &ctx.cancel)
            .map_err(|e| CloudCmdError::from(e).worded("Supabase"))
    })
    .await
}

/// Signs in to a project of the person's own, checks that its access rules keep strangers
/// out, and only then keeps the session. `secret` is the emailed code or link (Supabase) or
/// the password (Firebase), which is sent once and dropped.
#[tauri::command]
pub async fn cloud_connect_project<R: Runtime>(
    app: AppHandle<R>,
    project: Project,
    email: String,
    secret: String,
    create: bool,
) -> Result<Connected, CloudCmdError> {
    let secret = Zeroizing::new(secret);
    operation(app, false, move |ctx| {
        let email = checked_email(&email)?;
        let project = project.checked()?;
        let name = project.name();
        let signed_in = (|| {
            let grant = match &project {
                Project::Supabase { url, key } => {
                    supabase::Auth::new(url, key).verify(&email, &secret, &ctx.cancel)?
                }
                Project::Firebase { api_key, .. } => firebase::Auth::new(api_key, Hosts::default())
                    .password(&email, &secret, create, &ctx.cancel)?,
            };
            let until = Instant::now() + grant.expires_in.saturating_sub(Duration::from_secs(60));
            let vault = Arc::new(MemoryVault {
                access: Mutex::new(Some((grant.access.clone(), until))),
                refresh: Mutex::new(grant.refresh.clone()),
            });
            let tokens = ProjectTokens::new(
                vault.clone(),
                grant.user_id.clone(),
                refresher(project.clone()),
            );
            let store = project_store(&project, &grant.user_id, tokens);
            self_test(&*store, &ctx.cancel, &ctx.retry)?;
            Ok::<_, CloudError>((grant, vault.refresh()))
        })();
        let (grant, session) = signed_in.map_err(|e| CloudCmdError::from(e).worded(name))?;
        ctx.cancel.check()?;
        let label = if grant.email.is_empty() {
            email
        } else {
            grant.email
        };
        adopt(
            ctx,
            Remote {
                project: Some(project),
                label,
                user_id: grant.user_id,
                refresh_token: None,
                session: Some(session.to_string()),
                key: None,
            },
        )
    })
    .await
}

/// Gives up on a move. The profile's own remote was never touched.
#[tauri::command]
pub async fn cloud_discard_next<R: Runtime>(app: AppHandle<R>) -> Result<(), CloudCmdError> {
    operation(app, false, |ctx| {
        let mut s = ctx.state();
        (s.next, s.next_access, s.pending) = (None, None, None);
        Ok(())
    })
    .await
}

/// Stops the sign-in or sync that is running.
#[tauri::command]
pub fn cloud_cancel(state: tauri::State<'_, CloudState>) {
    let mut s = state.lock();
    s.cancel.cancel();
    s.cancel = Cancel::default();
}

/// Whether the store already holds data for this profile (or, when first connecting, for a
/// profile with this username). Decides what Settings asks for.
#[tauri::command]
pub async fn cloud_lookup<R: Runtime>(
    app: AppHandle<R>,
    next: bool,
) -> Result<bool, CloudCmdError> {
    operation(app, next, move |ctx| {
        let store = ctx.store(next)?;
        let own = ctx.session(&*store, &ctx.p.profile_id);
        Ok(!Survey::read(&own)?.is_empty()
            || (!next && !own.profiles_named(&ctx.p.username)?.is_empty()))
    })
    .await
}

/// A sync key for a copy that has none yet. Shown once; `cloud_unlock` takes it back after
/// the person has saved it.
#[tauri::command]
pub async fn cloud_new_sync_key<R: Runtime>(app: AppHandle<R>) -> Result<String, CloudCmdError> {
    operation(app, false, |ctx| {
        ctx.p.require_sync_allowed()?;
        let (shown, sync_key) = keys::new_sync_key()?;
        ctx.state().made = Some(Made {
            sync_key,
            slot: None,
        });
        Ok(shown.to_string())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unlocked {
    /// "Keep this device's data" is possible.
    can_replace: bool,
    /// The store's data is under a key this device does not have.
    needs_key: bool,
    /// The store already holds data, to merge or replace.
    remote_exists: bool,
}

/// Finds the data key for a connect or a move. With no `secret` it comes from a Wi-Fi link,
/// or, for a move, from this device. Nothing is stored or uploaded until `cloud_activate`.
#[tauri::command]
pub async fn cloud_unlock<R: Runtime>(
    app: AppHandle<R>,
    secret: Option<String>,
    next: bool,
    password: Option<String>,
) -> Result<Unlocked, CloudCmdError> {
    let secret = secret.map(Zeroizing::new);
    let password = password.map(Zeroizing::new);
    operation(app, next, move |ctx| {
        ctx.p.require_sync_allowed()?;
        // "Use this storage anyway": only for a fresh connect, and only with the password.
        let take_over = match &password {
            Some(password) if !next => {
                accounts::check_current_password(ctx.app, password)?;
                true
            }
            _ => false,
        };
        let store = ctx.store(next)?;
        let mut pending = unlock(
            ctx,
            &*store,
            next,
            secret.as_ref().map(|s| s.as_str()),
            take_over,
        )?;
        pending.take_over = take_over;
        let found = Unlocked {
            // In a move, a copy under the same data key belongs to this profile's own devices,
            // which would not notice a wipe: it can only be merged or taken.
            can_replace: pending.sync_key.is_some()
                || (pending.needs_key && pending.carried.is_some()),
            needs_key: pending.needs_key,
            remote_exists: pending.remote_exists,
        };
        ctx.state().pending = Some(pending);
        Ok(found)
    })
    .await
}

fn unlock<R: Runtime>(
    ctx: &Ctx<'_, R>,
    store: &(dyn CloudStore + 'static),
    next: bool,
    secret: Option<&str>,
    take_over: bool,
) -> Result<Pending, CloudCmdError> {
    // In a move, what this device already syncs with.
    let mine = if next { Some(ctx.key(false)?) } else { None };
    let own = ctx.session(store, &ctx.p.profile_id);
    let found = |profile_id: String, key_id: String, key: Key| Pending {
        next,
        profile_id,
        key_id,
        key,
        carried: None,
        sync_key: None,
        remote_exists: true,
        needs_key: false,
        invite: None,
        take_over: false,
        made: Instant::now(),
    };
    let Some(typed) = secret else {
        if let Some(mine) = mine {
            let survey = Survey::read(&own)?;
            let carried = mine.slots.carried();
            let holds = survey.holds(&mine.key_id);
            if survey.is_empty() && carried.is_none() {
                return Err(CloudCmdError::new(
                    "need_key",
                    "This device has not seen your sync key yet. Make a new one for the new storage.",
                ));
            }
            return Ok(Pending {
                carried,
                remote_exists: !survey.is_empty(),
                needs_key: !survey.is_empty() && !holds,
                ..found(
                    mine.profile_id.clone(),
                    mine.key_id.clone(),
                    mine.data_key()?,
                )
            });
        }
        let link = ctx.files().join()?.ok_or_else(expired)?;
        let key = parse_key(&link.key).ok_or_else(expired)?;
        let survey = Survey::read(&own)?;
        if !take_over {
            keys::refuse_if_moved(
                &ctx.p.profile_id,
                &survey,
                &key,
                ctx.remote(false)?.project.as_ref(),
            )?;
        }
        if !survey.holds(&link.key_id) {
            return Err(replaced());
        }
        return Ok(found(link.profile_id, link.key_id, key));
    };

    let typed = keys::classify(typed)?;
    let mut candidates = vec![ctx.p.profile_id.clone()];
    if !next {
        candidates.extend(own.profiles_named(&ctx.p.username)?);
    }
    let sync_key = match &typed {
        Typed::SyncKey(k) => Some(k.clone()),
        _ => None,
    };
    let mut any_data = false;
    let mut locked = None;
    for profile_id in candidates {
        let s = ctx.session(store, &profile_id);
        let survey = Survey::read(&s)?;
        if survey.is_empty() {
            continue;
        }
        any_data = true;
        locked = Some(survey.in_force().is_some());
        let opened = if let Typed::Code(code) = &typed {
            s.invites(now_ms().max(0) as u64)?
                .into_iter()
                .find_map(|i| {
                    let (key_id, key) = open_invite(&profile_id, &i.body, i.seq, code)?;
                    Some((key_id, key, Some((i.device_id, i.seq))))
                })
        } else {
            keys::open_copy(&profile_id, &survey, &typed)?.map(|(id, key)| (id, key, None))
        };
        if let Some((key_id, key, invite)) = opened {
            // A move back is deliberate; a fresh connect to a store that was left is not.
            if !next && !take_over {
                let here = ctx.remote(false)?.project;
                keys::refuse_if_moved(&profile_id, &survey, &key, here.as_ref())?;
            }
            return Ok(Pending {
                sync_key,
                invite,
                ..found(profile_id, key_id, key)
            });
        }
    }
    if !any_data {
        let made = ctx.state().made.as_ref().map(|m| m.sync_key.clone());
        return match (sync_key, made) {
            (Some(typed), Some(made)) if typed == made => {
                let (key_id, key) = match &mine {
                    Some(m) => (m.key_id.clone(), m.data_key()?),
                    None => (crypto::new_id()?, crypto::new_key()?),
                };
                Ok(Pending {
                    sync_key: Some(typed),
                    remote_exists: false,
                    ..found(ctx.p.profile_id.clone(), key_id, key)
                })
            }
            _ => Err(CloudCmdError::new(
                "wrong_key",
                "There is nothing in {remote} for this profile yet.",
            )),
        };
    }
    Err(CloudCmdError::new(
        "wrong_key",
        match typed {
            Typed::Code(_) => {
                "That code does not work or has expired. Make a new one on your other device."
            }
            Typed::SyncKey(_) if locked == Some(false) => {
                "This online copy has no sync key yet. Enter your recovery key, or use a code from a linked device."
            }
            Typed::SyncKey(_) => {
                "That sync key does not open your data in {remote}. If the key was changed, enter the newest one, or use a code from a linked device."
            }
            Typed::Recovery(_) => {
                "That recovery key does not open your data in {remote}. Use a code from a linked device. If no linked device is left, only the recovery key that was in use when the copy was made can open it."
            }
        },
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCode {
    code: String,
    expires_at_ms: u64,
}

/// Makes an "Add a device" code, after the profile's password. The data key is stored online
/// wrapped under the code; the code is shown once and kept nowhere.
#[tauri::command]
pub async fn cloud_add_device_code<R: Runtime>(
    app: AppHandle<R>,
    password: String,
) -> Result<DeviceCode, CloudCmdError> {
    let password = Zeroizing::new(password);
    operation(app, false, move |ctx| {
        accounts::check_current_password(ctx.app, &password)?;
        let store = ctx.store(false)?;
        let k = ctx.check(&*store, false, false)?;
        let s = ctx.session(&*store, &k.profile_id);
        let now = now_ms().max(0) as u64;
        s.delete_invites(&k.device_id, now)?;
        let expires_at_ms = now + CODE_TTL_MS;
        let code = keys::random_characters::<{ keys::CODE_LEN }>()?;
        let body = new_invite(
            &k.profile_id,
            &k.key_id,
            &k.data_key()?,
            &code,
            expires_at_ms,
        )?;
        s.put_invite(&k.device_id, expires_at_ms, &body)?;
        Ok(DeviceCode {
            code: keys::grouped(&code, 4),
            expires_at_ms,
        })
    })
    .await
}

fn expired() -> CloudCmdError {
    CloudCmdError::new("not_ready", "That took too long. Start connecting again.")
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
    /// Call again from where these batches end.
    more: bool,
}

/// Other devices' batches after `cursors`, decrypted and verified. During a connect or a move
/// (a key is unlocked for that remote but not confirmed) this device has no id there yet. `leaving` reads the old remote before a move.
#[tauri::command]
pub async fn cloud_pull<R: Runtime>(
    app: AppHandle<R>,
    cursors: HashMap<String, u64>,
    next: bool,
    leaving: bool,
) -> Result<PullResult, CloudCmdError> {
    operation(app, next, move |ctx| {
        let store = ctx.store(next)?;
        let pending = ctx
            .state()
            .pending
            .clone()
            .filter(|x| !leaving && x.next == next && x.made.elapsed() < PENDING_TTL);
        let pulled = match pending {
            Some(x) if !x.remote_exists || x.needs_key => Default::default(),
            Some(x) => ctx
                .session(&*store, &x.profile_id)
                .pull(&x.key, None, &cursors)?,
            None => {
                let k = ctx.check(&*store, next, leaving)?;
                ctx.session(&*store, &k.profile_id).pull(
                    &k.data_key()?,
                    Some(&k.device_id),
                    &cursors,
                )?
            }
        };
        let mut out = PullResult {
            batches: Vec::with_capacity(pulled.batches.len()),
            problems: pulled.problems.len(),
            more: pulled.more,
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
/// `replace`, everything online is deleted first. For a move, the key stays with the
/// candidate until `cloud_commit`.
#[tauri::command]
pub async fn cloud_activate<R: Runtime>(
    app: AppHandle<R>,
    replace: bool,
    next: bool,
) -> Result<String, CloudCmdError> {
    operation(app, next, move |ctx| {
        ctx.p.require_sync_allowed()?;
        let x = ctx
            .state()
            .pending
            .clone()
            .filter(|x| x.next == next && x.made.elapsed() < PENDING_TTL)
            .ok_or_else(expired)?;
        if x.needs_key && !replace {
            return Err(CloudCmdError::new(
                "not_ready",
                "Enter the key for the data in {remote}, or replace it.",
            ));
        }
        let remote = ctx.remote(next)?;
        let device_id = crypto::new_id()?;
        let store = ctx.store(next)?;
        let profile_id = x.profile_id.clone();
        let s = ctx.session(&*store, &profile_id);
        let mut again = x.clone();
        let (key_id, key) = keys::set_up_copy(
            &s,
            Plan {
                username: &ctx.p.username,
                key_id: x.key_id,
                key: x.key,
                carried: x.carried,
                sync_key: x.sync_key.as_ref().map(|k| k.as_str()),
                remote_exists: x.remote_exists,
                replace,
                now: now_ms().max(0) as u64,
                keep_moved: x.take_over,
            },
        )?;
        if x.profile_id != ctx.p.profile_id {
            accounts::adopt_profile_id(ctx.app, &ctx.p.account_id, &x.profile_id)?;
        }
        let mut slots = Slots::default();
        keys::check_copy(&s, &key_id, &key, &mut slots, true)?;
        slots.take_over = x.take_over;
        let saved = SavedKey {
            profile_id: x.profile_id,
            key_id,
            key: hex::encode(*key).into(),
            device_id: device_id.clone(),
            user_id: remote.user_id,
            label: remote.label,
            slots,
        };
        let key_id_now = saved.key_id.clone();
        ctx.save_key(next, saved)?;
        if !next {
            ctx.files().drop_join()?;
        }
        if let Some((device, expires)) = x.invite {
            // A used code should stop working now; if this fails it still expires.
            if let Err(e) = s.delete_invites(&device, expires) {
                eprintln!("could not remove a used add-device code: {e}");
            }
        }
        let mut state = ctx.state();
        // A move that fails after this can be tried again, with another choice: the store
        // now holds a copy under this key.
        state.pending = next.then(|| {
            (again.key_id, again.key) = (key_id_now, key);
            (again.remote_exists, again.needs_key) = (true, false);
            again.made = Instant::now();
            again
        });
        state.made = None;
        Ok(device_id)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Committed {
    /// The other devices will be told where the profile went.
    others_told: bool,
}

/// The switch: the candidate becomes the profile's only remote. Then, if the old one still
/// answers, a notice is left there for the other devices.
#[tauri::command]
pub async fn cloud_commit<R: Runtime>(app: AppHandle<R>) -> Result<Committed, CloudCmdError> {
    operation(app, true, |ctx| {
        let new = ctx
            .state()
            .next
            .clone()
            .filter(|r| r.key.is_some())
            .ok_or_else(expired)?;
        let files = ctx.files();
        let old = files.remote()?;
        let old_key = files.key(old.as_ref())?;
        // Signed in before the switch, so nothing about the old remote is written after it.
        let old_store = old.as_ref().and_then(|r| {
            let token = ctx.tokens(r, false).token(&ctx.cancel).ok()?;
            Some(store_with(r, Box::new(FixedToken(token))))
        });
        files.switch_to(&new)?;
        {
            let mut s = ctx.state();
            s.access = s.next_access.take();
            s.next = None;
        }
        let others_told = match (old_store, old_key) {
            (Some(store), Some(k)) => k.data_key().is_ok_and(|key| {
                keys::leave_moved_notice(
                    &ctx.session(&*store, &k.profile_id),
                    &key,
                    new.project.as_ref(),
                    now_ms().max(0) as u64,
                )
                .is_ok()
            }),
            _ => false,
        };
        Ok(Committed { others_told })
    })
    .await
}

/// A copy of the profile as it is now, kept with the automatic pre-restore copies. Made before
/// online data replaces anything.
#[tauri::command]
pub async fn cloud_backup_local<R: Runtime>(app: AppHandle<R>) -> Result<(), CloudCmdError> {
    operation(app, false, |ctx| {
        let bytes = crate::backup::export_current(ctx.app).map_err(|_| {
            CloudCmdError::new(
                "copy_failed",
                "This device's data could not be saved first, so nothing was changed.",
            )
        })?;
        let dir = ctx.p.dir.join("pre-restore");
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
    next: bool,
) -> Result<(), CloudCmdError> {
    operation(app, next, move |ctx| {
        let store = ctx.store(next)?;
        let k = ctx.check(&*store, next, false)?;
        let s = ctx.session(&*store, &k.profile_id);
        Ok(s.push(&k.data_key()?, &k.device_id, seq, payload.as_bytes())?)
    })
    .await
}

// ---- the sync key ----

/// Step one of "Change sync key": after the password, makes a new one and returns it to be
/// shown once. Needs no old key and no network.
#[tauri::command]
pub async fn cloud_change_key<R: Runtime>(
    app: AppHandle<R>,
    password: String,
) -> Result<String, CloudCmdError> {
    let password = Zeroizing::new(password);
    operation(app, false, move |ctx| {
        accounts::check_current_password(ctx.app, &password)?;
        let k = ctx.key(false)?;
        let (shown, sync_key) = keys::new_sync_key()?;
        let slot = keys::sync_slot(
            &k.profile_id,
            &k.key_id,
            &k.data_key()?,
            &sync_key,
            now_ms().max(0) as u64,
        )?;
        ctx.state().made = Some(Made {
            sync_key,
            slot: Some((k.key_id, String::from_utf8(slot).map_err(internal)?)),
        });
        Ok(shown.to_string())
    })
    .await
}

/// Step two, once the person has saved the key: keeps the wrapped copy as pending and tries
/// to put it in force now. Returns "active", or "pending" when it will be retried with sync.
#[tauri::command]
pub async fn cloud_confirm_key<R: Runtime>(
    app: AppHandle<R>,
) -> Result<&'static str, CloudCmdError> {
    operation(app, false, |ctx| {
        let made = ctx.state().made.as_ref().and_then(|m| m.slot.clone());
        let mut k = ctx.key(false)?;
        let Some((_, body)) = made.filter(|(key_id, _)| *key_id == k.key_id) else {
            return Err(CloudCmdError::new(
                "not_ready",
                "Make the new sync key again.",
            ));
        };
        k.slots.pending = Some(PendingSlot {
            body: body.clone(),
            base: k.slots.slot.as_ref().map(|_| k.slots.slot_seq),
        });
        k.slots.notice = None;
        ctx.save_key(false, k)?;
        ctx.state().made = None;
        let now = ctx
            .store(false)
            .and_then(|store| ctx.check(&*store, false, false));
        match now {
            // The key just saved can never go into force here: say so.
            Err(e) if e.code == "replaced" || e.code == "moved" => return Err(e),
            Err(e) => eprintln!("the new sync key waits for the next sync: {}", e.message),
            Ok(_) => {}
        }
        Ok(keys::outcome(&ctx.key(false)?.slots, &body))
    })
    .await
}

/// "My key was exposed": a new data key under the sync key just made, and the old data
/// removed. The caller then uploads everything again; other devices must reconnect.
#[tauri::command]
pub async fn cloud_replace_exposed<R: Runtime>(app: AppHandle<R>) -> Result<String, CloudCmdError> {
    operation(app, false, |ctx| {
        let made = ctx
            .state()
            .made
            .as_ref()
            .filter(|m| m.slot.is_some())
            .map(|m| m.sync_key.clone())
            .ok_or_else(expired)?;
        let store = ctx.store(false)?;
        let mut k = ctx.check(&*store, false, false)?;
        let s = ctx.session(&*store, &k.profile_id);
        let (key_id, key, rotation) =
            keys::plan_rotation(&s, &k.key_id, &made, now_ms().max(0) as u64)?;
        k.key_id = key_id;
        k.key = hex::encode(*key).into();
        k.device_id = crypto::new_id()?;
        k.slots = Slots {
            rotate: Some(rotation),
            ..Slots::default()
        };
        // Saved before anything changes online: from here on it is finished, now or before
        // the next exchange.
        ctx.save_key(false, k.clone())?;
        ctx.state().made = None;
        if let Err(e) = ctx.check(&*store, false, false) {
            eprintln!(
                "replacing the exposed key finishes with the next sync: {}",
                e.message
            );
        }
        Ok(k.device_id)
    })
    .await
}

/// Whether what the person has written down opens the online copy.
#[tauri::command]
pub async fn cloud_check_key<R: Runtime>(
    app: AppHandle<R>,
    secret: String,
) -> Result<bool, CloudCmdError> {
    let secret = Zeroizing::new(secret);
    operation(app, false, move |ctx| {
        let typed = keys::classify(&secret)?;
        let k = ctx.key(false)?;
        let store = ctx.store(false)?;
        let survey = Survey::read(&ctx.session(&*store, &k.profile_id))?;
        if matches!(typed, Typed::Code(_)) {
            return Err(CloudCmdError::new(
                "wrong_key",
                "That is an add-device code. Enter your sync key (it starts with SU).",
            ));
        }
        let data = k.data_key()?;
        Ok(keys::open_copy(&k.profile_id, &survey, &typed)?
            .is_some_and(|(id, key)| id == k.key_id && *key == *data))
    })
    .await
}

#[tauri::command]
pub async fn cloud_dismiss_key_notice<R: Runtime>(app: AppHandle<R>) -> Result<(), CloudCmdError> {
    operation(app, false, |ctx| {
        let mut k = ctx.key(false)?;
        k.slots.notice = None;
        ctx.save_key(false, k)
    })
    .await
}

#[derive(Serialize)]
pub struct SetupText {
    sql: &'static str,
    rules: &'static str,
}

/// What the person pastes into their own project.
#[tauri::command]
pub fn cloud_setup_text() -> SetupText {
    SetupText {
        sql: supabase::SETUP_SQL,
        rules: firebase::RULES,
    }
}

/// Forgets the sign-in and the keys on this device. The data online stays, and a Google grant
/// is left alone: revoking it would sign out the person's other devices too.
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
        files(&p, &Sealer(&app)).forget()
    })
    .await
    .map_err(internal)?
}

#[cfg(test)]
#[path = "cloud/command_tests.rs"]
mod tests;
