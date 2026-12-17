//! The authorizer and statement checks that make raw SQL over IPC acceptable (DESIGN.md §10.2).
//! The webview already owns the data, so the goal is narrow: it may read and write rows, but it
//! can never reach another file, change the schema, flip connection settings or load code.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::Connection;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};

use crate::error::{DbError, Result};

/// PRAGMAs the app may *read*. Any PRAGMA with a value (a write) is denied.
const READABLE_PRAGMAS: &[&str] = &[
    "foreign_keys",
    "foreign_key_check",
    "integrity_check",
    "quick_check",
    "user_version",
    "data_version",
    "table_info",
    "table_xinfo",
    "index_list",
    "index_info",
    "page_count",
    "page_size",
    "freelist_count",
];

const DENIED_FUNCTIONS: &[&str] = &["load_extension", "readfile", "writefile", "fts3_tokenizer"];

/// Set while Rust itself runs trusted SQL (migrations, BEGIN/COMMIT) on a guarded connection.
#[derive(Clone, Default)]
pub struct TrustFlag(Arc<AtomicBool>);

impl TrustFlag {
    pub fn run<T>(&self, f: impl FnOnce() -> T) -> T {
        self.0.store(true, Ordering::SeqCst);
        let out = f();
        self.0.store(false, Ordering::SeqCst);
        out
    }
    fn is_trusted(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

fn decide(ctx: &AuthContext<'_>) -> Authorization {
    use AuthAction::*;
    match &ctx.action {
        Attach { .. } | Detach { .. } => Authorization::Deny,
        Pragma {
            pragma_name,
            pragma_value,
        } => {
            let name = pragma_name.to_ascii_lowercase();
            let allowed = match pragma_value {
                None => READABLE_PRAGMAS.contains(&name.as_str()),
                // The argument is a table name and the pragma only describes it. The sync
                // merge checks incoming column names against it.
                Some(_) if name == "table_info" => true,
                // Postpones foreign key checks to COMMIT and resets itself there. The sync
                // merge needs it, because rows arrive before their parents.
                Some(v) if name == "defer_foreign_keys" => v.eq_ignore_ascii_case("on"),
                Some(_) => false,
            };
            if allowed {
                Authorization::Allow
            } else {
                Authorization::Deny
            }
        }
        CreateIndex { .. }
        | CreateTable { .. }
        | CreateTempIndex { .. }
        | CreateTempTable { .. }
        | CreateTempTrigger { .. }
        | CreateTempView { .. }
        | CreateTrigger { .. }
        | CreateView { .. }
        | DropIndex { .. }
        | DropTable { .. }
        | DropTempIndex { .. }
        | DropTempTable { .. }
        | DropTempTrigger { .. }
        | DropTempView { .. }
        | DropTrigger { .. }
        | DropView { .. }
        | AlterTable { .. }
        | CreateVtable { .. }
        | DropVtable { .. }
        | Reindex { .. }
        | Analyze { .. } => Authorization::Deny,
        // Transactions only through handles, so a stray COMMIT cannot end another flow's work.
        Transaction { .. } | Savepoint { .. } => Authorization::Deny,
        Function { function_name } => {
            if DENIED_FUNCTIONS.contains(&function_name.to_ascii_lowercase().as_str()) {
                Authorization::Deny
            } else {
                Authorization::Allow
            }
        }
        Unknown { .. } => Authorization::Deny,
        _ => Authorization::Allow,
    }
}

/// Applies the §5 connection setup and the §10.2 hardening to a connection.
pub fn harden(conn: &mut Connection, trust: &TrustFlag, writable: bool) -> Result<()> {
    use rusqlite::config::DbConfig;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, true)?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
    conn.pragma_update(None, "foreign_keys", true)?;
    conn.pragma_update(None, "busy_timeout", 3000)?;
    conn.pragma_update(None, "trusted_schema", false)?;
    if writable {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
    }
    let trust = trust.clone();
    conn.authorizer(Some(move |ctx: AuthContext<'_>| {
        if trust.is_trusted() {
            Authorization::Allow
        } else {
            decide(&ctx)
        }
    }))?;
    Ok(())
}

/// The first SQL keyword, skipping whitespace and comments.
pub fn first_keyword(sql: &str) -> String {
    let mut rest = sql;
    loop {
        rest = rest.trim_start();
        if let Some(r) = rest.strip_prefix("--") {
            rest = r.split_once('\n').map(|x| x.1).unwrap_or("");
        } else if let Some(r) = rest.strip_prefix("/*") {
            rest = r.split_once("*/").map(|x| x.1).unwrap_or("");
        } else {
            break;
        }
    }
    rest.chars()
        .take_while(|c| c.is_ascii_alphabetic())
        .collect::<String>()
        .to_ascii_uppercase()
}

/// Checks the statement kinds the authorizer cannot see. VACUUM (including VACUUM INTO,
/// which writes a copy of the database to any path) has no authorizer action code.
pub fn check_statement(sql: &str) -> Result<()> {
    match first_keyword(sql).as_str() {
        "VACUUM" => Err(DbError::Denied("VACUUM".into())),
        "ATTACH" | "DETACH" => Err(DbError::Denied("ATTACH/DETACH".into())),
        "BEGIN" | "COMMIT" | "END" | "ROLLBACK" | "SAVEPOINT" | "RELEASE" => Err(DbError::Denied(
            "transactions go through tx_begin/tx_commit".into(),
        )),
        "" => Err(DbError::Denied("empty statement".into())),
        _ => Ok(()),
    }
}
