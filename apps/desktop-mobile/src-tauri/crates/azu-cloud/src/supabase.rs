//! Supabase as a [`CloudStore`]: two tables behind row level security, reached over PostgREST,
//! and email one-time codes (or the emailed sign-in link) for sign-in. The SQL that makes the
//! tables is `supabase.sql`.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use ureq::Agent;
use ureq::http::Response;

use crate::crypto;
use crate::drive::{TokenSource, agent};
use crate::project::{Answer, Exposure, Grant, ProjectStore};
use crate::{BlobId, Cancel, CloudError, CloudStore, Kind, is_id};

pub const SETUP_SQL: &str = include_str!("supabase.sql");

/// Batches asked for at once; with `MAX_PAGE_BYTES` this bounds one answer.
const PAGE: usize = 4;
const MAX_PAGE_BYTES: u64 = 24 << 20;
const MAX_JSON: u64 = 1 << 20;
const MAX_DEVICES: usize = 65;
const ON_CONFLICT: &str = "user_id,profile_id,device_id,kind,seq";

fn setup(message: &str) -> CloudError {
    CloudError::Setup(message.into())
}

#[derive(Default, Deserialize)]
struct Fault {
    #[serde(default)]
    code: serde_json::Value,
    #[serde(default)]
    error_code: Option<String>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    msg: Option<String>,
}

impl Fault {
    fn of(a: &Answer) -> Fault {
        serde_json::from_slice(&a.body).unwrap_or_default()
    }
}

/// Failures that no retry and no new sign-in will fix.
fn project_fault(a: &Answer, fault: &Fault) -> Option<CloudError> {
    let text = fault.message.as_deref().unwrap_or_default();
    if a.status == 540 {
        return Some(setup(
            "Your Supabase project is paused. Resume it in the Supabase dashboard, then sync again.",
        ));
    }
    if a.status == 401 && (text.contains("API key") || text.contains("API keys")) {
        return Some(setup(
            "Supabase refused the project key. It may have been disabled or replaced: copy the current publishable key into Developer options and sign in again.",
        ));
    }
    if a.status == 402 {
        return Some(CloudError::Quota);
    }
    None
}

fn rest_error(a: &Answer) -> CloudError {
    let fault = Fault::of(a);
    if let Some(e) = project_fault(a, &fault) {
        return e;
    }
    match (a.status, fault.code.as_str()) {
        (_, Some("PGRST205" | "42P01")) => setup(
            "The Questline tables are not in this Supabase project. Run the SQL from Developer options in its SQL Editor.",
        ),
        (403, _) | (_, Some("42501")) => setup(
            "Supabase refused access to the Questline tables. Run the SQL from Developer options again.",
        ),
        (401, _) => CloudError::Unauthorized,
        _ => a.common_error(),
    }
}

/// The sign-in half of a project. Nothing here is stored.
pub struct Auth {
    agent: Agent,
    base: String,
    key: String,
}

impl Auth {
    /// `base` is the checked project URL, or a mock server's in tests.
    pub fn new(base: &str, key: &str) -> Self {
        Auth {
            agent: agent(),
            base: base.into(),
            key: key.into(),
        }
    }

    fn post(
        &self,
        path: &str,
        body: serde_json::Value,
        cancel: &Cancel,
    ) -> Result<Answer, CloudError> {
        cancel.check()?;
        Answer::read(
            self.agent
                .post(format!("{}/auth/v1/{path}", self.base))
                .header("apikey", &self.key)
                .header("Content-Type", "application/json")
                .send(body.to_string().as_str()),
            MAX_JSON,
        )
    }

    /// Emails a code (or link, with Supabase's default template) to `email`.
    pub fn send_code(&self, email: &str, cancel: &Cancel) -> Result<(), CloudError> {
        let a = self.post(
            "otp",
            serde_json::json!({ "email": email, "create_user": true }),
            cancel,
        )?;
        if a.ok() {
            return Ok(());
        }
        Err(sign_in_error(&a))
    }

