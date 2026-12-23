//! Authentication, levels, limits, revocation, timeouts and retries, with a fake webview.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use azu_agents::broker::{Broker, Host, Limits, Profile};
use azu_agents::tools::Level;
use azu_agents::wire::{Reply, Request};
use serde_json::{Value, json};
use tokio::sync::mpsc;

struct FakeHost {
    dir: PathBuf,
    open: AtomicBool,
    account: Mutex<String>,
    seen: mpsc::UnboundedSender<u64>,
}

impl Host for FakeHost {
    fn profile(&self) -> Option<Profile> {
        self.open.load(Ordering::SeqCst).then(|| Profile {
            account: self.account.lock().unwrap().clone(),
            dir: self.dir.clone(),
        })
    }
    fn notify(&self, id: u64) -> bool {
        self.seen.send(id).is_ok()
    }
}

struct Rig {
    broker: Arc<Broker>,
    host: Arc<FakeHost>,
    notified: mpsc::UnboundedReceiver<u64>,
    _tmp: tempfile::TempDir,
}

fn rig(limits: Limits) -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    let (seen, notified) = mpsc::unbounded_channel();
    let host = Arc::new(FakeHost {
        dir: tmp.path().to_path_buf(),
        open: AtomicBool::new(true),
        account: Mutex::new("a".into()),
        seen,
    });
    let broker = Arc::new(Broker::new(limits));
    broker.set_ready("a");
    broker.set_enabled(&host.profile().unwrap(), true).unwrap();
    Rig {
        broker,
        host,
        notified,
        _tmp: tmp,
    }
}

fn quick() -> Limits {
    Limits {
        claim: Duration::from_millis(150),
        total: Duration::from_millis(400),
        ..Limits::default()
    }
}

impl Rig {
    fn add(&self, name: &str, level: Level) -> (String, String) {
        let p = self.host.profile().unwrap();
        self.broker.add(&p, name, level).unwrap()
    }

    fn send(&self, token: &str, tool: &str, args: Value) -> tokio::task::JoinHandle<Reply> {
        let (broker, host) = (self.broker.clone(), self.host.clone());
        let request = Request {
            token: token.into(),
            tool: tool.into(),
            args,
        };
        tokio::spawn(async move { broker.handle(host.as_ref(), request).await })
    }

    /// Claims the next request and answers it.
    async fn answer(&mut self, data: Value) -> String {
        let id = self.notified.recv().await.unwrap();
        let claimed = self.broker.claim(self.host.as_ref(), id).unwrap();
        self.broker.finish(id, Reply::Ok { data });
        claimed.tool
    }
}

fn code(r: &Reply) -> &str {
    match r {
        Reply::Ok { .. } => "ok",
        Reply::Err { code, .. } => code,
    }
}

fn message(r: &Reply) -> &str {
    match r {
        Reply::Ok { .. } => "",
        Reply::Err { message, .. } => message,
    }
}

#[tokio::test]
async fn a_valid_call_reaches_the_webview_and_is_recorded() {
    let mut r = rig(quick());
    let (_, token) = r.add("Claude", Level::Edit);
    let call = r.send(&token, "create_task", json!({ "title": "Buy milk" }));
    assert_eq!(r.answer(json!({ "id": 1 })).await, "create_task");
    assert_eq!(code(&call.await.unwrap()), "ok");
    let o = r.broker.overview(&r.host.profile().unwrap()).unwrap();
    assert!(o.connections[0].last_used_ms.is_some());
    assert_eq!(o.activity[0].tool, "create_task");
    assert_eq!(o.activity[0].connection, "Claude");
}

