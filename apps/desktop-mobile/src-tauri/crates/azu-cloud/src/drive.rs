//! Google Drive as a [`CloudStore`] (DESIGN.md §9.3): one file per blob in the hidden
//! `appDataFolder`, scope `drive.appdata` only. A file is named after its blob id and tagged
//! with the same id in `appProperties`, which is what listings filter on.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::Deserialize;
use ureq::http::{Response, StatusCode};
use ureq::{Agent, Body};

use crate::{BlobId, Cancel, CloudError, CloudStore, Kind, is_id};

pub const SCOPE: &str = "https://www.googleapis.com/auth/drive.appdata";

/// Largest file read back. Our own uploads stay under `cloud_sync::MAX_PLAIN` plus overhead.
const MAX_BLOB: u64 = 5 << 20;
const MAX_JSON: u64 = 2 << 20;
const MAX_PAGES: usize = 200;

/// Where the access token comes from: a refresh token on Windows, Play services on Android.
pub trait TokenSource: Send + Sync {
    fn token(&self, cancel: &Cancel) -> Result<String, CloudError>;
    /// The service refused this token; the next `token` call must not return it again.
    fn rejected(&self, token: &str);
}

#[allow(deprecated)]
pub(crate) fn agent() -> Agent {
    Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(5)))
        .timeout_global(Some(Duration::from_secs(15)))
        .http_status_as_error(false)
        .max_redirects(0)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                // rustls marks ring deprecated for lacking post-quantum key exchange; the
                // alternative does not cross-compile for Android as easily.
                .unversioned_rustls_crypto_provider(std::sync::Arc::new(
                    rustls::crypto::ring::default_provider(),
                ))
                .build(),
        )
        .build()
        .into()
}

pub(crate) fn transport_error(e: ureq::Error) -> CloudError {
    match e {
        ureq::Error::Timeout(_) => CloudError::Timeout,
        ureq::Error::Io(e) if e.kind() == std::io::ErrorKind::TimedOut => CloudError::Timeout,
        ureq::Error::Io(_) | ureq::Error::HostNotFound | ureq::Error::ConnectionFailed => {
            CloudError::Offline
        }
        // The message can contain the request URL; keep only the kind of failure.
        ureq::Error::BodyExceedsLimit(_) => CloudError::Protocol("answer too large".into()),
        _ => CloudError::Protocol("request failed".into()),
    }
}

pub struct DriveStore<T> {
    tokens: T,
    agent: Agent,
    api: String,
    upload: String,
}

#[derive(Deserialize)]
struct FileList {
    #[serde(default)]
    files: Vec<FileEntry>,
    #[serde(rename = "nextPageToken")]
    next: Option<String>,
}

#[derive(Deserialize)]
struct FileEntry {
    id: String,
    name: String,
}

fn file_name(id: &BlobId) -> String {
    format!(
        "azu1.{}.{}.{}.{:020}",
        id.profile_id,
        id.device_id,
        id.kind.as_str(),
        id.seq
    )
}

fn parse_name(name: &str) -> Option<BlobId> {
    let mut parts = name.split('.');
    let (Some("azu1"), Some(p), Some(d), Some(k), Some(s), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return None;
    };
    if !is_id(p) || !is_id(d) || s.len() != 20 {
        return None;
    }
    Some(BlobId {
        profile_id: p.into(),
        device_id: d.into(),
        kind: Kind::parse(k)?,
        seq: s.parse().ok()?,
    })
}

fn has(key: &str, value: &str) -> String {
    format!("appProperties has {{ key='{key}' and value='{value}' }}")
}

/// Drive's file ids go into request paths; anything outside their alphabet is refused.
fn checked_file_id(id: &str) -> Result<&str, CloudError> {
    let ok = !id.is_empty()
        && id.len() <= 256
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'));
    ok.then_some(id)
        .ok_or_else(|| CloudError::Protocol("bad file id".into()))
}

impl<T: TokenSource> DriveStore<T> {
    pub fn new(tokens: T) -> Self {
        Self::at(tokens, "https://www.googleapis.com")
    }

    /// `origin` is Google's, or a mock server's in tests.
    pub fn at(tokens: T, origin: &str) -> Self {
        DriveStore {
            tokens,
            agent: agent(),
            api: format!("{origin}/drive/v3"),
            upload: format!("{origin}/upload/drive/v3"),
        }
    }

