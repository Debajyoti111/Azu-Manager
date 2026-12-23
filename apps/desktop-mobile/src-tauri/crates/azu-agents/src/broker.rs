//! The app side of a tool call. A request is authenticated and checked here, then waits for the
//! webview to claim it. Nothing is executed until claimed, and a claim re-checks that the
//! connection still exists, so a timed-out, cancelled or revoked request is never applied later.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

use crate::store::{AccessFile, Activity, Outcome, random_hex};
use crate::tools::{self, Level};
use crate::wire::{LEVEL_QUERY, Reply, Request};

/// The profile that is open in the app right now.
pub struct Profile {
    pub account: String,
    pub dir: PathBuf,
}

pub trait Host: Send + Sync {
    /// None while no profile is open or it is locked.
    fn profile(&self) -> Option<Profile>;
    /// Tells the webview that request `id` waits. False when it could not be told.
    fn notify(&self, id: u64) -> bool;
}

#[derive(Clone, Copy)]
pub struct Limits {
    /// How long a request may wait to be claimed.
    pub claim: Duration,
    /// How long a request may take in all; always longer than `claim`.
    pub total: Duration,
    pub in_flight: usize,
    pub per_minute: usize,
    pub writes_per_minute: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            claim: Duration::from_secs(20),
            total: Duration::from_secs(30),
            in_flight: 8,
            per_minute: 120,
            writes_per_minute: 60,
        }
    }
}

const REMEMBER_FOR: Duration = Duration::from_secs(3600);
const REMEMBER_MAX: usize = 500;

/// What the webview gets when it claims a request.
#[derive(Debug, Serialize)]
pub struct Claimed {
    pub tool: String,
    pub args: Value,
    pub level: Level,
}

struct Pending {
    account: String,
    connection: String,
    tool: &'static str,
    args: Value,
    dir: PathBuf,
    /// Set when the webview takes it: the id of its activity entry.
    claimed: Arc<OnceLock<String>>,
    /// Nobody waits for the answer any more, but the webview is still running it.
    abandoned: bool,
    claim_by: Instant,
    reply: Option<oneshot::Sender<Reply>>,
    key: Option<Key>,
}

/// (account, connection, client request id)
type Key = (String, String, String);

struct Remembered {
    fingerprint: [u8; 32],
    /// None while the first call is still on its way.
    reply: Option<Reply>,
    at: Instant,
}

#[derive(Default)]
struct State {
    next: u64,
    pending: HashMap<u64, Pending>,
    calls: HashMap<String, VecDeque<(Instant, bool)>>,
    remembered: HashMap<Key, Remembered>,
    /// The account whose webview is listening.
    ready: Option<String>,
}

/// What Settings shows. Token hashes stay on this side.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub enabled: bool,
    pub connections: Vec<ConnectionView>,
    pub activity: Vec<Activity>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionView {
    pub id: String,
    pub name: String,
    pub level: Level,
    pub created_ms: i64,
    pub last_used_ms: Option<i64>,
}

