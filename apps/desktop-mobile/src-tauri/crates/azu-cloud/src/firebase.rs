//! Firebase as a [`CloudStore`]: Firestore documents over REST, guarded by `firestore.rules`,
//! and email and password sign-in over the Identity Toolkit REST API. Every request goes to a
//! fixed Google host; nothing pasted by the person is used as a URL.
//!
//! Layout: `users/{uid}/profiles/{pid}` (the username), `…/devices/{did}` (an empty marker, as
//! Firestore cannot list subcollections for a signed-in person) and `…/{kind}/{seq}`. A blob
//! too big for one document continues in `…/{seq}/more/{hash}-{n}`.

use std::collections::HashSet;
use std::sync::Mutex;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use ureq::Agent;
use ureq::http::Response;

use crate::crypto;
use crate::drive::{TokenSource, agent};
use crate::project::{Answer, Exposure, Grant, ProjectStore};
use crate::{BlobId, Cancel, CloudError, CloudStore, Kind, is_id};

pub const RULES: &str = include_str!("firestore.rules");

/// Bytes in one document, under Firestore's 1 MiB limit.
const CHUNK: usize = 700_000;
const MAX_PARTS: usize = 8;
const PAGE: usize = 5;
const MAX_JSON: u64 = 10 << 20;
const MAX_PAGES: usize = 50;

fn setup(message: &str) -> CloudError {
    CloudError::Setup(message.into())
}

/// Where Google's three services live; a mock or emulator in tests.
#[derive(Clone)]
pub struct Hosts {
    pub auth: String,
    pub token: String,
    pub store: String,
}

impl Default for Hosts {
    fn default() -> Self {
        Hosts {
            auth: "https://identitytoolkit.googleapis.com".into(),
            token: "https://securetoken.googleapis.com".into(),
            store: "https://firestore.googleapis.com".into(),
        }
    }
}

