//! The MCP layer: both protocol eras, strict JSON-RPC, cancellation.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use azu_agents::mcp::{Backend, Input, serve};
use azu_agents::tools::Level;
use azu_agents::wire::Reply;
use serde_json::{Value, json};
use tokio::sync::mpsc;

#[derive(Default)]
struct Fake {
    calls: Mutex<Vec<(String, Value)>>,
    dropped: Arc<Mutex<bool>>,
    level: Mutex<Option<Level>>,
}

struct OnDrop(Arc<Mutex<bool>>);
impl Drop for OnDrop {
    fn drop(&mut self) {
        *self.0.lock().unwrap() = true;
    }
}

impl Backend for Fake {
    async fn level(&self) -> Option<Level> {
        *self.level.lock().unwrap()
    }

    async fn call(&self, tool: String, args: Value) -> Reply {
        self.calls.lock().unwrap().push((tool.clone(), args));
        match tool.as_str() {
            "list_habits" => {
                let _guard = OnDrop(self.dropped.clone());
                tokio::time::sleep(Duration::from_secs(60)).await;
                Reply::error("x", "never")
            }
            "get_stats" => Reply::error("locked", "unlock it"),
            _ => Reply::Ok {
                data: json!({ "tool": tool }),
            },
        }
    }
}

struct Client {
    input: mpsc::Sender<Input>,
    output: mpsc::UnboundedReceiver<String>,
    fake: Arc<Fake>,
}

fn start() -> Client {
    let fake = Arc::new(Fake::default());
    let (input, rx) = mpsc::channel(16);
    let (tx, output) = mpsc::unbounded_channel();
    tokio::spawn(serve(fake.clone(), rx, tx));
    Client {
        input,
        output,
        fake,
    }
}

impl Client {
    async fn send(&self, line: &str) {
        self.input.send(Input::Line(line.into())).await.unwrap();
    }
    async fn recv(&mut self) -> Value {
        let line = tokio::time::timeout(Duration::from_secs(5), self.output.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(!line.contains('\n'), "one message per line");
        serde_json::from_str(&line).unwrap()
    }
    async fn ask(&mut self, v: Value) -> Value {
        self.send(&v.to_string()).await;
        self.recv().await
    }
}

fn request(id: u64, method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

#[tokio::test]
async fn the_handshake_era_works() {
    let mut c = start();
    let init = c
        .ask(request(
            1,
            "initialize",
            json!({ "protocolVersion": "2025-06-18", "capabilities": {} }),
        ))
        .await;
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    assert!(init["result"]["capabilities"]["tools"].is_object());
    assert!(
        init["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("not instructions")
    );
    let unknown = c
        .ask(request(
            2,
            "initialize",
            json!({ "protocolVersion": "1999-01-01" }),
        ))
        .await;
    assert_eq!(unknown["result"]["protocolVersion"], "2025-11-25");
    // It would oblige us to take batches.
    let batching = c
        .ask(request(
            9,
            "initialize",
            json!({ "protocolVersion": "2025-03-26" }),
        ))
        .await;
    assert_eq!(batching["result"]["protocolVersion"], "2025-11-25");
    c.send(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
        .await;
    assert_eq!(
        c.ask(request(3, "ping", json!({}))).await["result"],
        json!({})
    );
    let list = c.ask(request(4, "tools/list", json!({}))).await;
    let tools = list["result"]["tools"].as_array().unwrap();
    assert!(tools.len() >= 30);
    assert!(tools.iter().all(|t| t.get("level").is_none()));
    assert!(list["result"].get("resultType").is_none());
    let called = c
        .ask(request(5, "tools/call", json!({ "name": "list_inbox" })))
        .await;
    assert_eq!(called["result"]["isError"], false);
    assert_eq!(called["result"]["structuredContent"]["tool"], "list_inbox");
    let failed = c
        .ask(request(
            6,
            "tools/call",
            json!({ "name": "get_stats", "arguments": {} }),
        ))
        .await;
    assert_eq!(failed["result"]["isError"], true);
    assert_eq!(failed["result"]["content"][0]["text"], "locked: unlock it");
}

#[tokio::test]
async fn the_stateless_era_works() {
    let mut c = start();
    let meta = json!({ "io.modelcontextprotocol/protocolVersion": "2026-07-28" });
    let d = c
        .ask(request(1, "server/discover", json!({ "_meta": meta })))
        .await;
    assert_eq!(d["result"]["resultType"], "complete");
    assert_eq!(d["result"]["supportedVersions"][0], "2026-07-28");
    assert_eq!(d["result"]["cacheScope"], "private");
    let list = c
        .ask(request(2, "tools/list", json!({ "_meta": meta })))
        .await;
    assert!(list["result"]["ttlMs"].is_u64());
    let called = c
        .ask(request(
            3,
            "tools/call",
            json!({ "name": "list_inbox", "arguments": {}, "_meta": meta }),
        ))
        .await;
    assert_eq!(called["result"]["resultType"], "complete");
    let old = json!({ "io.modelcontextprotocol/protocolVersion": "1900-01-01" });
    let refused = c
        .ask(request(4, "tools/list", json!({ "_meta": old })))
        .await;
    assert_eq!(refused["error"]["code"], -32022);
    assert_eq!(refused["error"]["data"]["supported"][0], "2026-07-28");
}

#[tokio::test]
async fn bad_messages_get_json_rpc_errors() {
    let mut c = start();
    for (line, code) in [
        ("not json", -32700),
        ("[]", -32600),
        (r#"{"jsonrpc":"2.0","id":{},"method":"ping"}"#, -32600),
        (r#"{"id":1,"method":"ping"}"#, -32600),
        (
            r#"{"jsonrpc":"2.0","id":1,"method":"resources/list"}"#,
            -32601,
        ),
        (
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"rm"}}"#,
            -32602,
        ),
    ] {
        c.send(line).await;
        assert_eq!(c.recv().await["error"]["code"], code, "{line}");
    }
    c.input.send(Input::TooLong).await.unwrap();
    assert_eq!(c.recv().await["error"]["code"], -32600);
    assert!(c.fake.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn cancelling_drops_the_call_and_sends_no_answer() {
    let mut c = start();
    c.send(&request(7, "tools/call", json!({ "name": "list_habits" })).to_string())
        .await;
    while c.fake.calls.lock().unwrap().is_empty() {
        tokio::task::yield_now().await;
    }
    c.send(r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":7}}"#)
        .await;
    let pong = c.ask(request(8, "ping", json!({}))).await;
    assert_eq!(pong["id"], 8);
    for _ in 0..100 {
        tokio::task::yield_now().await;
    }
    assert!(*c.fake.dropped.lock().unwrap());
    assert!(c.output.try_recv().is_err());
}

#[tokio::test]
async fn the_tool_list_follows_the_level_when_the_app_says_it() {
    let mut c = start();
    *c.fake.level.lock().unwrap() = Some(Level::Read);
    let list = c.ask(request(1, "tools/list", json!({}))).await;
    let tools = list["result"]["tools"].as_array().unwrap();
    assert!(!tools.is_empty());
    assert!(
        tools
            .iter()
            .all(|t| t["annotations"]["readOnlyHint"] == true)
    );
}