#[derive(Default)]
pub struct Broker {
    limits: Limits,
    state: Mutex<State>,
    /// Serialises read-modify-write of the access file.
    files: Mutex<()>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

const LOCKED: &str =
    "Questline has no unlocked profile. Open Questline, unlock your profile, then try again.";
const NOT_APPLIED: &str = "Questline did not answer in time. Nothing was changed. Check that the app is open and responding, then try again.";
const UNKNOWN: &str = "Questline started on this but did not answer in time. It may have been applied: list the items before trying again.";
const REVOKED: &str = "Access for this connection was turned off in Questline.";
const CLOSED: &str = "The profile was closed in Questline.";
const INTERRUPTED: &str = "Questline closed or reloaded the profile while working on this. It may have been applied: list the items before trying again.";

/// Codes after which the change may be in the database, so its request_id must not run again.
fn may_have_applied(reply: &Reply) -> bool {
    matches!(reply, Reply::Err { code, .. }
        if matches!(code.as_str(), "maybe_applied" | "outcome_unknown"))
}

fn outcome_of(reply: &Reply) -> Outcome {
    match reply {
        Reply::Ok { .. } => Outcome::Done,
        r if may_have_applied(r) => Outcome::Unknown,
        Reply::Err { .. } => Outcome::Failed,
    }
}

impl Broker {
    pub fn new(limits: Limits) -> Self {
        Broker {
            limits,
            ..Broker::default()
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn files(&self) -> MutexGuard<'_, ()> {
        self.files.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn load(&self, profile: &Profile) -> Result<AccessFile, String> {
        let _guard = self.files();
        AccessFile::load(&profile.dir)
    }

    /// The webview of `account` now listens for requests. It is a new page, so whatever an
    /// earlier one had taken will not be answered.
    pub fn set_ready(&self, account: &str) {
        let _files = self.files();
        let mut state = self.state();
        state.ready = Some(account.to_string());
        let interrupted = Self::interrupt(&mut state, |p| p.claimed.get().is_some());
        drop(state);
        Self::settle(interrupted);
    }

    /// The open profile is closing: nothing more reaches its webview.
    pub fn profile_closed(&self) {
        let _files = self.files();
        let mut state = self.state();
        state.ready = None;
        let interrupted = Self::interrupt(&mut state, |_| true);
        drop(state);
        Self::settle(interrupted);
    }

    /// Cuts the account's calls, then runs `delete` with its access file held still, so a call
    /// that ends meanwhile cannot write the file again.
    pub fn delete_account<T>(&self, account: &str, delete: impl FnOnce() -> T) -> T {
        let _files = self.files();
        let mut state = self.state();
        if state.ready.as_deref() == Some(account) {
            state.ready = None;
        }
        Self::interrupt(&mut state, |p| p.account == account);
        state.remembered.retain(|(a, _, _), _| a != account);
        drop(state);
        delete()
    }

    /// Ends the calls `which` matches, whose webview is gone. Returns the activity entries to
    /// mark unknown.
    fn interrupt(state: &mut State, which: impl Fn(&Pending) -> bool) -> Vec<(PathBuf, String)> {
        let ids: Vec<u64> = state
            .pending
            .iter()
            .filter(|(_, p)| which(p))
            .map(|(id, _)| *id)
            .collect();
        let mut unsettled = Vec::new();
        for id in ids {
            let Some(p) = state.pending.remove(&id) else {
                continue;
            };
            let reply = match p.claimed.get() {
                Some(call) => {
                    unsettled.push((p.dir, call.clone()));
                    let reply = Reply::error("outcome_unknown", INTERRUPTED);
                    // A retry is told the same, not run again.
                    if let Some(r) = p.key.and_then(|k| state.remembered.get_mut(&k)) {
                        r.reply = Some(reply.clone());
                    }
                    reply
                }
                None => {
                    if let Some(key) = &p.key {
                        state.remembered.remove(key);
                    }
                    Reply::error("locked", format!("{CLOSED} Nothing was changed."))
                }
            };
            if let Some(tx) = p.reply {
                let _ = tx.send(reply);
            }
        }
        unsettled
    }

    /// The caller holds the files lock. The log is information only: a failed write is ignored.
    fn settle(entries: Vec<(PathBuf, String)>) {
        for (dir, call) in entries {
            if let Ok(mut file) = AccessFile::load(&dir)
                && file.settle(&call, Outcome::Unknown)
            {
                let _ = file.save(&dir);
            }
        }
    }

    /// One request from the pipe. Dropping the future cancels it unless the webview has it.
    pub async fn handle(&self, host: &dyn Host, request: Request) -> Reply {
        match self.admit(host, request) {
            Ok(Admitted::Answered(reply)) => reply,
            Ok(Admitted::Waiting(ticket, rx)) => self.wait(host, ticket, rx).await,
            Err(reply) => reply,
        }
    }

    fn admit(&self, host: &dyn Host, request: Request) -> Result<Admitted<'_>, Reply> {
        let Some(profile) = host.profile() else {
            return Err(Reply::error("locked", LOCKED));
        };
        let file = self
            .load(&profile)
            .map_err(|m| Reply::error("unavailable", m))?;
        let Some(connection) = file.by_token(&request.token) else {
            return Err(Reply::error(
                "unauthorized",
                "This connection is not valid for the open profile. It was revoked, or it belongs to another profile. Add a connection in Questline: Settings, Connect AI assistants.",
            ));
        };
        if !file.enabled {
            return Err(Reply::error(
                "off",
                "AI assistant access is off. Turn it on in Questline: Settings, Connect AI assistants.",
            ));
        }
        if request.tool == LEVEL_QUERY {
            let data = json!({ "level": connection.level });
            return Ok(Admitted::Answered(Reply::Ok { data }));
        }
        let Some(tool) = tools::find(&request.tool) else {
            return Err(Reply::error("unknown_tool", "There is no such tool."));
        };
        if tool.level > connection.level {
            return Err(Reply::error(
                "forbidden",
                format!(
                    "This connection is \"{}\"; {} needs \"{}\". The person can change that in Questline: Settings, Connect AI assistants.",
                    connection.level.label(),
                    tool.name,
                    tool.level.label()
                ),
            ));
        }
        tools::validate(tool, &request.args).map_err(|m| Reply::error("invalid", m))?;

        let now = Instant::now();
        let mut state = self.state();
        let writes = tool.level > Level::Read;
        let calls = state.calls.entry(connection.id.clone()).or_default();
        while calls
            .front()
            .is_some_and(|(at, _)| now.duration_since(*at) >= Duration::from_secs(60))
        {
            calls.pop_front();
        }
        if calls.len() >= self.limits.per_minute
            || (writes && calls.iter().filter(|(_, w)| *w).count() >= self.limits.writes_per_minute)
        {
            return Err(Reply::error(
                "rate_limited",
                "Too many requests in one minute. Wait a moment. Nothing was changed.",
            ));
        }
        calls.push_back((now, writes));
        if state.ready.as_deref() != Some(profile.account.as_str()) {
            return Err(Reply::error(
                "not_ready",
                "Questline is still opening this profile. Try again in a moment.",
            ));
        }

        let key = request
            .args
            .get("request_id")
            .and_then(Value::as_str)
            .map(|r| {
                (
                    profile.account.clone(),
                    connection.id.clone(),
                    r.to_string(),
                )
            });
        let fingerprint: [u8; 32] =
            Sha256::digest(format!("{}\n{}", tool.name, request.args).as_bytes()).into();
        state
            .remembered
            .retain(|_, r| now.duration_since(r.at) < REMEMBER_FOR);
        if let Some(found) = key.as_ref().and_then(|k| state.remembered.get(k)) {
            if found.fingerprint != fingerprint {
                return Err(Reply::error(
                    "invalid",
                    "That request_id was used for a different call. Use a new one.",
                ));
            }
            return Ok(Admitted::Answered(found.reply.clone().unwrap_or_else(
                || {
                    Reply::error(
                        "in_progress",
                        "The first call with this request_id is still running. Wait, then try again.",
                    )
                },
            )));
        }

        // A webview that never answers must not be remembered for ever.
        state.pending.retain(|_, p| {
            !p.abandoned || now.duration_since(p.claim_by) < Duration::from_secs(600)
        });
        if state.pending.values().filter(|p| !p.abandoned).count() >= self.limits.in_flight {
            return Err(Reply::error(
                "busy",
                "Questline is busy with other requests. Nothing was changed. Try again.",
            ));
        }
        if let Some(k) = &key {
            if state.remembered.len() >= REMEMBER_MAX
                && let Some(oldest) = state
                    .remembered
                    .iter()
                    .filter(|(_, r)| r.reply.is_some())
                    .min_by_key(|(_, r)| r.at)
                    .map(|(k, _)| k.clone())
            {
                state.remembered.remove(&oldest);
            }
            state.remembered.insert(
                k.clone(),
                Remembered {
                    fingerprint,
                    reply: None,
                    at: now,
                },
            );
        }
        state.next += 1;
        let id = state.next;
        let (tx, rx) = oneshot::channel();
        let claimed: Arc<OnceLock<String>> = Arc::default();
        state.pending.insert(
            id,
            Pending {
                account: profile.account.clone(),
                connection: connection.id.clone(),
                tool: &tool.name,
                args: request.args,
                dir: profile.dir.clone(),
                claimed: claimed.clone(),
                abandoned: false,
                claim_by: now + self.limits.claim,
                reply: Some(tx),
                key,
            },
        );
        Ok(Admitted::Waiting(
            Ticket {
                broker: self,
                id,
                connection: connection.id.clone(),
                tool: &tool.name,
                dir: profile.dir,
                claimed,
            },
            rx,
        ))
    }

    async fn wait(
        &self,
        host: &dyn Host,
        ticket: Ticket<'_>,
        mut rx: oneshot::Receiver<Reply>,
    ) -> Reply {
        let lost = || Reply::error("internal", "Questline could not finish this request.");
        let reply = if !host.notify(ticket.id) {
            Reply::error("unavailable", NOT_APPLIED)
        } else {
            match tokio::time::timeout(self.limits.claim, &mut rx).await {
                Ok(r) => r.unwrap_or_else(|_| lost()),
                Err(_) => match self.give_up_unclaimed(&ticket, &mut rx) {
                    Some(reply) => reply,
                    None => {
                        let rest = self.limits.total.saturating_sub(self.limits.claim);
                        match tokio::time::timeout(rest, &mut rx).await {
                            Ok(r) => r.unwrap_or_else(|_| lost()),
                            Err(_) => {
                                self.mark_overrun(&ticket);
                                Reply::error("outcome_unknown", UNKNOWN)
                            }
                        }
                    }
                },
            }
        };
        // A claimed call is logged by `claim` and `finish`.
        if ticket.claimed.get().is_none()
            && let Ok(call) = random_hex(8)
        {
            let _files = self.files();
            if let Ok(mut file) = AccessFile::load(&ticket.dir)
                && file.record(
                    &ticket.connection,
                    ticket.tool,
                    &call,
                    outcome_of(&reply),
                    now_ms(),
                )
            {
                let _ = file.save(&ticket.dir);
            }
        }
        reply
    }

    /// The claim window passed. None: the webview has the call, so keep waiting.
    fn give_up_unclaimed(
        &self,
        ticket: &Ticket<'_>,
        rx: &mut oneshot::Receiver<Reply>,
    ) -> Option<Reply> {
        let mut state = self.state();
        if let Ok(reply) = rx.try_recv() {
            return Some(reply);
        }
        if ticket.claimed.get().is_some() {
            return None;
        }
        if let Some(key) = state.pending.remove(&ticket.id).and_then(|p| p.key) {
            state.remembered.remove(&key);
        }
        Some(Reply::error("timeout", NOT_APPLIED))
    }

    /// The caller is told the outcome is unknown; `finish` corrects the log if it comes.
    fn mark_overrun(&self, ticket: &Ticket<'_>) {
        let _files = self.files();
        let still_running = self.state().pending.contains_key(&ticket.id);
        if let Some(call) = ticket.claimed.get()
            && still_running
        {
            Self::settle(vec![(ticket.dir.clone(), call.clone())]);
        }
    }

    /// The webview takes request `id` to execute it. None: it must not be executed.
    pub fn claim(&self, host: &dyn Host, id: u64) -> Option<Claimed> {
        let profile = host.profile()?;
        let call = random_hex(8).ok()?;
        let _files = self.files();
        let mut file = AccessFile::load(&profile.dir).ok()?;
        let (claimed, connection_id, tool) = {
            let mut state = self.state();
            let p = state.pending.get_mut(&id)?;
            let connection = file.connections.iter().find(|c| c.id == p.connection)?;
            let level = tools::find(p.tool)?.level;
            if p.claimed.get().is_some()
                || !file.enabled
                || p.account != profile.account
                || level > connection.level
                || Instant::now() >= p.claim_by
            {
                return None;
            }
            p.claimed.set(call.clone()).ok()?;
            let claimed = Claimed {
                tool: p.tool.to_string(),
                args: p.args.clone(),
                level: connection.level,
            };
            (claimed, p.connection.clone(), p.tool)
        };
        // Logged before it runs, so a change is never applied without a trace.
        if file.record(&connection_id, tool, &call, Outcome::Started, now_ms()) {
            let _ = file.save(&profile.dir);
        }
        Some(claimed)
    }

    /// The webview's answer for a claimed request.
    pub fn finish(&self, id: u64, reply: Reply) {
        // Held until the log is written, so whoever hears the answer reads it settled.
        let _files = self.files();
        let mut state = self.state();
        if !state
            .pending
            .get(&id)
            .is_some_and(|p| p.claimed.get().is_some())
        {
            return;
        }
        let Some(p) = state.pending.remove(&id) else {
            return;
        };
        let outcome = outcome_of(&reply);
        if let Some(key) = p.key {
            // A clean failure is forgotten so the same request_id can be tried again.
            if reply.is_ok() || may_have_applied(&reply) {
                if let Some(r) = state.remembered.get_mut(&key) {
                    r.reply = Some(reply.clone());
                    r.at = Instant::now();
                }
            } else {
                state.remembered.remove(&key);
            }
        }
        if let Some(tx) = p.reply {
            let _ = tx.send(reply);
        }
        drop(state);
        if let Some(call) = p.claimed.get()
            && let Ok(mut file) = AccessFile::load(&p.dir)
            && file.settle(call, outcome)
        {
            let _ = file.save(&p.dir);
        }
    }

    /// Ends the wait of every request that `which` matches. One the webview already has stays,
    /// with its request_id, until the webview answers: it may still be applied.
    fn cut(&self, which: impl Fn(&Pending) -> bool) {
        let mut state = self.state();
        let ids: Vec<u64> = state
            .pending
            .iter()
            .filter(|(_, p)| which(p))
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            let Some(p) = state.pending.get_mut(&id) else {
                continue;
            };
            let claimed = p.claimed.get().is_some();
            let tail = if claimed {
                p.abandoned = true;
                " The change may already have been applied."
            } else {
                " Nothing was changed."
            };
            if let Some(tx) = p.reply.take() {
                let _ = tx.send(Reply::error("revoked", format!("{REVOKED}{tail}")));
            }
            if !claimed && let Some(key) = state.pending.remove(&id).and_then(|p| p.key) {
                state.remembered.remove(&key);
            }
        }
    }

