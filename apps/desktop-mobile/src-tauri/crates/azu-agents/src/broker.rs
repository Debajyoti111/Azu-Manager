//! The app side of a tool call. A request is authenticated and checked here, then waits for the
//! webview to claim it. Nothing is executed until claimed, and a claim re-checks that the
//! connection still exists, so a timed-out, cancelled or revoked request is never applied later.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

use crate::store::{AccessFile, Activity};
use crate::tools::{self, Level};
use crate::wire::{Reply, Request};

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
    claimed: bool,
    /// The caller stopped waiting while the webview was running it.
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

    /// The webview of `account` now listens for requests.
    pub fn set_ready(&self, account: &str) {
        self.state().ready = Some(account.to_string());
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
        state.pending.insert(
            id,
            Pending {
                account: profile.account.clone(),
                connection: connection.id.clone(),
                tool: &tool.name,
                args: request.args,
                claimed: false,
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
                Err(_)
                    if self
                        .state()
                        .pending
                        .get(&ticket.id)
                        .is_some_and(|p| p.claimed) =>
                {
                    let rest = self.limits.total.saturating_sub(self.limits.claim);
                    match tokio::time::timeout(rest, &mut rx).await {
                        Ok(r) => r.unwrap_or_else(|_| lost()),
                        Err(_) => Reply::error("outcome_unknown", UNKNOWN),
                    }
                }
                Err(_) => Reply::error("timeout", NOT_APPLIED),
            }
        };
        let _guard = self.files();
        if let Ok(mut file) = AccessFile::load(&ticket.dir) {
            file.record(&ticket.connection, ticket.tool, reply.is_ok(), now_ms());
            // Last-used times are information only; a full disk must not fail the call.
            let _ = file.save(&ticket.dir);
        }
        reply
    }

    /// The webview takes request `id` to execute it. None: it must not be executed.
    pub fn claim(&self, host: &dyn Host, id: u64) -> Option<Claimed> {
        let profile = host.profile()?;
        let file = self.load(&profile).ok()?;
        let mut state = self.state();
        let p = state.pending.get_mut(&id)?;
        let connection = file.connections.iter().find(|c| c.id == p.connection)?;
        let level = tools::find(p.tool)?.level;
        if p.claimed
            || !file.enabled
            || p.account != profile.account
            || level > connection.level
            || Instant::now() >= p.claim_by
        {
            return None;
        }
        p.claimed = true;
        Some(Claimed {
            tool: p.tool.to_string(),
            args: p.args.clone(),
            level: connection.level,
        })
    }

    /// The webview's answer for a claimed request.
    pub fn finish(&self, id: u64, reply: Reply) {
        let mut state = self.state();
        if !state.pending.get(&id).is_some_and(|p| p.claimed) {
            return;
        }
        let Some(p) = state.pending.remove(&id) else {
            return;
        };
        if let Some(key) = p.key {
            // Failures are forgotten so the same request_id can be tried again.
            if reply.is_ok() {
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
    }

    /// Ends every waiting request that `which` matches.
    fn cut(&self, which: impl Fn(&Pending) -> bool) {
        let mut state = self.state();
        let ids: Vec<u64> = state
            .pending
            .iter()
            .filter(|(_, p)| which(p))
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            let Some(p) = state.pending.remove(&id) else {
                continue;
            };
            if let Some(key) = &p.key {
                state.remembered.remove(key);
            }
            if let Some(tx) = p.reply {
                let tail = if p.claimed {
                    " The change may already have been applied."
                } else {
                    " Nothing was changed."
                };
                let _ = tx.send(Reply::error("revoked", format!("{REVOKED}{tail}")));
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

    pub fn set_enabled(&self, profile: &Profile, enabled: bool) -> Result<(), String> {
        self.change(profile, |f| {
            f.enabled = enabled;
            Ok(())
        })?;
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
}

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        let mut state = self.broker.state();
        match state.pending.get_mut(&self.id) {
            Some(p) if p.claimed => {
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