fn message(a: &Answer) -> String {
    let v: Value = serde_json::from_slice(&a.body).unwrap_or_default();
    // A streaming method such as runQuery wraps its error in an array.
    let v = v.get(0).unwrap_or(&v);
    v["error"]["message"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

fn key_fault(text: &str) -> Option<CloudError> {
    (text.contains("API key") || text.contains("API_KEY") || text.contains("are blocked")).then(
        || {
            setup(
                "Google refused the API key. Copy the current key from Firebase project settings, and allow it to use Identity Toolkit, Token Service and Firestore.",
            )
        },
    )
}

fn store_error(a: &Answer) -> CloudError {
    let text = message(a);
    if let Some(e) = key_fault(&text) {
        return e;
    }
    match a.status {
        401 => CloudError::Unauthorized,
        403 if text.contains("has not been used") || text.contains("is disabled") => setup(
            "Firestore is not switched on. In the Firebase console, create a Firestore database, then try again.",
        ),
        403 => setup(
            "Firestore refused access. Paste the rules from Developer options into Firestore, Rules, and publish them.",
        ),
        404 => setup(
            "This Firebase project has no Firestore database named (default). Create one, then try again.",
        ),
        _ => a.common_error(),
    }
}

/// The sign-in half of a project. The password is sent once and never kept.
pub struct Auth {
    agent: Agent,
    hosts: Hosts,
    api_key: String,
}

impl Auth {
    pub fn new(api_key: &str, hosts: Hosts) -> Self {
        Auth {
            agent: agent(),
            hosts,
            api_key: api_key.into(),
        }
    }

    pub fn password(
        &self,
        email: &str,
        password: &str,
        create: bool,
        cancel: &Cancel,
    ) -> Result<Grant, CloudError> {
        cancel.check()?;
        let method = if create {
            "signUp"
        } else {
            "signInWithPassword"
        };
        let body = zeroize::Zeroizing::new(
            json!({ "email": email, "password": password, "returnSecureToken": true }).to_string(),
        );
        let a = Answer::read(
            self.agent
                .post(format!("{}/v1/accounts:{method}", self.hosts.auth))
                .query("key", &self.api_key)
                .header("Content-Type", "application/json")
                .send(body.as_str()),
            MAX_JSON,
        )?;
        if !a.ok() {
            return Err(sign_in_error(&a));
        }
        let v: Value = a.json()?;
        Grant::new(
            v["idToken"].as_str(),
            v["refreshToken"].as_str(),
            seconds(&v["expiresIn"]),
            v["localId"].as_str(),
            v["email"].as_str(),
        )
    }

    pub fn refresh(&self, refresh_token: &str, cancel: &Cancel) -> Result<Grant, CloudError> {
        cancel.check()?;
        let a = Answer::read(
            self.agent
                .post(format!("{}/v1/token", self.hosts.token))
                .query("key", &self.api_key)
                .send_form([
                    ("grant_type", "refresh_token"),
                    ("refresh_token", refresh_token),
                ]),
            MAX_JSON,
        )?;
        if !a.ok() {
            if let Some(e) = key_fault(&message(&a)) {
                return Err(e);
            }
            return Err(match a.status {
                400 | 401 | 403 => CloudError::Unauthorized,
                _ => a.common_error(),
            });
        }
        let v: Value = a.json()?;
        Grant::new(
            v["id_token"].as_str(),
            v["refresh_token"].as_str(),
            seconds(&v["expires_in"]),
            v["user_id"].as_str(),
            None,
        )
    }
}

/// Google sends durations as strings.
fn seconds(v: &Value) -> u64 {
    v.as_str().and_then(|s| s.parse().ok()).unwrap_or(3600)
}

fn sign_in_error(a: &Answer) -> CloudError {
    let text = message(a);
    if let Some(e) = key_fault(&text) {
        return e;
    }
    // "WEAK_PASSWORD : Password should be at least 6 characters"
    let code = text.split([' ', ':']).next().unwrap_or_default();
    match code {
        "INVALID_LOGIN_CREDENTIALS" | "INVALID_PASSWORD" | "EMAIL_NOT_FOUND" => setup(
            "Wrong email or password. If you have no account in this project yet, tick Create a new account.",
        ),
        "EMAIL_EXISTS" => setup("That email already has an account here. Sign in instead."),
        "WEAK_PASSWORD" => setup("Use a password of at least 6 characters."),
        "INVALID_EMAIL" => setup("That email address is not valid."),
        "OPERATION_NOT_ALLOWED" | "PASSWORD_LOGIN_DISABLED" => setup(
            "Email and password sign-in is off. In Firebase, open Authentication, Sign-in method, and enable Email/Password.",
        ),
        "CONFIGURATION_NOT_FOUND" => setup(
            "Authentication is not set up in this Firebase project. Open Authentication in the console and enable Email/Password.",
        ),
        "ADMIN_ONLY_OPERATION" => {
            setup("This project does not allow new accounts. Sign in with an existing one.")
        }
        "USER_DISABLED" => setup("That account is disabled in the Firebase project."),
        "TOO_MANY_ATTEMPTS_TRY_LATER" => CloudError::RateLimited { retry_after: None },
        _ if a.status == 429 || a.status >= 500 || a.status == 408 => a.common_error(),
        _ => setup("Firebase refused the sign-in."),
    }
}

pub struct FirestoreStore<T> {
    tokens: T,
    agent: Agent,
    /// `projects/{id}/databases/(default)/documents`
    root: String,
    origin: String,
    api_key: String,
    user_id: String,
    /// Device markers already written by this store.
    marked: Mutex<HashSet<(String, String)>>,
}

#[derive(Deserialize)]
struct Document {
    name: String,
    #[serde(default)]
    fields: Value,
}

impl Document {
    fn id(&self) -> &str {
        self.name.rsplit('/').next().unwrap_or_default()
    }

    fn bytes(&self) -> Result<Vec<u8>, CloudError> {
        self.fields["body"]["bytesValue"]
            .as_str()
            .and_then(|b| STANDARD.decode(b).ok())
            .ok_or_else(|| CloudError::Protocol("unreadable document".into()))
    }

    /// The extra documents this blob continues in.
    fn more(&self) -> Result<Vec<String>, CloudError> {
        let bad = || CloudError::Protocol("unreadable document".into());
        let Some(parts) = self.fields["parts"]["integerValue"].as_str() else {
            return Ok(Vec::new());
        };
        let parts: usize = parts.parse().map_err(|_| bad())?;
        let hash = self.fields["hash"]["stringValue"]
            .as_str()
            .ok_or_else(bad)?;
        if parts > MAX_PARTS || !is_id(hash) {
            return Err(bad());
        }
        Ok((1..parts).map(|n| format!("{hash}-{n}")).collect())
    }
}

fn bytes_field(body: &[u8]) -> Value {
    json!({ "bytesValue": STANDARD.encode(body) })
}

impl<T: TokenSource> FirestoreStore<T> {
    pub fn new(project_id: &str, api_key: &str, user_id: &str, hosts: &Hosts, tokens: T) -> Self {
        FirestoreStore {
            tokens,
            agent: agent(),
            root: format!("projects/{project_id}/databases/(default)/documents"),
            origin: hosts.store.clone(),
            api_key: api_key.into(),
            user_id: user_id.into(),
            marked: Mutex::default(),
        }
    }

    /// Path below the database root for a profile.
    fn profile(&self, profile_id: &str) -> Result<String, CloudError> {
        if !is_id(profile_id) {
            return Err(CloudError::Protocol("bad profile id".into()));
        }
        Ok(format!("users/{}/profiles/{profile_id}", self.user_id))
    }

    fn device(&self, profile_id: &str, device_id: &str) -> Result<String, CloudError> {
        if !is_id(device_id) {
            return Err(CloudError::Protocol("bad device id".into()));
        }
        Ok(format!("{}/devices/{device_id}", self.profile(profile_id)?))
    }

    fn url(&self, path: &str) -> String {
        format!("{}/v1/{}/{path}", self.origin, self.root)
    }

    /// Runs one request as the signed-in person; a refused token is replaced once.
    fn send(
        &self,
        cancel: &Cancel,
        request: impl Fn(&Agent, &str) -> Result<Response<ureq::Body>, ureq::Error>,
    ) -> Result<Answer, CloudError> {
        for attempt in 0..2 {
            cancel.check()?;
            let token = self.tokens.token(cancel)?;
            let a = Answer::read(request(&self.agent, &format!("Bearer {token}")), MAX_JSON)?;
            if a.status == 401 {
                self.tokens.rejected(&token);
                if attempt == 0 {
                    continue;
                }
                return Err(CloudError::Unauthorized);
            }
            return Ok(a);
        }
        Err(CloudError::Unauthorized)
    }

    fn get(
        &self,
        path: &str,
        query: &[(&str, &str)],
        cancel: &Cancel,
    ) -> Result<Answer, CloudError> {
        let url = self.url(path);
        self.send(cancel, |agent, auth| {
            let mut r = agent
                .get(&url)
                .header("Authorization", auth)
                .query("key", &self.api_key);
            for (k, v) in query {
                r = r.query(*k, *v);
            }
            r.call()
        })
    }

    /// Creates a document. One that already exists is left as it is and counts as done.
    fn create(
        &self,
        collection: &str,
        id: &str,
        fields: &Value,
        cancel: &Cancel,
    ) -> Result<(), CloudError> {
        let url = self.url(collection);
        let body = json!({ "fields": fields }).to_string();
        let a = self.send(cancel, |agent, auth| {
            agent
                .post(&url)
                .header("Authorization", auth)
                .header("Content-Type", "application/json")
                .query("key", &self.api_key)
                .query("documentId", id)
                .send(body.as_str())
        })?;
        if a.ok() || a.status == 409 {
            return Ok(());
        }
        // The rules judge a create over an existing document as an update, which they deny.
        if a.status == 403 && self.get(&format!("{collection}/{id}"), &[], cancel)?.ok() {
            return Ok(());
        }
        Err(store_error(&a))
    }

    fn remove(&self, path: &str, cancel: &Cancel) -> Result<(), CloudError> {
        let url = self.url(path);
        let a = self.send(cancel, |agent, auth| {
            agent
                .delete(&url)
                .header("Authorization", auth)
                .query("key", &self.api_key)
                .call()
        })?;
        if a.ok() || a.status == 404 {
            Ok(())
        } else {
            Err(store_error(&a))
        }
    }

    /// Every document of a collection, following the server's pages.
    fn list(&self, collection: &str, cancel: &Cancel) -> Result<Vec<Document>, CloudError> {
        #[derive(Deserialize)]
        struct Page {
            #[serde(default)]
            documents: Vec<Document>,
            #[serde(rename = "nextPageToken")]
            next: Option<String>,
        }
        let mut out = Vec::new();
        let mut token: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut query = vec![("pageSize", "100")];
            if let Some(t) = &token {
                query.push(("pageToken", t));
            }
            let a = self.get(collection, &query, cancel)?;
            if !a.ok() {
                return Err(store_error(&a));
            }
            let page: Page = a.json()?;
            out.extend(page.documents);
            match page.next {
                Some(n) if !n.is_empty() => token = Some(n),
                _ => return Ok(out),
            }
        }
        Err(CloudError::Protocol("too many documents".into()))
    }

    /// Blob documents of one kind in seq order, from after `after` up to `upto`.
    fn query(
        &self,
        device: &str,
        kind: Kind,
        (after, upto): (Option<u64>, Option<u64>),
        limit: usize,
        cancel: &Cancel,
    ) -> Result<Vec<(u64, Document)>, CloudError> {
        let cursor = |seq: u64| json!({ "referenceValue": format!("{}/{device}/{}/{seq:020}", self.root, kind.as_str()) });
        let mut q = json!({
            "from": [{ "collectionId": kind.as_str() }],
            "orderBy": [{ "field": { "fieldPath": "__name__" }, "direction": "ASCENDING" }],
            "limit": limit,
        });
        if let Some(a) = after {
            q["startAt"] = json!({ "values": [cursor(a)], "before": false });
        }
        if let Some(u) = upto {
            q["endAt"] = json!({ "values": [cursor(u)], "before": false });
        }
        let url = format!("{}:runQuery", self.url(device));
        let body = json!({ "structuredQuery": q }).to_string();
        let a = self.send(cancel, |agent, auth| {
            agent
                .post(&url)
                .header("Authorization", auth)
                .header("Content-Type", "application/json")
                .query("key", &self.api_key)
                .send(body.as_str())
        })?;
        if !a.ok() {
            return Err(store_error(&a));
        }
        #[derive(Deserialize)]
        struct Item {
            document: Option<Document>,
        }
        let items: Vec<Item> = a.json()?;
        Ok(items
            .into_iter()
            .filter_map(|i| i.document)
            .filter_map(|d| Some((d.id().parse().ok()?, d)))
            .take(limit)
            .collect())
    }
}

impl<T: TokenSource> CloudStore for FirestoreStore<T> {
    fn put(&self, id: &BlobId, body: &[u8], cancel: &Cancel) -> Result<(), CloudError> {
        let device = self.device(&id.profile_id, &id.device_id)?;
        let parts = body.len().div_ceil(CHUNK).max(1);
        if parts > MAX_PARTS {
            return Err(CloudError::Protocol("batch too large".into()));
        }
        let marker = (id.profile_id.clone(), id.device_id.clone());
        let marked = self
            .marked
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .contains(&marker);
        if !marked {
            let devices = format!("{}/devices", self.profile(&id.profile_id)?);
            self.create(&devices, &id.device_id, &json!({}), cancel)?;
            self.marked
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .insert(marker);
        }
        let collection = format!("{device}/{}", id.kind.as_str());
        let seq = format!("{:020}", id.seq);
        let mut chunks = body.chunks(CHUNK);
        let first = chunks.next().unwrap_or_default();
        let mut fields = json!({ "body": bytes_field(first) });
        if parts > 1 {
            // Named by content: a retry with a fresh encryption cannot mix with an earlier one.
            // The first document is written last, so a blob is visible only when whole.
            let hash = hex::encode(&Sha256::digest(body)[..16]);
            for (n, chunk) in chunks.enumerate() {
                let more = format!("{collection}/{seq}/more");
                let part = json!({ "body": bytes_field(chunk) });
                self.create(&more, &format!("{hash}-{}", n + 1), &part, cancel)?;
            }
            fields["parts"] = json!({ "integerValue": parts.to_string() });
            fields["hash"] = json!({ "stringValue": hash });
        }
        self.create(&collection, &seq, &fields, cancel)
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
        let device = self.device(profile_id, device_id)?;
        let limit = if kind == Kind::Ops {
            limit.min(PAGE)
        } else {
            limit
        };
        let mut out = Vec::new();
        for (seq, doc) in self.query(&device, kind, (after, None), limit, cancel)? {
            let mut body = doc.bytes()?;
            for part in doc.more()? {
                let path = format!("{device}/{}/{seq:020}/more/{part}", kind.as_str());
                let a = self.get(&path, &[], cancel)?;
                if !a.ok() {
                    return Err(store_error(&a));
                }
                body.extend(a.json::<Document>()?.bytes()?);
            }
            let id = BlobId {
                profile_id: profile_id.into(),
                device_id: device_id.into(),
                kind,
                seq,
            };
            out.push((id, body));
        }
        Ok(out)
    }

    fn register_profile(
        &self,
        profile_id: &str,
        username: &str,
        cancel: &Cancel,
    ) -> Result<(), CloudError> {
        self.profile(profile_id)?;
        let profiles = format!("users/{}/profiles", self.user_id);
        let fields = json!({ "username": { "stringValue": username } });
        self.create(&profiles, profile_id, &fields, cancel)
    }

    fn find_profiles(&self, username: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError> {
        let profiles = format!("users/{}/profiles", self.user_id);
        Ok(self
            .list(&profiles, cancel)?
            .into_iter()
            .filter(|d| d.fields["username"]["stringValue"].as_str() == Some(username))
            .map(|d| d.id().to_owned())
            .filter(|p| is_id(p))
            .collect())
    }

    fn devices(&self, profile_id: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError> {
        let devices = format!("{}/devices", self.profile(profile_id)?);
        Ok(self
            .list(&devices, cancel)?
            .into_iter()
            .map(|d| d.id().to_owned())
            .filter(|d| is_id(d))
            .collect())
    }

    fn forget_device(
        &self,
        profile_id: &str,
        device_id: &str,
        cancel: &Cancel,
    ) -> Result<(), CloudError> {
        self.marked
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&(profile_id.to_owned(), device_id.to_owned()));
        self.remove(&self.device(profile_id, device_id)?, cancel)
    }

    fn delete_upto(&self, id: &BlobId, cancel: &Cancel) -> Result<(), CloudError> {
        let device = self.device(&id.profile_id, &id.device_id)?;
        for _ in 0..MAX_PAGES * 20 {
            let found = self.query(&device, id.kind, (None, Some(id.seq)), PAGE, cancel)?;
            if found.is_empty() {
                return Ok(());
            }
            for (seq, doc) in found {
                let path = format!("{device}/{}/{seq:020}", id.kind.as_str());
                for part in doc.more()? {
                    self.remove(&format!("{path}/more/{part}"), cancel)?;
                }
                self.remove(&path, cancel)?;
            }
        }
        Err(CloudError::Protocol("too many documents".into()))
    }
}

impl<T: TokenSource> ProjectStore for FirestoreStore<T> {
    fn exposed(&self, id: &BlobId, cancel: &Cancel) -> Result<Option<Exposure>, CloudError> {
        cancel.check()?;
        let profile = self.profile(&id.profile_id)?;
        let kind = format!(
            "{}/{}",
            self.device(&id.profile_id, &id.device_id)?,
            id.kind.as_str()
        );
        let blob = format!("{kind}/{:020}", id.seq);
        let body = json!({ "fields": { "body": bytes_field(b"probe") } }).to_string();
        // Refused is what published rules answer; anything else means they let it through.
        let open = |a: Answer| match a.status {
            401 | 403 => Ok(false),
            200..=299 | 404 | 409 => Ok(true),
            _ => Err(store_error(&a)),
        };
        let read = |path: &str| {
            Answer::read(
                self.agent
                    .get(self.url(path))
                    .query("key", &self.api_key)
                    .call(),
                MAX_JSON,
            )
        };

        // Without a sign-in: read, add, delete.
        if open(read(&blob)?)? || open(read(&profile)?)? {
            return Ok(Some(Exposure::Strangers));
        }
        let probe = format!("{:020}", 1);
        let added = Answer::read(
            self.agent
                .post(self.url(&kind))
                .header("Content-Type", "application/json")
                .query("key", &self.api_key)
                .query("documentId", &probe)
                .send(body.as_str()),
            MAX_JSON,
        )?;
        if open(added)? {
            self.remove(&format!("{kind}/{probe}"), cancel)?;
            return Ok(Some(Exposure::Strangers));
        }
        let deleted = Answer::read(
            self.agent
                .delete(self.url(&blob))
                .query("key", &self.api_key)
                .call(),
            MAX_JSON,
        )?;
        if open(deleted)? {
            return Ok(Some(Exposure::Strangers));
        }

        // Signed in: nothing of another account's, neither seen nor added.
        let others = format!("users/{}/profiles", crypto::new_id()?);
        let theirs = format!("{others}/{}", id.profile_id);
        let url = self.url(&theirs);
        let seen = self.send(cancel, |agent, auth| {
            agent
                .get(&url)
                .header("Authorization", auth)
                .query("key", &self.api_key)
                .call()
        })?;
        if open(seen)? {
            return Ok(Some(Exposure::OtherAccounts));
        }
        let url = self.url(&others);
        let fields = json!({ "fields": { "username": { "stringValue": "questline.selftest" } } })
            .to_string();
        let added = self.send(cancel, |agent, auth| {
            agent
                .post(&url)
                .header("Authorization", auth)
                .header("Content-Type", "application/json")
                .query("key", &self.api_key)
                .query("documentId", &id.profile_id)
                .send(fields.as_str())
        })?;
        if open(added)? {
            self.remove(&theirs, cancel)?;
            return Ok(Some(Exposure::OtherAccounts));
        }
        Ok(None)
    }

    fn forget_test(&self, id: &BlobId, cancel: &Cancel) -> Result<(), CloudError> {
        self.delete_upto(id, cancel)?;
        self.remove(&self.device(&id.profile_id, &id.device_id)?, cancel)?;
        self.remove(&self.profile(&id.profile_id)?, cancel)
    }
}

#[cfg(test)]
#[path = "firebase_tests.rs"]
mod tests;