    // ---- Settings ----

    pub fn overview(&self, profile: &Profile) -> Result<Overview, String> {
        let file = self.load(profile)?;
        Ok(Overview {
            enabled: file.enabled,
            connections: file
                .connections
                .into_iter()
                .map(|c| ConnectionView {
                    id: c.id,
                    name: c.name,
                    level: c.level,
                    created_ms: c.created_ms,
                    last_used_ms: c.last_used_ms,
                })
                .collect(),
            activity: file.activity,
        })
    }

    fn change<T>(
        &self,
        profile: &Profile,
        edit: impl FnOnce(&mut AccessFile) -> Result<T, String>,
    ) -> Result<T, String> {
        let _guard = self.files();
        let mut file = AccessFile::load(&profile.dir)?;
        let out = edit(&mut file)?;
        file.save(&profile.dir)?;
        Ok(out)
    }

    /// Turning off also replaces a damaged file with an empty one; turning on never does.
    pub fn set_enabled(&self, profile: &Profile, enabled: bool) -> Result<(), String> {
        {
            let _files = self.files();
            let mut file = match AccessFile::load(&profile.dir) {
                Ok(file) => file,
                Err(_) if !enabled => AccessFile::default(),
                Err(e) => return Err(e),
            };
            file.enabled = enabled;
            file.save(&profile.dir)?;
        }
        if !enabled {
            self.cut(|p| p.account == profile.account);
        }
        Ok(())
    }