#[tokio::test]
async fn locked_off_unknown_token_and_unready_are_refused_without_asking_the_webview() {
    let mut r = rig(quick());
    let (_, token) = r.add("Claude", Level::Edit);
    let ask = |t: &str| r.send(t, "list_inbox", json!({}));
    assert_eq!(code(&ask("qlt_wrong").await.unwrap()), "unauthorized");
    r.host.open.store(false, Ordering::SeqCst);
    let locked = ask(&token).await.unwrap();
    assert_eq!(code(&locked), "locked");
    assert!(message(&locked).contains("unlock"));
    r.host.open.store(true, Ordering::SeqCst);
    *r.host.account.lock().unwrap() = "b".into();
    assert_eq!(code(&ask(&token).await.unwrap()), "not_ready");
    *r.host.account.lock().unwrap() = "a".into();
    r.broker
        .set_enabled(&r.host.profile().unwrap(), false)
        .unwrap();
    assert_eq!(code(&ask(&token).await.unwrap()), "off");
    assert!(r.notified.try_recv().is_err());
}

#[tokio::test]
async fn levels_and_arguments_are_enforced() {
    let mut r = rig(quick());
    let (_, read) = r.add("Reader", Level::Read);
    let (_, edit) = r.add("Editor", Level::Edit);
    let (_, full) = r.add("Owner", Level::Full);
    let id = "01890000-0000-7000-8000-000000000000";
    let make = json!({ "title": "x" });
    let trash = json!({ "task_id": id });
    for (token, tool, args) in [
        (&read, "create_task", &make),
        (&read, "trash_task", &trash),
        (&edit, "trash_task", &trash),
        (
            &edit,
            "remove_reminder",
            &json!({ "task_id": id, "reminder_id": id }),
        ),
    ] {
        let reply = r.send(token, tool, args.clone()).await.unwrap();
        assert_eq!(code(&reply), "forbidden", "{tool}");
    }
    let bad = r.send(&edit, "create_task", json!({ "title": "x", "evil": 1 }));
    assert_eq!(code(&bad.await.unwrap()), "invalid");
    let none = r.send(&full, "run_sql", json!({}));
    assert_eq!(code(&none.await.unwrap()), "unknown_tool");
    let ok = r.send(&full, "trash_task", trash);
    r.answer(json!({})).await;
    assert_eq!(code(&ok.await.unwrap()), "ok");
}

#[tokio::test]
async fn an_unclaimed_request_times_out_and_can_never_be_claimed_later() {
    let mut r = rig(quick());
    let (_, token) = r.add("Claude", Level::Edit);
    let reply = r
        .send(&token, "create_task", json!({ "title": "x" }))
        .await
        .unwrap();
    assert_eq!(code(&reply), "timeout");
    assert!(message(&reply).contains("Nothing was changed"));
    let id = r.notified.recv().await.unwrap();
    assert!(r.broker.claim(r.host.as_ref(), id).is_none());
}

#[tokio::test]
async fn a_claimed_request_that_overruns_says_it_may_have_been_applied() {
    let mut r = rig(quick());
    let (_, token) = r.add("Claude", Level::Edit);
    let args = json!({ "title": "x", "request_id": "r1" });
    let call = r.send(&token, "create_task", args.clone());
    let id = r.notified.recv().await.unwrap();
    assert!(r.broker.claim(r.host.as_ref(), id).is_some());
    assert!(r.broker.claim(r.host.as_ref(), id).is_none(), "once only");
    let reply = call.await.unwrap();
    assert_eq!(code(&reply), "outcome_unknown");
    // A retry while it runs does not start a second one.
    let again = r.send(&token, "create_task", args.clone()).await.unwrap();
    assert_eq!(code(&again), "in_progress");
    r.broker.finish(
        id,
        Reply::Ok {
            data: json!({ "n": 1 }),
        },
    );
    // Afterwards the same id returns the first result without running again.
    let retry = r.send(&token, "create_task", args).await.unwrap();
    assert_eq!(
        retry,
        Reply::Ok {
            data: json!({ "n": 1 })
        }
    );
    assert!(r.notified.try_recv().is_err());
}

