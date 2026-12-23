//! The real named pipe on Windows: name claiming, one exchange, garbage and oversized input.
#![cfg(windows)]

use std::io::{Read, Write};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use azu_agents::broker::{Broker, Host, Limits, Profile};
use azu_agents::pipe::{Listener, call, pipe_name};
use azu_agents::tools::Level;
use azu_agents::wire::{MAX_REQUEST_BYTES, Reply, Request};
use serde_json::json;
use tokio::sync::mpsc;

struct FakeHost {
    dir: std::path::PathBuf,
    seen: mpsc::UnboundedSender<u64>,
}

impl Host for FakeHost {
    fn profile(&self) -> Option<Profile> {
        Some(Profile {
            account: "a".into(),
            dir: self.dir.clone(),
        })
    }
    fn notify(&self, id: u64) -> bool {
        self.seen.send(id).is_ok()
    }
}

fn unique(tag: &str) -> String {
    pipe_name(&format!("azu-test-{tag}-{}", std::process::id())).unwrap()
}

fn code(r: &Reply) -> &str {
    match r {
        Reply::Ok { .. } => "ok",
        Reply::Err { code, .. } => code,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_goes_through_and_bad_input_does_not() {
    let tmp = tempfile::tempdir().unwrap();
    let (seen, mut notified) = mpsc::unbounded_channel();
    let host = Arc::new(FakeHost {
        dir: tmp.path().into(),
        seen,
    });
    let broker = Arc::new(Broker::new(Limits::default()));
    broker.set_ready("a");
    let profile = host.profile().unwrap();
    broker.set_enabled(&profile, true).unwrap();
    let (_, token) = broker.add(&profile, "Claude", Level::Edit).unwrap();

    let name = unique("call");
    let listener = Listener::bind(&name).unwrap();
    // The first instance is exclusive: nobody else can serve under this name.
    assert!(Listener::bind(&name).is_err());
    tokio::spawn(listener.run(broker.clone(), host.clone()));
    let (b, h) = (broker.clone(), host.clone());
    tokio::spawn(async move {
        while let Some(id) = notified.recv().await {
            if let Some(c) = b.claim(h.as_ref(), id) {
                b.finish(
                    id,
                    Reply::Ok {
                        data: json!({ "did": c.tool }),
                    },
                );
            }
        }
    });

    let request = |token: &str| Request {
        token: token.into(),
        tool: "create_task".into(),
        args: json!({ "title": "Buy milk" }),
    };
    let ok = call(&name, &request(&token), Duration::from_secs(5)).await;
    assert_eq!(
        ok,
        Reply::Ok {
            data: json!({ "did": "create_task" })
        }
    );
    let bad = call(&name, &request("qlt_no"), Duration::from_secs(5)).await;
    assert_eq!(code(&bad), "unauthorized");

    let raw = |bytes: Vec<u8>| {
        let name = name.clone();
        tokio::task::spawn_blocking(move || {
            let mut f = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&name)
                .unwrap();
            let _ = f.write_all(&bytes);
            let mut out = [0u8; 4096];
            let n = f.read(&mut out).unwrap_or(0);
            String::from_utf8_lossy(&out[..n]).into_owned()
        })
    };
    let junk = raw(b"SELECT * FROM tasks\n".to_vec()).await.unwrap();
    assert!(junk.contains("could not be read"), "{junk}");
    let extra = raw(br#"{"token":"x","tool":"y","args":{},"sql":"z"}
"#
    .to_vec())
    .await
    .unwrap();
    assert!(extra.contains("could not be read"), "{extra}");
    let huge = raw(vec![b'a'; MAX_REQUEST_BYTES + 1]).await.unwrap();
    assert!(huge.contains("too large"), "{huge}");
}

#[tokio::test]
async fn no_app_means_a_clear_message() {
    let reply = call(
        &unique("absent"),
        &Request {
            token: "t".into(),
            tool: "list_inbox".into(),
            args: json!({}),
        },
        Duration::from_secs(1),
    )
    .await;
    assert_eq!(code(&reply), "not_running");
}

/// With room for one instance only, the next one cannot be created while a caller is connected.
#[tokio::test(flavor = "multi_thread")]
async fn a_listener_that_cannot_open_the_next_instance_says_so_and_recovers() {
    let tmp = tempfile::tempdir().unwrap();
    let (seen, _notified) = mpsc::unbounded_channel();
    let host = Arc::new(FakeHost {
        dir: tmp.path().into(),
        seen,
    });
    let name = unique("retry");
    let listener = Listener::bind_limited(&name, 1).unwrap();
    let healthy = listener.health();
    let broker = Arc::new(Broker::new(Limits::default()));
    tokio::spawn(listener.run(broker, host));
    let held = tokio::task::spawn_blocking({
        let name = name.clone();
        move || {
            std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(name)
                .unwrap()
        }
    })
    .await
    .unwrap();
    wait_for(|| !healthy.load(Ordering::SeqCst)).await;
    drop(held);
    wait_for(|| healthy.load(Ordering::SeqCst)).await;
    let request = Request {
        token: "qlt_no".into(),
        tool: "list_inbox".into(),
        args: json!({}),
    };
    let reply = call(&name, &request, Duration::from_secs(5)).await;
    assert_eq!(code(&reply), "unauthorized", "served again");
}

async fn wait_for(done: impl Fn() -> bool) {
    for _ in 0..300 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("timed out");
}