    /// Runs one request with a token; a refused token is replaced once.
    fn send(
        &self,
        cancel: &Cancel,
        request: impl Fn(&Agent, &str) -> Result<Response<Body>, ureq::Error>,
    ) -> Result<Response<Body>, CloudError> {
        for attempt in 0..2 {
            cancel.check()?;
            let token = self.tokens.token(cancel)?;
            let res = request(&self.agent, &format!("Bearer {token}")).map_err(transport_error)?;
            if res.status() == StatusCode::UNAUTHORIZED {
                self.tokens.rejected(&token);
                if attempt == 0 {
                    continue;
                }
            }
            return checked_status(res);
        }
        Err(CloudError::Unauthorized)
    }

    fn json<D: for<'de> Deserialize<'de>>(mut res: Response<Body>) -> Result<D, CloudError> {
        let bytes = res
            .body_mut()
            .with_config()
            .limit(MAX_JSON)
            .read_to_vec()
            .map_err(transport_error)?;
        serde_json::from_slice(&bytes).map_err(|_| CloudError::Protocol("unreadable JSON".into()))
    }

    fn files(&self, query: &str, cancel: &Cancel) -> Result<Vec<(String, BlobId)>, CloudError> {
        let q = format!("{query} and trashed = false");
        let url = format!("{}/files", self.api);
        let mut out = Vec::new();
        let mut page: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let res = self.send(cancel, |agent, auth| {
                let mut r = agent
                    .get(&url)
                    .header("Authorization", auth)
                    .query("spaces", "appDataFolder")
                    .query("q", &q)
                    // Oldest first: if a name ever exists twice, every device picks the same file.
                    .query("orderBy", "createdTime")
                    .query("pageSize", "1000")
                    .query("fields", "nextPageToken,files(id,name)");
                if let Some(p) = &page {
                    r = r.query("pageToken", p);
                }
                r.call()
            })?;
            let list: FileList = Self::json(res)?;
            out.extend(
                list.files
                    .into_iter()
                    .filter_map(|f| parse_name(&f.name).map(|id| (f.id, id))),
            );
            match list.next {
                Some(n) => page = Some(n),
                None => return Ok(out),
            }
        }
        Err(CloudError::Protocol("too many files".into()))
    }

    fn of(
        &self,
        profile_id: &str,
        device_id: &str,
        kind: Kind,
        cancel: &Cancel,
    ) -> Result<Vec<(String, BlobId)>, CloudError> {
        if !is_id(profile_id) || !is_id(device_id) {
            return Err(CloudError::Protocol("bad profile or device id".into()));
        }
        let q = [
            has("azuP", profile_id),
            has("azuD", device_id),
            has("azuK", kind.as_str()),
        ]
        .join(" and ");
        let mut files = self.files(&q, cancel)?;
        // The name is what counts; a mislabelled file is not part of this listing.
        files.retain(|(_, id)| {
            id.profile_id == profile_id && id.device_id == device_id && id.kind == kind
        });
        Ok(files)
    }

    /// The signed-in account's address, to show in Settings.
    pub fn account_label(&self, cancel: &Cancel) -> Result<String, CloudError> {
        #[derive(Deserialize)]
        struct About {
            user: User,
        }
        #[derive(Deserialize)]
        struct User {
            #[serde(rename = "emailAddress")]
            email: String,
        }
        let url = format!("{}/about", self.api);
        let res = self.send(cancel, |agent, auth| {
            agent
                .get(&url)
                .header("Authorization", auth)
                .query("fields", "user(emailAddress)")
                .call()
        })?;
        let about: About = Self::json(res)?;
        Ok(about.user.email.chars().take(254).collect())
    }
}

fn checked_status(mut res: Response<Body>) -> Result<Response<Body>, CloudError> {
    let status = res.status();
    if status.is_success() {
        return Ok(res);
    }
    let retry_after = res
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(Duration::from_secs);
    Err(match status.as_u16() {
        401 => CloudError::Unauthorized,
        403 => {
            let body = res
                .body_mut()
                .with_config()
                .limit(MAX_JSON)
                .read_to_vec()
                .unwrap_or_default();
            match reason(&body).as_deref() {
                Some("storageQuotaExceeded") => CloudError::Quota,
                Some("rateLimitExceeded" | "userRateLimitExceeded") => {
                    CloudError::RateLimited { retry_after }
                }
                Some("authError" | "insufficientPermissions" | "insufficientFilePermissions") => {
                    CloudError::Unauthorized
                }
                _ => CloudError::Protocol("Google Drive refused the request".into()),
            }
        }
        408 => CloudError::Timeout,
        429 => CloudError::RateLimited { retry_after },
        500..=599 => CloudError::Server(status.as_u16().to_string()),
        code => CloudError::Protocol(format!("status {code}")),
    })
}

