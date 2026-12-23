use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};

use super::*;
use crate::cloud_sync::{Retry, Session};
use crate::crypto;
use crate::project::self_test;
use crate::test_http::{Reply, Request, serve};

const P: &str = "0123456789abcdef0123456789abcdef";
const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ROOT: &str = "projects/my-project/databases/(default)/documents";
const KEY: &str = "AIzaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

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
        let all = self.0.lock().unwrap();
        all.first().cloned().ok_or(CloudError::Unauthorized)
    }
    fn rejected(&self, token: &str) {
        self.0.lock().unwrap().retain(|t| t != token);
    }
}

#[derive(Default)]
struct Fake {
    docs: BTreeMap<String, Value>,
    open_to_anyone: bool,
    page_size: usize,
    /// One rule left too wide: "anon_add", "anon_profiles", "other_read", "other_add".
    hole: &'static str,
}

fn fail(status: u16, message: &str) -> Reply {
    Reply::json(
        status,
        json!({ "error": { "code": status, "message": message } }),
    )
}

/// Enough of Firestore REST: create, get, list with pages, delete and the one query shape.
fn fake(state: Fake) -> (String, Arc<Mutex<Fake>>) {
    let state = Arc::new(Mutex::new(state));
    let shared = state.clone();
    let origin = serve(move |req: &Request| {
        let mut db = shared.lock().unwrap();
        let (path, q) = req.split_query();
        assert_eq!(q["key"], KEY);
        let path = path
            .strip_prefix(&format!("/v1/{ROOT}/"))
            .unwrap()
            .to_owned();
        let signed_in = req.headers.contains_key("authorization");
        let anon_allowed = db.open_to_anyone
            || (db.hole == "anon_add" && req.method == "POST")
            || (db.hole == "anon_profiles" && req.method == "GET" && path.split('/').count() == 4);
        let others = !path.starts_with("users/user1/");
        let other_allowed = db.open_to_anyone
            || (db.hole == "other_read" && req.method == "GET")
            || (db.hole == "other_add" && req.method != "GET");
        if (!signed_in && !anon_allowed) || (signed_in && others && !other_allowed) {
            return fail(403, "Missing or insufficient permissions.");
        }
        let doc = |name: &str, fields: &Value| json!({ "name": format!("{ROOT}/{name}"), "fields": fields });
        let children = |db: &Fake, collection: &str| -> Vec<(String, Value)> {
            let prefix = format!("{collection}/");
            db.docs
                .iter()
                .filter(|(n, _)| n.strip_prefix(&prefix).is_some_and(|r| !r.contains('/')))
                .map(|(n, f)| (n.clone(), f.clone()))
                .collect()
        };
        if let Some(parent) = path.strip_suffix(":runQuery") {
            let body: Value = serde_json::from_slice(&req.body).unwrap();
            let query = &body["structuredQuery"];
            let collection = format!(
                "{parent}/{}",
                query["from"][0]["collectionId"].as_str().unwrap()
            );
            let cursor = |v: &Value| {
                v["values"][0]["referenceValue"]
                    .as_str()
                    .map(|r| r.strip_prefix(&format!("{ROOT}/")).unwrap().to_owned())
            };
            let after = cursor(&query["startAt"]);
            let upto = cursor(&query["endAt"]);
            let limit = query["limit"].as_u64().unwrap() as usize;
            let found: Vec<Value> = children(&db, &collection)
                .iter()
                .filter(|(n, _)| after.as_ref().is_none_or(|a| n > a))
                .filter(|(n, _)| upto.as_ref().is_none_or(|u| n <= u))
                .take(limit)
                .map(|(n, f)| json!({ "document": doc(n, f) }))
                .collect();
            return Reply::json(200, Value::Array(found));
        }
        match req.method.as_str() {
            "POST" => {
                let name = format!("{path}/{}", q["documentId"]);
                if db.docs.contains_key(&name) {
                    return fail(409, "Document already exists");
                }
                let body: Value = serde_json::from_slice(&req.body).unwrap();
                db.docs.insert(name, body["fields"].clone());
                Reply::json(200, json!({}))
            }
            "DELETE" => {
                db.docs.remove(&path);
                Reply::json(200, json!({}))
            }
            _ if path.split('/').count() % 2 == 0 => match db.docs.get(&path) {
                Some(f) => Reply::json(200, doc(&path, f)),
                None => fail(404, "not found"),
            },
            _ => {
                let all = children(&db, &path);
                let from: usize = q.get("pageToken").map_or(0, |t| t.parse().unwrap());
                let size = if db.page_size == 0 { 100 } else { db.page_size };
                let page: Vec<Value> = all
                    .iter()
                    .skip(from)
                    .take(size)
                    .map(|(n, f)| doc(n, f))
                    .collect();
                let mut body = json!({ "documents": page });
                if from + size < all.len() {
                    body["nextPageToken"] = json!((from + size).to_string());
                }
                Reply::json(200, body)
            }
        }
    });
    (origin, state)
}

fn hosts(origin: &str) -> Hosts {
    Hosts {
        auth: origin.into(),
        token: origin.into(),
        store: origin.into(),
    }
}

