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
const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const KEY: &str = "sb_publishable_0123456789abcdef";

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
    /// (profile, device, kind, seq) to base64 body.
    blobs: BTreeMap<(String, String, String, u64), String>,
    profiles: BTreeMap<String, String>,
    /// The server's own row cap.
    max_rows: usize,
    open_to_anyone: bool,
    /// One rule left too wide: "anon_add", "anon_profiles", "other_read", "other_add".
    hole: &'static str,
}

/// Enough of PostgREST for the two tables: eq/gt/lte filters, order, limit, ignore-duplicates.
fn fake(state: Fake) -> (String, Arc<Mutex<Fake>>) {
    let state = Arc::new(Mutex::new(state));
    let shared = state.clone();
    let origin = serve(move |req: &Request| {
        let mut db = shared.lock().unwrap();
        let (path, q) = req.split_query();
        assert_eq!(req.headers["apikey"], KEY);
        let signed_in = req.headers.contains_key("authorization");
        let anon_allowed = db.open_to_anyone
            || (db.hole == "anon_add" && req.method == "POST")
            || (db.hole == "anon_profiles" && path == "/rest/v1/azu_profiles");
        if !signed_in && !anon_allowed {
            return Reply::json(
                401,
                json!({ "code": "42501", "message": "permission denied" }),
            );
        }
        let wanted = |k: &str, v: &str| match q.get(k) {
            None => true,
            Some(f) => match f.split_once('.').unwrap() {
                ("eq", x) => v == x,
                ("gt", x) if k == "seq" => v.parse::<u64>().unwrap() > x.parse().unwrap(),
                ("gt", x) => v > x,
                ("lte", x) => v.parse::<u64>().unwrap() <= x.parse().unwrap(),
                other => panic!("filter {other:?}"),
            },
        };
        let matching: Vec<_> = db
            .blobs
            .keys()
            .filter(|(p, d, k, s)| {
                wanted("profile_id", p)
                    && wanted("device_id", d)
                    && wanted("kind", k)
                    && wanted("seq", &s.to_string())
            })
            .cloned()
            .collect();
        let limit = q.get("limit").map_or(usize::MAX, |l| l.parse().unwrap());
        let limit = limit.min(if db.max_rows == 0 { 1000 } else { db.max_rows });
        // The self-test's probes: a row for a user id that is not the caller's.
        if req.method == "POST"
            && serde_json::from_slice::<Value>(&req.body)
                .is_ok_and(|row| row.get("user_id").is_some())
        {
            let through = db.open_to_anyone
                || (signed_in && db.hole == "other_add")
                || (!signed_in && db.hole == "anon_add");
            return if through {
                Reply::json(409, json!({ "code": "23503", "message": "no such user" }))
            } else {
                Reply::json(
                    403,
                    json!({ "code": "42501", "message": "row-level security" }),
                )
            };
        }
        if q.get("user_id").is_some() {
            let rows = if db.hole == "other_read" {
                json!([{ "user_id": "someone" }])
            } else {
                json!([])
            };
            return Reply::json(200, rows);
        }
        if q.get("select").is_some_and(|s| s == "user_id") {
            return Reply::json(200, json!([{ "user_id": "me" }]));
        }
        match (req.method.as_str(), path.as_str()) {
            ("POST", "/rest/v1/azu_blobs") => {
                assert!(req.headers["prefer"].contains("ignore-duplicates"));
                assert_eq!(q["on_conflict"], ON_CONFLICT);
                let row: Value = serde_json::from_slice(&req.body).unwrap();
                let text = |k: &str| row[k].as_str().unwrap().to_owned();
                let id = (
                    text("profile_id"),
                    text("device_id"),
                    text("kind"),
                    row["seq"].as_u64().unwrap(),
                );
                db.blobs.entry(id).or_insert_with(|| text("body"));
                Reply::bytes(201, Vec::new())
            }
            ("GET", "/rest/v1/azu_blobs") => {
                let rows: Vec<Value> = matching
                    .iter()
                    .take(limit)
                    .map(|k| match q["select"].as_str() {
                        "device_id" => json!({ "device_id": k.1 }),
                        _ => json!({ "seq": k.3, "body": db.blobs[k] }),
                    })
                    .collect();
                Reply::json(200, Value::Array(rows))
            }
            ("DELETE", "/rest/v1/azu_blobs") => {
                for k in matching {
                    db.blobs.remove(&k);
                }
                Reply::bytes(204, Vec::new())
            }
            ("POST", "/rest/v1/azu_profiles") => {
                let row: Value = serde_json::from_slice(&req.body).unwrap();
                db.profiles.insert(
                    row["profile_id"].as_str().unwrap().into(),
                    row["username"].as_str().unwrap().into(),
                );
                Reply::bytes(201, Vec::new())
            }
            ("DELETE", "/rest/v1/azu_profiles") => {
                if let Some(id) = q.get("profile_id").and_then(|f| f.strip_prefix("eq.")) {
                    db.profiles.remove(id);
                }
                Reply::json(200, json!([]))
            }
            ("GET", "/rest/v1/azu_profiles") => {
                let rows: Vec<Value> = db
                    .profiles
                    .iter()
                    .filter(|(_, u)| wanted("username", u))
                    .map(|(p, _)| json!({ "profile_id": p }))
                    .collect();
                Reply::json(200, Value::Array(rows))
            }
            other => panic!("unexpected request {other:?}"),
        }
    });
    (origin, state)
}