fn reason(body: &[u8]) -> Option<String> {
    let v: serde_json::Value = serde_json::from_slice(body).ok()?;
    Some(
        v.get("error")?
            .get("errors")?
            .get(0)?
            .get("reason")?
            .as_str()?
            .to_owned(),
    )
}

impl<T: TokenSource> CloudStore for DriveStore<T> {
    fn put(&self, id: &BlobId, body: &[u8], cancel: &Cancel) -> Result<(), CloudError> {
        // Drive allows two files with one name, so "already there" is checked first. Only
        // this device writes this id, so nothing else can create it in between.
        let existing = self.of(&id.profile_id, &id.device_id, id.kind, cancel)?;
        if existing.iter().any(|(_, have)| have == id) {
            return Ok(());
        }
        let metadata = serde_json::json!({
            "name": file_name(id),
            "parents": ["appDataFolder"],
            "appProperties": {
                "azuP": id.profile_id,
                "azuD": id.device_id,
                "azuK": id.kind.as_str(),
            },
        });
        let boundary: String = crate::crypto::new_id()?;
        let mut multipart = format!(
            "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n\
             --{boundary}\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .into_bytes();
        multipart.extend_from_slice(body);
        multipart.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let url = format!("{}/files", self.upload);
        let content_type = format!("multipart/related; boundary={boundary}");
        self.send(cancel, |agent, auth| {
            agent
                .post(&url)
                .header("Authorization", auth)
                .header("Content-Type", &content_type)
                .query("uploadType", "multipart")
                .query("fields", "id")
                .send(&multipart[..])
        })?;
        Ok(())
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
        let mut by_seq: BTreeMap<u64, (String, BlobId)> = BTreeMap::new();
        for (file, id) in self.of(profile_id, device_id, kind, cancel)? {
            if after.is_none_or(|a| id.seq > a) {
                by_seq.entry(id.seq).or_insert((file, id));
            }
        }
        let mut out = Vec::new();
        for (file, id) in by_seq.into_values().take(limit) {
            let url = format!("{}/files/{}", self.api, checked_file_id(&file)?);
            let mut res = self.send(cancel, |agent, auth| {
                agent
                    .get(&url)
                    .header("Authorization", auth)
                    .query("alt", "media")
                    .call()
            })?;
            let bytes = res
                .body_mut()
                .with_config()
                .limit(MAX_BLOB)
                .read_to_vec()
                .map_err(transport_error)?;
            out.push((id, bytes));
        }
        Ok(out)
    }

    fn devices(&self, profile_id: &str, cancel: &Cancel) -> Result<Vec<String>, CloudError> {
        if !is_id(profile_id) {
            return Err(CloudError::Protocol("bad profile id".into()));
        }
        let mut out: Vec<String> = self
            .files(&has("azuP", profile_id), cancel)?
            .into_iter()
            .filter(|(_, id)| id.profile_id == profile_id)
            .map(|(_, id)| id.device_id)
            .collect();
        out.sort();
        out.dedup();
        Ok(out)
    }

    fn delete_upto(&self, upto: &BlobId, cancel: &Cancel) -> Result<(), CloudError> {
        for (file, id) in self.of(&upto.profile_id, &upto.device_id, upto.kind, cancel)? {
            if id.seq > upto.seq {
                continue;
            }
            let url = format!("{}/files/{}", self.api, checked_file_id(&file)?);
            let r = self.send(cancel, |agent, auth| {
                agent.delete(&url).header("Authorization", auth).call()
            });
            match r {
                Ok(_) => {}
                // Already gone, e.g. an earlier attempt whose answer was lost.
                Err(CloudError::Protocol(m)) if m == "status 404" => {}
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud_sync::{Retry, Session};
    use crate::crypto;
    use crate::test_http::{Reply, Request, serve};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    const P: &str = "0123456789abcdef0123456789abcdef";
    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[derive(Clone, Default)]
    struct Tokens(Arc<Mutex<Vec<String>>>);

    impl Tokens {
        fn new(tokens: &[&str]) -> Self {
            Tokens(Arc::new(Mutex::new(
                tokens.iter().map(|t| t.to_string()).collect(),
            )))
        }
    }

    impl TokenSource for Tokens {
        fn token(&self, _: &Cancel) -> Result<String, CloudError> {
            self.0
                .lock()
                .unwrap()
                .first()
                .cloned()
                .ok_or(CloudError::Unauthorized)
        }
        fn rejected(&self, token: &str) {
            self.0.lock().unwrap().retain(|t| t != token);
        }
    }

    #[derive(Default)]
    struct FakeDrive {
        files: Vec<(String, serde_json::Value, Vec<u8>)>,
        uploads: usize,
    }

    /// Enough of Drive v3 for the adapter: list by appProperties, multipart create, media
    /// download, delete.
    fn fake_drive() -> (String, Arc<Mutex<FakeDrive>>) {
        let state = Arc::new(Mutex::new(FakeDrive::default()));
        let shared = state.clone();
        let origin = serve(move |req: &Request| {
            let mut d = shared.lock().unwrap();
            let (path, query) = req.split_query();
            match (req.method.as_str(), path.as_str()) {
                ("GET", "/drive/v3/files") => {
                    assert_eq!(query["spaces"], "appDataFolder");
                    let q = &query["q"];
                    let files: Vec<_> = d
                        .files
                        .iter()
                        .filter(|(_, meta, _)| {
                            ["azuP", "azuD", "azuK"].iter().all(|k| {
                                let v = meta["appProperties"][k].as_str().unwrap();
                                !q.contains(&format!("key='{k}'")) || q.contains(&has(k, v))
                            })
                        })
                        .map(|(id, meta, _)| serde_json::json!({ "id": id, "name": meta["name"] }))
                        .collect();
                    Reply::json(200, serde_json::json!({ "files": files }))
                }
                ("POST", "/upload/drive/v3/files") => {
                    let ct = &req.headers["content-type"];
                    let boundary = ct.split("boundary=").nth(1).unwrap();
                    let sep = format!("--{boundary}");
                    let text = req.body.clone();
                    let find = |from: usize, needle: &[u8]| {
                        from + text[from..]
                            .windows(needle.len())
                            .position(|w| w == needle)
                            .unwrap()
                    };
                    let meta_start = find(0, b"\r\n\r\n") + 4;
                    let meta_end = find(meta_start, format!("\r\n{sep}").as_bytes());
                    let data_start = find(meta_end, b"\r\n\r\n") + 4;
                    let data_end = find(data_start, format!("\r\n{sep}--").as_bytes());
                    let meta: serde_json::Value =
                        serde_json::from_slice(&text[meta_start..meta_end]).unwrap();
                    assert_eq!(meta["parents"][0], "appDataFolder");
                    d.uploads += 1;
                    let id = format!("f{}", d.uploads);
                    d.files
                        .push((id.clone(), meta, text[data_start..data_end].to_vec()));
                    Reply::json(200, serde_json::json!({ "id": id }))
                }
                ("GET", p) if p.starts_with("/drive/v3/files/") => {
                    let id = p.trim_start_matches("/drive/v3/files/");
                    match d.files.iter().find(|f| f.0 == id) {
                        Some(f) => Reply::bytes(200, f.2.clone()),
                        None => Reply::json(404, serde_json::json!({})),
                    }
                }
                ("DELETE", p) if p.starts_with("/drive/v3/files/") => {
                    let id = p.trim_start_matches("/drive/v3/files/").to_owned();
                    d.files.retain(|f| f.0 != id);
                    Reply::bytes(204, Vec::new())
                }
                other => panic!("unexpected request {other:?}"),
            }
        });
        (origin, state)
    }

    fn id(seq: u64) -> BlobId {
        BlobId {
            profile_id: P.into(),
            device_id: A.into(),
            kind: Kind::Ops,
            seq,
        }
    }

    #[test]
    fn names_round_trip_and_foreign_names_are_ignored() {
        assert_eq!(parse_name(&file_name(&id(42))), Some(id(42)));
        for bad in ["notes.txt", "azu1.x.y.ops.1", "azu2.a.b.ops.1", ""] {
            assert_eq!(parse_name(bad), None);
        }
    }

    #[test]
    fn put_is_idempotent_and_never_overwrites() {
        let (origin, state) = fake_drive();
        let store = DriveStore::at(Tokens::new(&["t"]), &origin);
        let cancel = Cancel::default();
        store.put(&id(1), b"first", &cancel).unwrap();
        store.put(&id(1), b"second", &cancel).unwrap();
        assert_eq!(state.lock().unwrap().uploads, 1);
        let got = store
            .list_after(P, A, Kind::Ops, None, 10, &cancel)
            .unwrap();
        assert_eq!(got, [(id(1), b"first".to_vec())]);
    }

    #[test]
    fn push_pull_and_wipe_work_end_to_end() {
        let (origin, state) = fake_drive();
        let store = DriveStore::at(Tokens::new(&["t"]), &origin);
        let (cancel, retry, key) = (
            Cancel::default(),
            Retry::default(),
            crypto::new_key().unwrap(),
        );
        let s = Session {
            store: &store,
            profile_id: P,
            cancel: &cancel,
            retry: &retry,
        };
        s.push(&key, A, 1, b"one").unwrap();
        s.push(&key, A, 2, b"two").unwrap();
        s.put_key_slot(A, b"slot").unwrap();
        let pulled = s.pull(&key, None, &HashMap::from([(A.into(), 1)])).unwrap();
        assert_eq!(pulled.batches.len(), 1);
        assert_eq!(pulled.batches[0].plain, b"two");
        assert!(pulled.problems.is_empty());
        s.wipe().unwrap();
        assert!(state.lock().unwrap().files.is_empty());
    }

    #[test]
    fn a_refused_token_is_replaced_once() {
        let origin = serve(|req: &Request| {
            if req.headers["authorization"] == "Bearer fresh" {
                Reply::json(
                    200,
                    serde_json::json!({ "user": { "emailAddress": "me@example.test" } }),
                )
            } else {
                Reply::json(401, serde_json::json!({}))
            }
        });
        let store = DriveStore::at(Tokens::new(&["stale", "fresh"]), &origin);
        assert_eq!(
            store.account_label(&Cancel::default()).unwrap(),
            "me@example.test"
        );
        let store = DriveStore::at(Tokens::new(&["a", "b", "c"]), &origin);
        assert_eq!(
            store.account_label(&Cancel::default()),
            Err(CloudError::Unauthorized)
        );
    }

    #[test]
    fn statuses_map_to_the_errors_the_ui_shows() {
        let reason = |r: &str| serde_json::json!({ "error": { "errors": [{ "reason": r }] } });
        let cases = [
            (Reply::json(403, reason("storageQuotaExceeded")), "quota"),
            (
                Reply::json(403, reason("userRateLimitExceeded")),
                "rate_limited",
            ),
            (
                Reply::json(403, reason("insufficientPermissions")),
                "unauthorized",
            ),
            (Reply::json(403, reason("somethingElse")), "protocol"),
            (Reply::json(500, serde_json::json!({})), "server"),
            (Reply::json(503, serde_json::json!({})), "server"),
            (Reply::json(400, serde_json::json!({})), "protocol"),
            (
                Reply::bytes(200, b"<html>portal</html>".to_vec()),
                "protocol",
            ),
        ];
        for (reply, code) in cases {
            let origin = serve(move |_: &Request| reply.clone());
            let store = DriveStore::at(Tokens::new(&["t"]), &origin);
            let e = store.devices(P, &Cancel::default()).unwrap_err();
            assert_eq!(e.code(), code);
        }
    }

    #[test]
    fn retry_after_is_read_from_a_429() {
        let origin = serve(|_: &Request| {
            Reply::json(429, serde_json::json!({})).with_header("Retry-After", "17")
        });
        let store = DriveStore::at(Tokens::new(&["t"]), &origin);
        assert_eq!(
            store.devices(P, &Cancel::default()),
            Err(CloudError::RateLimited {
                retry_after: Some(Duration::from_secs(17))
            })
        );
    }

    #[test]
    fn no_server_means_offline() {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let store = DriveStore::at(Tokens::new(&["t"]), &format!("http://127.0.0.1:{port}"));
        let e = store.devices(P, &Cancel::default()).unwrap_err();
        assert!(
            matches!(e, CloudError::Offline | CloudError::Timeout),
            "{e:?}"
        );
    }

    #[test]
    fn listings_follow_pages() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let seen = calls.clone();
        let origin = serve(move |req: &Request| {
            let (_, query) = req.split_query();
            let token = query.get("pageToken").cloned();
            seen.lock().unwrap().push(token.clone());
            match token {
                None => Reply::json(
                    200,
                    serde_json::json!({
                        "nextPageToken": "p2",
                        "files": [{ "id": "1", "name": file_name(&id(1)) }],
                    }),
                ),
                Some(_) => Reply::json(
                    200,
                    serde_json::json!({ "files": [{ "id": "x", "name": "unrelated" }] }),
                ),
            }
        });
        let store = DriveStore::at(Tokens::new(&["t"]), &origin);
        assert_eq!(store.devices(P, &Cancel::default()).unwrap(), [A]);
        assert_eq!(*calls.lock().unwrap(), [None, Some("p2".to_owned())]);
    }
}