    /// `secret` is the emailed code, or the whole sign-in link copied from the email.
    pub fn verify(&self, email: &str, secret: &str, cancel: &Cancel) -> Result<Grant, CloudError> {
        let secret = secret.trim();
        let body = if secret.contains("://") {
            let (token_hash, kind) = self.link_token(secret)?;
            serde_json::json!({ "type": kind, "token_hash": token_hash })
        } else {
            let code: String = secret.chars().filter(|c| !c.is_whitespace()).collect();
            if !(6..=10).contains(&code.len()) || !code.bytes().all(|b| b.is_ascii_digit()) {
                return Err(setup(
                    "Enter the code from the email, or paste the whole sign-in link.",
                ));
            }
            serde_json::json!({ "type": "email", "email": email, "token": code })
        };
        let a = self.post("verify", body, cancel)?;
        if !a.ok() {
            return Err(sign_in_error(&a));
        }
        grant(&a)
    }

    pub fn refresh(&self, refresh_token: &str, cancel: &Cancel) -> Result<Grant, CloudError> {
        let a = self.post(
            "token?grant_type=refresh_token",
            serde_json::json!({ "refresh_token": refresh_token }),
            cancel,
        )?;
        if a.ok() {
            return grant(&a);
        }
        if let Some(e) = project_fault(&a, &Fault::of(&a)) {
            return Err(e);
        }
        Err(match a.status {
            // Spent, revoked or expired: only a new sign-in helps.
            400 | 401 | 403 | 404 => CloudError::Unauthorized,
            _ => a.common_error(),
        })
    }

    /// Takes the one-time token out of a pasted link. The link itself is never requested.
    fn link_token<'a>(&self, link: &'a str) -> Result<(&'a str, &'a str), CloudError> {
        let refused = || setup("That is not a sign-in link from this Supabase project.");
        let query = link
            .strip_prefix(self.base.as_str())
            .and_then(|rest| rest.strip_prefix("/auth/v1/verify?"))
            .ok_or_else(refused)?;
        let value = |name: &str| {
            query
                .split('&')
                .filter_map(|kv| kv.split_once('='))
                .find(|(k, _)| *k == name)
                .map(|(_, v)| v)
        };
        let token = value("token")
            .filter(|t| {
                (6..=200).contains(&t.len())
                    && t.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            })
            .ok_or_else(refused)?;
        let kind = value("type")
            .filter(|k| matches!(*k, "magiclink" | "signup" | "email"))
            .ok_or_else(refused)?;
        Ok((token, kind))
    }
}

fn sign_in_error(a: &Answer) -> CloudError {
    let fault = Fault::of(a);
    if let Some(e) = project_fault(a, &fault) {
        return e;
    }
    match fault.error_code.as_deref() {
        Some("otp_expired") => setup(
            "That code or link is wrong, used or expired. Send a new one and use the newest email.",
        ),
        Some("over_email_send_rate_limit" | "over_request_rate_limit") => setup(
            "Supabase is limiting sign-in emails (its built-in sender allows about 2 an hour). Wait, then try again.",
        ),
        Some("email_address_not_authorized") => setup(
            "Supabase's built-in email sender only writes to members of your Supabase organisation. Use that address, or add your own SMTP server.",
        ),
        Some("signup_disabled" | "otp_disabled") => setup(
            "This project does not allow that sign-in. In Supabase, enable the Email provider, and allow sign-ups until your account exists.",
        ),
        _ if a.status == 429 || a.status >= 500 || a.status == 408 => a.common_error(),
        _ => {
            let text = fault.msg.or(fault.message).unwrap_or_default();
            let text: String = text.chars().filter(|c| !c.is_control()).take(120).collect();
            CloudError::Setup(
                format!("Supabase refused the sign-in. {text}")
                    .trim()
                    .into(),
            )
        }
    }
}

fn grant(a: &Answer) -> Result<Grant, CloudError> {
    let v: serde_json::Value = a.json()?;
    Grant::new(
        v["access_token"].as_str(),
        v["refresh_token"].as_str(),
        v["expires_in"].as_u64().unwrap_or(3600),
        v["user"]["id"].as_str(),
        v["user"]["email"].as_str(),
    )
}

pub struct SupabaseStore<T> {
    tokens: T,
    agent: Agent,
    base: String,
    key: String,
}

#[derive(Deserialize)]
struct Row {
    seq: u64,
    body: String,
}

#[derive(Deserialize)]
struct DeviceRow {
    device_id: String,
}