    /// Returns (connection id, token).
    pub fn add(
        &self,
        profile: &Profile,
        name: &str,
        level: Level,
    ) -> Result<(String, String), String> {
        self.change(profile, |f| {
            if !f.enabled {
                return Err("Turn assistant access on first.".into());
            }
            f.add(name, level, now_ms())
        })
    }

    pub fn level_of(&self, profile: &Profile, id: &str) -> Result<Level, String> {
        self.load(profile)?
            .connections
            .iter()
            .find(|c| c.id == id)
            .map(|c| c.level)
            .ok_or_else(|| "That connection no longer exists.".into())
    }

    pub fn set_level(&self, profile: &Profile, id: &str, level: Level) -> Result<(), String> {
        self.change(profile, |f| {
            let c = f
                .connections
                .iter_mut()
                .find(|c| c.id == id)
                .ok_or("That connection no longer exists.")?;
            c.level = level;
            Ok(())
        })?;
        self.cut(|p| p.connection == id && tools::find(p.tool).is_some_and(|t| t.level > level));
        Ok(())
    }

    pub fn revoke(&self, profile: &Profile, id: &str) -> Result<(), String> {
        self.change(profile, |f| {
            f.connections.retain(|c| c.id != id);
            Ok(())
        })?;
        self.cut(|p| p.connection == id);
        self.state()
            .remembered
            .retain(|(_, connection, _), _| connection != id);
        Ok(())
    }
}

enum Admitted<'a> {
    Answered(Reply),
    Waiting(Ticket<'a>, oneshot::Receiver<Reply>),
}

/// Held while a caller waits. Its drop cancels a request nobody has claimed.
struct Ticket<'a> {
    broker: &'a Broker,
    id: u64,
    connection: String,
    tool: &'static str,
    dir: PathBuf,
    claimed: Arc<OnceLock<String>>,
}

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        let mut state = self.broker.state();
        match state.pending.get_mut(&self.id) {
            Some(p) if p.claimed.get().is_some() => {
                p.abandoned = true;
                p.reply = None;
            }
            Some(_) => {
                if let Some(key) = state.pending.remove(&self.id).and_then(|p| p.key) {
                    state.remembered.remove(&key);
                }
            }
            None => {}
        }
    }
}