#[tokio::test]
async fn request_ids_dedupe_per_connection_and_failures_can_be_retried() {
    let mut r = rig(quick());
    let (_, a) = r.add("A", Level::Edit);
    let (_, b) = r.add("B", Level::Edit);
    let args = json!({ "title": "x", "request_id": "r1" });
    let first = r.send(&a, "create_task", args.clone());
    let id = r.notified.recv().await.unwrap();
    r.broker.claim(r.host.as_ref(), id).unwrap();
    r.broker.finish(id, Reply::error("validation", "no"));
    assert_eq!(code(&first.await.unwrap()), "validation");
    let second = r.send(&a, "create_task", args.clone());
    r.answer(json!({ "n": 2 })).await;
    assert_eq!(code(&second.await.unwrap()), "ok");
    // Another connection's same id is its own.
    let other = r.send(&b, "create_task", args.clone());
    r.answer(json!({ "n": 3 })).await;
    assert_eq!(
        other.await.unwrap(),
        Reply::Ok {
            data: json!({ "n": 3 })
        }
    );
    let changed = r.send(
        &a,
        "create_task",
        json!({ "title": "y", "request_id": "r1" }),
    );
    assert_eq!(code(&changed.await.unwrap()), "invalid");
}

#[tokio::test]
async fn revoking_cuts_waiting_requests_at_once() {
    let mut r = rig(Limits::default());
    let (conn, token) = r.add("Claude", Level::Edit);
    let call = r.send(&token, "create_task", json!({ "title": "x" }));
    let id = r.notified.recv().await.unwrap();
    r.broker.revoke(&r.host.profile().unwrap(), &conn).unwrap();
    let reply = call.await.unwrap();
    assert_eq!(code(&reply), "revoked");
    assert!(message(&reply).contains("Nothing was changed"));
    assert!(r.broker.claim(r.host.as_ref(), id).is_none());
    let next = r.send(&token, "list_inbox", json!({})).await.unwrap();
    assert_eq!(code(&next), "unauthorized");
}

#[tokio::test]
async fn turning_access_off_or_lowering_the_level_cuts_waiting_requests() {
    let mut r = rig(Limits::default());
    let (conn, token) = r.add("Claude", Level::Edit);
    let profile = r.host.profile().unwrap();
    let call = r.send(&token, "create_task", json!({ "title": "x" }));
    r.notified.recv().await.unwrap();
    r.broker.set_level(&profile, &conn, Level::Read).unwrap();
    assert_eq!(code(&call.await.unwrap()), "revoked");
    let call = r.send(&token, "list_inbox", json!({}));
    let id = r.notified.recv().await.unwrap();
    r.broker.set_enabled(&profile, false).unwrap();
    assert_eq!(code(&call.await.unwrap()), "revoked");
    assert!(r.broker.claim(r.host.as_ref(), id).is_none());
}

#[tokio::test]
async fn a_switched_profile_cannot_claim() {
    let mut r = rig(quick());
    let (_, token) = r.add("Claude", Level::Edit);
    let call = r.send(&token, "create_task", json!({ "title": "x" }));
    let id = r.notified.recv().await.unwrap();
    *r.host.account.lock().unwrap() = "b".into();
    assert!(r.broker.claim(r.host.as_ref(), id).is_none());
    assert_eq!(code(&call.await.unwrap()), "timeout");
}

#[tokio::test]
async fn a_caller_that_leaves_cancels_its_unclaimed_request() {
    let mut r = rig(Limits::default());
    let (_, token) = r.add("Claude", Level::Edit);
    let call = r.send(&token, "create_task", json!({ "title": "x" }));
    let id = r.notified.recv().await.unwrap();
    call.abort();
    let _ = call.await;
    assert!(r.broker.claim(r.host.as_ref(), id).is_none());
}

