//! What crosses the pipe: one JSON line each way, one request per connection.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Largest request: a note body of 100,000 characters still fits when fully escaped.
/// Not a tool: asks what the token's connection may do, so the tool list can leave out the rest.
pub const LEVEL_QUERY: &str = "$level";
pub const MAX_REQUEST_BYTES: usize = 768 * 1024;
pub const MAX_REPLY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub token: String,
    pub tool: String,
    pub args: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Reply {
    Ok { data: Value },
    Err { code: String, message: String },
}

impl Reply {
    pub fn error(code: &str, message: impl Into<String>) -> Self {
        Reply::Err {
            code: code.to_string(),
            message: message.into(),
        }
    }

    pub fn is_ok(&self) -> bool {
        matches!(self, Reply::Ok { .. })
    }
}
