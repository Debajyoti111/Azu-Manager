//! Agent access (docs/AGENT_ACCESS.md). An MCP client starts the app's exe with `mcp`; that
//! process speaks MCP on stdio and forwards each tool call over a current-user named pipe to the
//! running app, where `Broker` authenticates it and the webview executes it. This crate never
//! touches the database.

pub mod broker;
pub mod bundle;
pub mod mcp;
#[cfg(windows)]
pub mod pipe;
#[cfg(windows)]
pub mod stdio;
pub mod store;
pub mod tools;
pub mod wire;