fn store(origin: &str) -> FirestoreStore<Tokens> {
    FirestoreStore::new(
        "my-project",
        KEY,
        "user1",
        &hosts(origin),
        Tokens::new(&["t"]),
    )
}

fn retry() -> Retry {
    Retry {
        sleep: |_| {},
        ..Retry::default()
    }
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
fn put_is_idempotent_and_never_overwrites() {
    let (origin, state) = fake(Fake::default());
    let s = store(&origin);
    let cancel = Cancel::default();
    s.put(&id(1), b"first", &cancel).unwrap();
    store(&origin).put(&id(1), b"second", &cancel).unwrap();
    // The blob and its device marker.
    assert_eq!(state.lock().unwrap().docs.len(), 2);
    let got = s.list_after(P, A, Kind::Ops, None, 10, &cancel).unwrap();
    assert_eq!(got, [(id(1), b"first".to_vec())]);
}

#[test]
fn a_wipe_leaves_no_device_markers() {
    let (origin, state) = fake(Fake::default());
    let s = store(&origin);
    let (cancel, retry, key) = (Cancel::default(), retry(), crypto::new_key().unwrap());
    let session = Session {
        store: &s,
        profile_id: P,
        cancel: &cancel,
        retry: &retry,
    };
    session.push(&key, A, 1, b"x").unwrap();
    session.wipe_data().unwrap();
    assert!(state.lock().unwrap().docs.is_empty());
    // Written again by the same store, the device is listed again.
    session.push(&key, A, 1, b"x").unwrap();
    assert_eq!(s.devices(P, &cancel).unwrap(), [A]);
    session.wipe().unwrap();
    assert!(state.lock().unwrap().docs.is_empty());
}

#[test]
fn a_blob_over_the_document_limit_is_split_and_joined() {
    let (origin, state) = fake(Fake::default());
    let s = store(&origin);
    let cancel = Cancel::default();
    let big: Vec<u8> = (0..CHUNK * 2 + 5).map(|i| (i % 251) as u8).collect();
    s.put(&id(1), &big, &cancel).unwrap();
    assert_eq!(state.lock().unwrap().docs.len(), 4);
    let got = s.list_after(P, A, Kind::Ops, None, 10, &cancel).unwrap();
    assert!(got[0].1 == big);
    s.delete_upto(&id(1), &cancel).unwrap();
    assert_eq!(state.lock().unwrap().docs.len(), 1);
}

#[test]
fn pulls_follow_pages_and_devices_and_profiles_too() {
    let (origin, _state) = fake(Fake {
        page_size: 1,
        ..Fake::default()
    });
    let s = store(&origin);
    let (cancel, retry, key) = (Cancel::default(), retry(), crypto::new_key().unwrap());
    let session = Session {
        store: &s,
        profile_id: P,
        cancel: &cancel,
        retry: &retry,
    };
    for seq in 1..=(PAGE as u64 * 2 + 1) {
        session.push(&key, A, seq, b"x").unwrap();
    }
    let b = "b".repeat(32);
    session.push(&key, &b, 1, b"y").unwrap();
    let pulled = session
        .pull(&key, None, &HashMap::from([(A.into(), 2)]))
        .unwrap();
    assert_eq!(pulled.batches.len(), PAGE * 2);
    assert_eq!(s.devices(P, &cancel).unwrap(), [A.to_owned(), b]);
    let other = "f".repeat(32);
    s.register_profile(P, "alex", &cancel).unwrap();
    s.register_profile(&other, "alex", &cancel).unwrap();
    assert_eq!(
        s.find_profiles("alex", &cancel).unwrap(),
        [P.to_owned(), other]
    );
    session.wipe().unwrap();
    assert!(
        session
            .pull(&key, None, &HashMap::new())
            .unwrap()
            .batches
            .is_empty()
    );
}

#[test]
fn the_self_test_passes_under_rules_and_leaves_nothing() {
    let (origin, state) = fake(Fake::default());
    self_test(&store(&origin), &Cancel::default(), &retry()).unwrap();
    assert!(state.lock().unwrap().docs.is_empty());
}

#[test]
fn the_self_test_refuses_open_rules() {
    let (origin, state) = fake(Fake {
        open_to_anyone: true,
        ..Fake::default()
    });
    let e = self_test(&store(&origin), &Cancel::default(), &retry()).unwrap_err();
    assert!(e.to_string().contains("Anyone with the project key"), "{e}");
    assert!(state.lock().unwrap().docs.is_empty());
}

#[test]
fn the_self_test_refuses_each_rule_left_too_wide() {
    for (hole, says) in [
        ("anon_add", "Anyone with the project key"),
        ("anon_profiles", "Anyone with the project key"),
        ("other_read", "Anyone who signs up"),
        ("other_add", "Anyone who signs up"),
    ] {
        let (origin, state) = fake(Fake {
            hole,
            ..Fake::default()
        });
        let e = self_test(&store(&origin), &Cancel::default(), &retry()).unwrap_err();
        assert!(e.to_string().contains(says), "{hole}: {e}");
        assert!(state.lock().unwrap().docs.is_empty(), "{hole}");
    }
}

#[test]
fn a_refused_token_is_replaced_once() {
    let origin = serve(|req: &Request| {
        if req.headers["authorization"] == "Bearer fresh" {
            Reply::json(200, json!({}))
        } else {
            fail(401, "expired")
        }
    });
    let store = |t: &[&str]| {
        FirestoreStore::new("my-project", KEY, "user1", &hosts(&origin), Tokens::new(t))
    };
    let cancel = Cancel::default();
    assert!(
        store(&["stale", "fresh"])
            .devices(P, &cancel)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        store(&["a", "b", "c"]).devices(P, &cancel),
        Err(CloudError::Unauthorized)
    );
}

#[test]
fn errors_say_what_to_do() {
    let cases = [
        (
            fail(403, "Missing or insufficient permissions."),
            "setup",
            "rules",
        ),
        (
            fail(403, "Cloud Firestore API has not been used in project x"),
            "setup",
            "create a Firestore database",
        ),
        (
            fail(404, "The database (default) does not exist"),
            "setup",
            "(default)",
        ),
        (
            fail(400, "API key not valid. Please pass a valid API key."),
            "setup",
            "API key",
        ),
        (fail(429, "quota"), "rate_limited", ""),
        (fail(503, "x"), "server", ""),
        (Reply::bytes(200, b"<html>".to_vec()), "protocol", ""),
        (
            Reply::bytes(200, vec![b' '; (10 << 20) + 1]),
            "protocol",
            "",
        ),
    ];
    for (reply, code, text) in cases {
        let origin = serve(move |_: &Request| reply.clone());
        let e = store(&origin).devices(P, &Cancel::default()).unwrap_err();
        assert_eq!(e.code(), code, "{e}");
        assert!(e.to_string().contains(text), "{e}");
    }
    let origin = serve(|_: &Request| fail(429, "x").with_header("Retry-After", "9"));
    assert_eq!(
        store(&origin).devices(P, &Cancel::default()),
        Err(CloudError::RateLimited {
            retry_after: Some(Duration::from_secs(9))
        })
    );
}

#[test]
fn a_document_claiming_too_many_parts_is_refused() {
    let origin = serve(|_: &Request| {
        Reply::json(
            200,
            json!([{ "document": {
                "name": format!("{ROOT}/x/00000000000000000001"),
                "fields": {
                    "body": { "bytesValue": "eA==" },
                    "parts": { "integerValue": "900" },
                    "hash": { "stringValue": A },
                },
            }}]),
        )
    });
    let e = store(&origin)
        .list_after(P, A, Kind::Ops, None, 5, &Cancel::default())
        .unwrap_err();
    assert_eq!(e.code(), "protocol");
}

#[test]
fn password_sign_in_sign_up_and_refresh() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let origin = serve(move |req: &Request| {
        let (path, _) = req.split_query();
        log.lock()
            .unwrap()
            .push((path.clone(), String::from_utf8(req.body.clone()).unwrap()));
        if path == "/v1/token" {
            Reply::json(
                200,
                json!({ "id_token": "i", "refresh_token": "r2", "expires_in": "3600", "user_id": "u1" }),
            )
        } else {
            Reply::json(
                200,
                json!({ "idToken": "i", "refreshToken": "r", "expiresIn": "3600", "localId": "u1", "email": "me@example.test" }),
            )
        }
    });
    let auth = Auth::new(KEY, hosts(&origin));
    let cancel = Cancel::default();
    auth.password("me@example.test", "secret1", true, &cancel)
        .unwrap();
    auth.password("me@example.test", "secret1", false, &cancel)
        .unwrap();
    let g = auth.refresh("a+b", &cancel).unwrap();
    assert_eq!(g.refresh.as_str(), "r2");
    let seen = seen.lock().unwrap();
    assert_eq!(seen[0].0, "/v1/accounts:signUp");
    assert_eq!(seen[1].0, "/v1/accounts:signInWithPassword");
    assert!(seen[2].1.contains("refresh_token=a%2Bb"), "{}", seen[2].1);
}

#[test]
fn sign_in_failures_are_explained() {
    for (code, text) in [
        ("INVALID_LOGIN_CREDENTIALS", "Wrong email or password"),
        ("EMAIL_EXISTS", "already has an account"),
        ("OPERATION_NOT_ALLOWED", "enable Email/Password"),
        (
            "WEAK_PASSWORD : Password should be at least 6 characters",
            "6 characters",
        ),
    ] {
        let origin = serve(move |_: &Request| fail(400, code));
        let e = Auth::new(KEY, hosts(&origin))
            .password("me@example.test", "x", false, &Cancel::default())
            .err()
            .unwrap();
        assert!(e.to_string().contains(text), "{e}");
    }
    let origin = serve(|_: &Request| fail(400, "TOKEN_EXPIRED"));
    let e = Auth::new(KEY, hosts(&origin)).refresh("old", &Cancel::default());
    assert_eq!(e.err(), Some(CloudError::Unauthorized));
}
