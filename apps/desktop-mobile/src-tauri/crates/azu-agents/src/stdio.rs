//! `azu-manager.exe mcp`: the MCP server a client starts. No window, no WebView, no database;
//! standard output carries protocol messages only.

use std::io::{BufRead, Read, Write};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::mpsc;

use crate::mcp::{Backend, Input, MAX_LINE_BYTES, serve};
use crate::pipe;
use crate::tools::Level;
use crate::wire::{LEVEL_QUERY, Reply, Request};

/// The connection token, from the client's configuration. An environment variable, so it does
/// not show in process lists as an argument would.
pub const TOKEN_VAR: &str = "QUESTLINE_TOKEN";
/// Longer than the app's own limit, so the app's clearer answer arrives first.
const CALL_TIMEOUT: Duration = Duration::from_secs(40);

struct App {
    pipe: Option<String>,
    token: Option<String>,
}

impl Backend for App {
    async fn call(&self, tool: String, args: Value) -> Reply {
        let Some(token) = self.token.clone() else {
            return Reply::error(
                "no_token",
                "QUESTLINE_TOKEN is not set. Add a connection in Questline (Settings, Connect AI assistants) and use the setup text it shows.",
            );
        };
        let Some(name) = &self.pipe else {
            return Reply::error(
                "unavailable",
                "The connection to Questline could not be set up.",
            );
        };
        pipe::call(name, &Request { token, tool, args }, CALL_TIMEOUT).await
    }

    async fn level(&self) -> Option<Level> {
        let reply = self.call(LEVEL_QUERY.to_string(), Value::Null).await;
        match reply {
            Reply::Ok { mut data } => serde_json::from_value(data["level"].take()).ok(),
            Reply::Err { .. } => None,
        }
    }
}

/// Reads one line of at most `MAX_LINE_BYTES`, skipping the rest of a longer one. None at end.
fn read_line(input: &mut impl BufRead) -> Option<Input> {
    let mut line = Vec::new();
    let limit = MAX_LINE_BYTES as u64 + 1;
    if input
        .by_ref()
        .take(limit)
        .read_until(b'\n', &mut line)
        .ok()?
        == 0
    {
        return None;
    }
    if line.len() as u64 == limit && line.last() != Some(&b'\n') {
        loop {
            let chunk = input.fill_buf().ok()?;
            if chunk.is_empty() {
                break;
            }
            match chunk.iter().position(|b| *b == b'\n') {
                Some(i) => {
                    input.consume(i + 1);
                    break;
                }
                None => {
                    let n = chunk.len();
                    input.consume(n);
                }
            }
        }
        return Some(Input::TooLong);
    }
    Some(Input::Line(
        String::from_utf8_lossy(&line).trim_end().to_string(),
    ))
}

/// Serves standard input until it closes. `identifier` is the app's, which names the pipe.
pub fn run(identifier: &str) {
    let app = App {
        pipe: pipe::pipe_name(identifier).ok(),
        token: std::env::var(TOKEN_VAR).ok().filter(|t| !t.is_empty()),
    };
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        eprintln!("could not start");
        return;
    };
    let (in_tx, in_rx) = mpsc::channel(16);
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        while let Some(next) = read_line(&mut input) {
            if in_tx.blocking_send(next).is_err() {
                break;
            }
        }
    });
    let writer = std::thread::spawn(move || {
        let mut out = std::io::stdout().lock();
        while let Some(message) = out_rx.blocking_recv() {
            if writeln!(out, "{message}")
                .and_then(|()| out.flush())
                .is_err()
            {
                break;
            }
        }
    });
    runtime.block_on(serve(Arc::new(app), in_rx, out_tx));
    drop(runtime);
    let _ = writer.join();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_lines_are_dropped_and_reading_goes_on() {
        let mut data = vec![b'a'; MAX_LINE_BYTES * 2];
        data.extend_from_slice(b"\n{}\n");
        let mut input = std::io::BufReader::new(data.as_slice());
        assert!(matches!(read_line(&mut input), Some(Input::TooLong)));
        assert!(matches!(read_line(&mut input), Some(Input::Line(l)) if l == "{}"));
        assert!(read_line(&mut input).is_none());
    }
}