#[derive(Deserialize)]
struct ProfileRow {
    profile_id: String,
}

fn checked(profile_id: &str, device_id: &str) -> Result<(), CloudError> {
    if is_id(profile_id) && is_id(device_id) {
        Ok(())
    } else {
        Err(CloudError::Protocol("bad profile or device id".into()))
    }
}

/// PostgREST filters for one device's blobs of one kind.
fn of(profile_id: &str, device_id: &str, kind: Kind) -> [(&'static str, String); 3] {
    [
        ("profile_id", format!("eq.{profile_id}")),
        ("device_id", format!("eq.{device_id}")),
        ("kind", format!("eq.{}", kind.as_str())),
    ]
}

impl<T: TokenSource> SupabaseStore<T> {
    pub fn new(base: &str, key: &str, tokens: T) -> Self {
        SupabaseStore {
            tokens,
            agent: agent(),
            base: base.into(),
            key: key.into(),
        }
    }

    fn table(&self, name: &str) -> String {
        format!("{}/rest/v1/{name}", self.base)
    }

    /// Runs one request as the signed-in person; a refused token is replaced once.
    fn send(
        &self,
        cancel: &Cancel,
        limit: u64,
        request: impl Fn(&Agent, &str) -> Result<Response<ureq::Body>, ureq::Error>,
    ) -> Result<Answer, CloudError> {
        for attempt in 0..2 {
            cancel.check()?;
            let token = self.tokens.token(cancel)?;
            let a = Answer::read(request(&self.agent, &format!("Bearer {token}")), limit)?;
            if a.ok() {
                return Ok(a);
            }
            let e = rest_error(&a);
            if e == CloudError::Unauthorized {
                self.tokens.rejected(&token);
                if attempt == 0 {
                    continue;
                }
            }
            return Err(e);
        }
        Err(CloudError::Unauthorized)
    }

    fn get(
        &self,
        table: &str,
        query: &[(&str, String)],
        limit: u64,
        cancel: &Cancel,
    ) -> Result<Answer, CloudError> {
        let url = self.table(table);
        self.send(cancel, limit, |agent, auth| {
            let mut r = agent
                .get(&url)
                .header("apikey", &self.key)
                .header("Authorization", auth);
            for (k, v) in query {
                r = r.query(*k, v);
            }
            r.call()
        })
    }

    /// Insert that leaves an existing row alone, so a repeated upload changes nothing.
    fn insert(
        &self,
        table: &str,
        on_conflict: &str,
        row: &serde_json::Value,
        cancel: &Cancel,
    ) -> Result<(), CloudError> {
        let url = self.table(table);
        let body = row.to_string();
        self.send(cancel, MAX_JSON, |agent, auth| {
            agent
                .post(&url)
                .header("apikey", &self.key)
                .header("Authorization", auth)
                .header("Content-Type", "application/json")
                .header("Prefer", "resolution=ignore-duplicates,return=minimal")
                .query("on_conflict", on_conflict)
                .send(body.as_str())
        })?;
        Ok(())
    }
}

impl<T: TokenSource> CloudStore for SupabaseStore<T> {
    fn put(&self, id: &BlobId, body: &[u8], cancel: &Cancel) -> Result<(), CloudError> {
        checked(&id.profile_id, &id.device_id)?;
        let row = serde_json::json!({
            "profile_id": id.profile_id,
            "device_id": id.device_id,
            "kind": id.kind.as_str(),
            "seq": id.seq,
            "body": STANDARD.encode(body),
        });
        self.insert("azu_blobs", ON_CONFLICT, &row, cancel)
    }

    fn list_after(
        &self,
        profile_id: &str,
        device_id: &str,
        kind: Kind,
        after: Option<u64>,
        limit: usize,
        cancel: &Cancel,
    ) -> Result<Vec<(BlobId, Vec<u8>)>, CloudError> {
        checked(profile_id, device_id)?;
        // The project may cap rows lower still; callers read on until a page is empty.
        let limit = if kind == Kind::Ops {
            limit.min(PAGE)
        } else {
            limit
        };
        let mut query = vec![
            ("select", "seq,body".to_owned()),
            ("order", "seq.asc".to_owned()),
            ("limit", limit.to_string()),
        ];
        query.extend(of(profile_id, device_id, kind));
        if let Some(a) = after {
            query.push(("seq", format!("gt.{a}")));
        }
        let rows: Vec<Row> = self
            .get("azu_blobs", &query, MAX_PAGE_BYTES, cancel)?
            .json()?;
        rows.into_iter()
            .take(limit)
            .map(|r| {
                let body = STANDARD
                    .decode(r.body)
                    .map_err(|_| CloudError::Protocol("unreadable row".into()))?;
                let id = BlobId {
                    profile_id: profile_id.into(),
                    device_id: device_id.into(),
                    kind,
                    seq: r.seq,
                };
                Ok((id, body))
            })
            .collect()
    }

    fn register_profile(
        &self,
        profile_id: &str,
        username: &str,
        cancel: &Cancel,
    ) -> Result<(), CloudError> {
        checked(profile_id, profile_id)?;
        let row = serde_json::json!({ "profile_id": profile_id, "username": username });
        self.insert("azu_profiles", "user_id,profile_id", &row, cancel)
    }

    fn find_profiles(&self, username: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError> {
        let query = [
            ("select", "profile_id".to_owned()),
            ("username", format!("eq.{username}")),
            ("limit", "32".to_owned()),
        ];
        let rows: Vec<ProfileRow> = self.get("azu_profiles", &query, MAX_JSON, cancel)?.json()?;
        Ok(rows
            .into_iter()
            .map(|r| r.profile_id)
            .filter(|p| is_id(p))
            .collect())
    }

    fn devices(&self, profile_id: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError> {
        checked(profile_id, profile_id)?;
        // PostgREST has no DISTINCT: step from one device id to the next along the key.
        let mut out: Vec<String> = Vec::new();
        loop {
            let mut query = vec![
                ("select", "device_id".to_owned()),
                ("profile_id", format!("eq.{profile_id}")),
                ("order", "device_id.asc".to_owned()),
                ("limit", "1".to_owned()),
            ];
            if let Some(last) = out.last() {
                query.push(("device_id", format!("gt.{last}")));
            }
            let rows: Vec<DeviceRow> = self.get("azu_blobs", &query, MAX_JSON, cancel)?.json()?;
            let Some(next) = rows.into_iter().next() else {
                return Ok(out);
            };
            let forward = out.last().is_none_or(|last| next.device_id > *last);
            if !is_id(&next.device_id) || !forward || out.len() >= MAX_DEVICES {
                return Err(CloudError::Protocol("unreadable device list".into()));
            }
            out.push(next.device_id);
        }
    }

    fn delete_upto(&self, id: &BlobId, cancel: &Cancel) -> Result<(), CloudError> {
        checked(&id.profile_id, &id.device_id)?;
        let url = self.table("azu_blobs");
        let mut query = of(&id.profile_id, &id.device_id, id.kind).to_vec();
        // The column is a signed bigint.
        query.push(("seq", format!("lte.{}", id.seq.min(i64::MAX as u64))));
        self.send(cancel, MAX_JSON, |agent, auth| {
            let mut r = agent
                .delete(&url)
                .header("apikey", &self.key)
                .header("Authorization", auth);
            for (k, v) in &query {
                r = r.query(*k, v);
            }
            r.call()
        })?;
        Ok(())
    }
}

/// Query filters, as name and value.
type Filter = [(&'static str, String)];

/// A user id nobody has.
fn nobody() -> Result<String, CloudError> {
    let h = hex::encode(crypto::random::<16>()?);
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    ))
}

/// The answer a correct setup gives: no grant, or the row policy said no.
fn refused(a: &Answer) -> bool {
    matches!(a.status, 401 | 403) && Fault::of(a).code.as_str() == Some("42501")
}

impl<T: TokenSource> SupabaseStore<T> {
    /// Rows a GET or DELETE got at; none when refused.
    fn reached(&self, a: Answer) -> Result<bool, CloudError> {
        if refused(&a) {
            return Ok(false);
        }
        if !a.ok() {
            return Err(rest_error(&a));
        }
        Ok(!a.json::<Vec<serde_json::Value>>()?.is_empty())
    }

    /// Whether an insert got past the access rules. Rules are checked before constraints,
    /// so a row turned down by a constraint was let through by them.
    fn inserted(
        &self,
        table: &str,
        row: &serde_json::Value,
        auth: Option<&str>,
    ) -> Result<bool, CloudError> {
        let mut r = self
            .agent
            .post(self.table(table))
            .header("apikey", &self.key)
            .header("Content-Type", "application/json")
            .header("Prefer", "return=minimal");
        if let Some(auth) = auth {
            r = r.header("Authorization", auth);
        }
        let a = Answer::read(r.send(row.to_string().as_str()), MAX_JSON)?;
        if refused(&a) {
            return Ok(false);
        }
        let constraint = Fault::of(&a)
            .code
            .as_str()
            .is_some_and(|c| c.starts_with("23"));
        if a.ok() || constraint {
            return Ok(true);
        }
        Err(rest_error(&a))
    }
}

impl<T: TokenSource> ProjectStore for SupabaseStore<T> {
    fn exposed(&self, id: &BlobId, cancel: &Cancel) -> Result<Option<Exposure>, CloudError> {
        cancel.check()?;
        checked(&id.profile_id, &id.device_id)?;
        let blob = of(&id.profile_id, &id.device_id, id.kind);
        let profile = [("profile_id", format!("eq.{}", id.profile_id))];
        let tables: [(&str, &str, &Filter); 2] = [
            ("azu_blobs", "seq", &blob),
            ("azu_profiles", "profile_id", &profile),
        ];
        let other = nobody()?;
        let row = |table: &str| {
            if table == "azu_blobs" {
                serde_json::json!({
                    "user_id": other, "profile_id": id.profile_id, "device_id": id.device_id,
                    "kind": id.kind.as_str(), "seq": 1, "body": "",
                })
            } else {
                serde_json::json!({
                    "user_id": other, "profile_id": id.profile_id, "username": "questline.selftest",
                })
            }
        };

        // Without a sign-in: read, add, delete.
        for (table, column, filter) in tables {
            cancel.check()?;
            let mut read = self
                .agent
                .get(self.table(table))
                .header("apikey", &self.key)
                .query("select", column)
                .query("limit", "1");
            let mut delete = self
                .agent
                .delete(self.table(table))
                .header("apikey", &self.key)
                .header("Prefer", "return=representation");
            for (k, v) in filter {
                read = read.query(*k, v);
                delete = delete.query(*k, v);
            }
            if self.reached(Answer::read(read.call(), MAX_JSON)?)?
                || self.inserted(table, &row(table), None)?
                || self.reached(Answer::read(delete.call(), MAX_JSON)?)?
            {
                return Ok(Some(Exposure::Strangers));
            }
        }

        // Signed in: nothing of another account's, neither seen nor added.
        let auth = format!("Bearer {}", self.tokens.token(cancel)?);
        for (table, _, filter) in tables {
            cancel.check()?;
            let mine: Vec<serde_json::Value> = {
                let mut query = vec![("select", "user_id".to_owned()), ("limit", "1".to_owned())];
                query.extend_from_slice(filter);
                self.get(table, &query, MAX_JSON, cancel)?.json()?
            };
            let Some(me) = mine.first().and_then(|r| r["user_id"].as_str()) else {
                return Err(CloudError::Protocol("the test row is gone".into()));
            };
            let theirs = self
                .agent
                .get(self.table(table))
                .header("apikey", &self.key)
                .header("Authorization", &auth)
                .query("select", "user_id")
                .query("user_id", format!("neq.{me}"))
                .query("limit", "1");
            if self.reached(Answer::read(theirs.call(), MAX_JSON)?)?
                || self.inserted(table, &row(table), Some(&auth))?
            {
                return Ok(Some(Exposure::OtherAccounts));
            }
        }
        Ok(None)
    }

    fn forget_test(&self, id: &BlobId, cancel: &Cancel) -> Result<(), CloudError> {
        self.delete_upto(id, cancel)?;
        let url = self.table("azu_profiles");
        self.send(cancel, MAX_JSON, |agent, auth| {
            agent
                .delete(&url)
                .header("apikey", &self.key)
                .header("Authorization", auth)
                .query("profile_id", format!("eq.{}", id.profile_id))
                .call()
        })?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "supabase_tests.rs"]
mod tests;