fn store(origin: &str) -> SupabaseStore<Tokens> {
    SupabaseStore::new(origin, KEY, Tokens::new(&["t"]))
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
    s.put(&id(1), b"second", &cancel).unwrap();
    assert_eq!(state.lock().unwrap().blobs.len(), 1);
    let got = s.list_after(P, A, Kind::Ops, None, 10, &cancel).unwrap();
    assert_eq!(got, [(id(1), b"first".to_vec())]);
}

#[test]
fn pulls_read_past_a_server_that_caps_pages_at_one_row() {
    let (origin, _state) = fake(Fake {
        max_rows: 1,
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
    for seq in 1..=9 {
        session.push(&key, A, seq, b"x").unwrap();
    }
    session.push(&key, B, 1, b"y").unwrap();
    let pulled = session.pull(&key, None, &HashMap::new()).unwrap();
    assert_eq!(pulled.batches.len(), 10);
    assert!(pulled.problems.is_empty());
    assert_eq!(s.devices(P, &cancel).unwrap(), [A, B]);
    session.wipe().unwrap();
    assert!(s.devices(P, &cancel).unwrap().is_empty());
}

#[test]
fn profiles_are_registered_and_found() {
    let (origin, _state) = fake(Fake::default());
    let s = store(&origin);
    let cancel = Cancel::default();
    s.register_profile(P, "alex.b", &cancel).unwrap();
    assert_eq!(s.find_profiles("alex.b", &cancel).unwrap(), [P]);
    assert!(s.find_profiles("sam", &cancel).unwrap().is_empty());
}

#[test]
fn the_self_test_passes_on_a_locked_project_and_leaves_nothing() {
    let (origin, state) = fake(Fake::default());
    self_test(&store(&origin), &Cancel::default(), &retry()).unwrap();
    assert!(state.lock().unwrap().blobs.is_empty());
}

#[test]
fn the_self_test_refuses_a_project_anyone_can_read() {
    let (origin, state) = fake(Fake {
        open_to_anyone: true,
        ..Fake::default()
    });
    let e = self_test(&store(&origin), &Cancel::default(), &retry()).unwrap_err();
    assert!(e.to_string().contains("Anyone with the project key"), "{e}");
    assert!(state.lock().unwrap().blobs.is_empty());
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
        let db = state.lock().unwrap();
        assert!(db.blobs.is_empty() && db.profiles.is_empty(), "{hole}");
    }
}

#[test]
fn a_refused_token_is_replaced_once() {
    let origin = serve(|req: &Request| {
        if req.headers["authorization"] == "Bearer fresh" {
            Reply::json(200, json!([]))
        } else {
            Reply::json(401, json!({ "code": "PGRST303", "message": "JWT expired" }))
        }
    });
    let s = SupabaseStore::new(&origin, KEY, Tokens::new(&["stale", "fresh"]));
    assert!(s.devices(P, &Cancel::default()).unwrap().is_empty());
    let s = SupabaseStore::new(&origin, KEY, Tokens::new(&["a", "b", "c"]));
    assert_eq!(
        s.devices(P, &Cancel::default()),
        Err(CloudError::Unauthorized)
    );
}

fn error_of(reply: Reply) -> CloudError {
    let origin = serve(move |_: &Request| reply.clone());
    store(&origin).devices(P, &Cancel::default()).unwrap_err()
}

#[test]
fn project_problems_say_what_to_do() {
    let cases = [
        (Reply::json(540, json!({})), "paused"),
        (
            Reply::json(401, json!({ "message": "Legacy API keys are disabled" })),
            "project key",
        ),
        (
            Reply::json(401, json!({ "message": "Invalid API key" })),
            "project key",
        ),
        (
            Reply::json(404, json!({ "code": "PGRST205" })),
            "Run the SQL",
        ),
        (Reply::json(403, json!({ "code": "42501" })), "Run the SQL"),
    ];
    for (reply, text) in cases {
        let e = error_of(reply);
        assert_eq!(e.code(), "setup");
        assert!(e.to_string().contains(text), "{e}");
    }
}

#[test]
fn other_statuses_map_to_the_shared_errors() {
    let cases = [
        (Reply::json(500, json!({})), "server"),
        (Reply::json(503, json!({})), "server"),
        (Reply::json(402, json!({})), "quota"),
        (Reply::json(400, json!({})), "protocol"),
        (
            Reply::bytes(200, b"<html>portal</html>".to_vec()),
            "protocol",
        ),
        (Reply::json(200, json!({ "not": "a list" })), "protocol"),
        (Reply::bytes(200, vec![b' '; (1 << 20) + 1]), "protocol"),
    ];
    for (reply, code) in cases {
        assert_eq!(error_of(reply).code(), code);
    }
    assert_eq!(
        error_of(Reply::json(429, json!({})).with_header("Retry-After", "17")),
        CloudError::RateLimited {
            retry_after: Some(Duration::from_secs(17))
        }
    );
}

#[test]
fn an_oversized_or_garbled_row_is_refused() {
    for reply in [
        Reply::bytes(200, vec![b' '; (24 << 20) + 1]),
        Reply::json(200, json!([{ "seq": 1, "body": "not base64!" }])),
    ] {
        let origin = serve(move |_: &Request| reply.clone());
        let e = store(&origin)
            .list_after(P, A, Kind::Ops, None, 4, &Cancel::default())
            .unwrap_err();
        assert_eq!(e.code(), "protocol");
    }
}

#[test]
fn a_busy_server_is_retried() {
    let calls = Arc::new(Mutex::new(0));
    let seen = calls.clone();
    let origin = serve(move |req: &Request| {
        // The read-back after the upload.
        if req.method == "GET" {
            return Reply::json(200, json!([]));
        }
        let mut n = seen.lock().unwrap();
        *n += 1;
        if *n < 3 {
            Reply::json(503, json!({}))
        } else {
            Reply::bytes(201, Vec::new())
        }
    });
    let s = store(&origin);
    let (cancel, retry, key) = (Cancel::default(), retry(), crypto::new_key().unwrap());
    Session {
        store: &s,
        profile_id: P,
        cancel: &cancel,
        retry: &retry,
    }
    .push(&key, A, 1, b"x")
    .unwrap();
    assert_eq!(*calls.lock().unwrap(), 3);
}

fn session_reply() -> Value {
    json!({
        "access_token": "access",
        "refresh_token": "refresh",
        "expires_in": 3600,
        "user": { "id": "11111111-2222-3333-4444-555555555555", "email": "me@example.test" },
    })
}

#[test]
fn a_code_or_the_pasted_link_signs_in() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let origin = serve(move |req: &Request| {
        let body: Value = serde_json::from_slice(&req.body).unwrap();
        log.lock().unwrap().push((req.target.clone(), body));
        Reply::json(200, session_reply())
    });
    let auth = Auth::new(&origin, KEY);
    let cancel = Cancel::default();
    auth.send_code("me@example.test", &cancel).unwrap();
    let g = auth
        .verify("me@example.test", " 123 456 ", &cancel)
        .unwrap();
    assert_eq!(g.email, "me@example.test");
    let link = format!("{origin}/auth/v1/verify?token=abc_DEF-123&type=magiclink&redirect_to=x");
    auth.verify("me@example.test", &link, &cancel).unwrap();
    auth.refresh("refresh", &cancel).unwrap();
    let seen = seen.lock().unwrap();
    assert_eq!(seen[0].0, "/auth/v1/otp");
    assert_eq!(seen[1].1["token"], "123456");
    assert_eq!(
        seen[2].1,
        json!({ "type": "magiclink", "token_hash": "abc_DEF-123" })
    );
    assert_eq!(seen[3].0, "/auth/v1/token?grant_type=refresh_token");
}