#[tokio::test]
async fn rate_and_concurrency_are_bounded() {
    let mut r = rig(Limits {
        per_minute: 5,
        writes_per_minute: 2,
        in_flight: 1,
        ..quick()
    });
    let (_, token) = r.add("Claude", Level::Edit);
    let first = r.send(&token, "create_task", json!({ "title": "1" }));
    let id = r.notified.recv().await.unwrap();
    let busy = r.send(&token, "create_task", json!({ "title": "2" }));
    assert_eq!(code(&busy.await.unwrap()), "busy");
    let limited = r.send(&token, "create_task", json!({ "title": "3" }));
    assert_eq!(code(&limited.await.unwrap()), "rate_limited");
    r.broker.claim(r.host.as_ref(), id).unwrap();
    r.broker.finish(id, Reply::Ok { data: json!({}) });
    first.await.unwrap();
    // Reads have their own room.
    let read = r.send(&token, "list_inbox", json!({}));
    r.answer(json!({})).await;
    assert_eq!(code(&read.await.unwrap()), "ok");
}

fn view(r: &Rig) -> Value {
    serde_json::to_value(r.broker.overview(&r.host.profile().unwrap()).unwrap()).unwrap()
}

#[tokio::test]
async fn a_claimed_call_is_logged_even_when_the_caller_leaves() {
    let mut r = rig(Limits::default());
    let (_, token) = r.add("Claude", Level::Edit);
    let call = r.send(&token, "create_task", json!({ "title": "x" }));
    let id = r.notified.recv().await.unwrap();
    r.broker.claim(r.host.as_ref(), id).unwrap();
    assert_eq!(view(&r)["activity"][0]["outcome"], "started");
    assert!(view(&r)["connections"][0]["lastUsedMs"].is_i64());
    call.abort();
    let _ = call.await;
    r.broker.finish(id, Reply::Ok { data: json!({}) });
    assert_eq!(view(&r)["activity"][0]["outcome"], "done");
    assert_eq!(view(&r)["activity"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn an_overrun_is_logged_as_unknown_until_it_finishes() {
    let mut r = rig(quick());
    let (_, token) = r.add("Claude", Level::Edit);
    let call = r.send(&token, "create_task", json!({ "title": "x" }));
    let id = r.notified.recv().await.unwrap();
    r.broker.claim(r.host.as_ref(), id).unwrap();
    assert_eq!(code(&call.await.unwrap()), "outcome_unknown");
    assert_eq!(view(&r)["activity"][0]["outcome"], "unknown");
    r.broker.finish(id, Reply::error("validation", "no"));
    assert_eq!(view(&r)["activity"][0]["outcome"], "failed");
}

#[tokio::test]
async fn cutting_a_running_call_keeps_its_request_id() {
    let mut r = rig(Limits::default());
    let (_, token) = r.add("Claude", Level::Edit);
    let profile = r.host.profile().unwrap();
    let args = json!({ "title": "x", "request_id": "r1" });
    let call = r.send(&token, "create_task", args.clone());
    let id = r.notified.recv().await.unwrap();
    r.broker.claim(r.host.as_ref(), id).unwrap();
    r.broker.set_enabled(&profile, false).unwrap();
    assert_eq!(code(&call.await.unwrap()), "revoked");
    r.broker.set_enabled(&profile, true).unwrap();
    let again = r.send(&token, "create_task", args.clone()).await.unwrap();
    assert_eq!(code(&again), "in_progress");
    r.broker.finish(
        id,
        Reply::Ok {
            data: json!({ "n": 1 }),
        },
    );
    let after = r.send(&token, "create_task", args).await.unwrap();
    assert_eq!(
        after,
        Reply::Ok {
            data: json!({ "n": 1 })
        }
    );
    assert!(r.notified.try_recv().is_err(), "never run twice");
}

#[tokio::test]
async fn a_possibly_applied_failure_keeps_its_request_id() {
    let mut r = rig(quick());
    let (_, token) = r.add("Claude", Level::Edit);
    let args = json!({ "title": "x", "request_id": "r1" });
    let call = r.send(&token, "create_task", args.clone());
    let id = r.notified.recv().await.unwrap();
    r.broker.claim(r.host.as_ref(), id).unwrap();
    r.broker
        .finish(id, Reply::error("maybe_applied", "list first"));
    assert_eq!(code(&call.await.unwrap()), "maybe_applied");
    let again = r.send(&token, "create_task", args).await.unwrap();
    assert_eq!(code(&again), "maybe_applied");
    assert!(r.notified.try_recv().is_err());
    assert_eq!(view(&r)["activity"][0]["outcome"], "unknown");
}

#[tokio::test]
async fn turning_off_replaces_a_damaged_file() {
    let r = rig(quick());
    let profile = r.host.profile().unwrap();
    std::fs::write(profile.dir.join(azu_agents::store::FILE), b"{oops").unwrap();
    let refused = r.send("qlt_x", "list_inbox", json!({})).await.unwrap();
    assert_eq!(code(&refused), "unavailable");
    assert!(
        r.broker.set_enabled(&profile, true).is_err(),
        "no silent reset"
    );
    r.broker.set_enabled(&profile, false).unwrap();
    let o = r.broker.overview(&profile).unwrap();
    assert!(!o.enabled && o.connections.is_empty());
}

#[tokio::test]
async fn closing_the_profile_clears_ready_and_settles_running_calls() {
    let mut r = rig(Limits::default());
    let (_, token) = r.add("Claude", Level::Edit);
    let args = json!({ "title": "x", "request_id": "r1" });
    let running = r.send(&token, "create_task", args.clone());
    let id = r.notified.recv().await.unwrap();
    r.broker.claim(r.host.as_ref(), id).unwrap();
    let waiting = r.send(&token, "create_task", json!({ "title": "y" }));
    r.notified.recv().await.unwrap();
    r.broker.profile_closed();
    assert_eq!(code(&running.await.unwrap()), "outcome_unknown");
    let waited = waiting.await.unwrap();
    assert!(message(&waited).contains("Nothing was changed"));
    // Unlocked again, the page not yet listening: refused at once, not sent into the void.
    let early = r.send(&token, "list_inbox", json!({})).await.unwrap();
    assert_eq!(code(&early), "not_ready");
    r.broker.set_ready("a");
    let again = r.send(&token, "create_task", args).await.unwrap();
    assert_eq!(code(&again), "outcome_unknown");
    assert!(r.notified.try_recv().is_err());
}

#[tokio::test]
async fn a_new_page_settles_what_the_old_one_had_taken() {
    let mut r = rig(Limits::default());
    let (_, token) = r.add("Claude", Level::Edit);
    let call = r.send(&token, "create_task", json!({ "title": "x" }));
    let id = r.notified.recv().await.unwrap();
    r.broker.claim(r.host.as_ref(), id).unwrap();
    r.broker.set_ready("a");
    assert_eq!(code(&call.await.unwrap()), "outcome_unknown");
    assert_eq!(view(&r)["activity"][0]["outcome"], "unknown");
}

#[tokio::test]
async fn deleting_a_profile_cuts_its_calls_and_writes_nothing_back() {
    let mut r = rig(Limits::default());
    let (_, token) = r.add("Claude", Level::Edit);
    let call = r.send(&token, "create_task", json!({ "title": "x" }));
    let id = r.notified.recv().await.unwrap();
    r.broker.claim(r.host.as_ref(), id).unwrap();
    let file = r.host.profile().unwrap().dir.join(azu_agents::store::FILE);
    r.broker
        .delete_account("a", || std::fs::remove_file(&file).unwrap());
    r.broker.finish(id, Reply::Ok { data: json!({}) });
    assert_eq!(code(&call.await.unwrap()), "outcome_unknown");
    assert!(!file.exists(), "a late answer must not recreate the file");
}

#[tokio::test]
async fn the_level_is_told_only_to_a_valid_token() {
    let mut r = rig(quick());
    let (_, token) = r.add("Claude", Level::Read);
    let told = r.send(&token, "$level", Value::Null).await.unwrap();
    assert_eq!(
        told,
        Reply::Ok {
            data: json!({ "level": "read" })
        }
    );
    let refused = r.send("qlt_no", "$level", Value::Null).await.unwrap();
    assert_eq!(code(&refused), "unauthorized");
    assert!(r.notified.try_recv().is_err(), "the webview is not asked");
}