#[test]
fn a_link_from_anywhere_else_is_not_sent() {
    let auth = Auth::new("https://abcdefghijklmnopqrst.supabase.co", KEY);
    for link in [
        "https://evil.test/auth/v1/verify?token=abcdefgh&type=magiclink",
        "https://abcdefghijklmnopqrst.supabase.co.evil.test/auth/v1/verify?token=abcdefgh&type=magiclink",
        "https://abcdefghijklmnopqrst.supabase.co/auth/v1/verify?token=abcdefgh&type=recovery",
        "https://abcdefghijklmnopqrst.supabase.co/auth/v1/verify?type=magiclink",
    ] {
        let e = auth
            .verify("me@example.test", link, &Cancel::default())
            .err()
            .unwrap();
        assert!(e.to_string().contains("not a sign-in link"), "{e}");
    }
}

#[test]
fn sign_in_failures_are_explained_and_a_spent_session_asks_again() {
    let cases = [
        ("otp_expired", 403, "expired"),
        ("over_email_send_rate_limit", 429, "limiting"),
        ("email_address_not_authorized", 400, "organisation"),
        ("signup_disabled", 422, "does not allow"),
    ];
    for (code, status, text) in cases {
        let origin = serve(move |_: &Request| {
            Reply::json(status, json!({ "error_code": code, "msg": "x" }))
        });
        let e = Auth::new(&origin, KEY)
            .verify("me@example.test", "123456", &Cancel::default())
            .err()
            .unwrap();
        assert!(e.to_string().contains(text), "{e}");
    }
    let origin = serve(|_: &Request| {
        Reply::json(400, json!({ "error_code": "refresh_token_already_used" }))
    });
    let e = Auth::new(&origin, KEY).refresh("old", &Cancel::default());
    assert_eq!(e.err(), Some(CloudError::Unauthorized));
}
