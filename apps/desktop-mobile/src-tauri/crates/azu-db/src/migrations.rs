use std::fs;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::error::{ReadOnlyReason, Result};

#[derive(Debug, Clone, Copy)]
pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

include!(concat!(env!("OUT_DIR"), "/migrations.rs"));

/// Same normalisation as the TypeScript runner: a CRLF checkout is not a changed migration.
pub fn checksum(sql: &str) -> String {
    hex::encode(Sha256::digest(sql.replace("\r\n", "\n").as_bytes()))
}

const KEEP_SNAPSHOTS: usize = 3;

/// Raw copy with SQLite's online backup API, for this install's own recovery only (§5).
fn snapshot(conn: &Connection, dir: &Path, version: i64) -> Result<()> {
    fs::create_dir_all(dir)?;
    let target = dir.join(format!("pre-{version:03}.sqlite"));
    let _ = fs::remove_file(&target);
    conn.backup(
        rusqlite::MAIN_DB,
        &target,
        None::<fn(rusqlite::backup::Progress)>,
    )?;
    let mut snaps: Vec<_> = fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("pre-"))
        })
        .collect();
    snaps.sort();
    while snaps.len() > KEEP_SNAPSHOTS {
        let _ = fs::remove_file(snaps.remove(0));
    }
    Ok(())
}

/// Applies pending migrations at start-up, before the webview can query. Returns the reason to
/// open read-only, if any. Each migration is one transaction; a failure rolls it back.
pub fn migrate(
    conn: &Connection,
    migrations: &[Migration],
    snapshots: &Path,
    now_ms: i64,
) -> Result<Option<ReadOnlyReason>> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at_utc INTEGER NOT NULL)",
    )?;
    let max_known = migrations.iter().map(|m| m.version).max().unwrap_or(0);
    let applied: Vec<(i64, String)> = conn
        .prepare("SELECT version, checksum FROM schema_migrations ORDER BY version")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (version, sum) in &applied {
        if *version > max_known {
            return Ok(Some(ReadOnlyReason::NewerSchema {
                db_version: *version,
            }));
        }
        match migrations.iter().find(|m| m.version == *version) {
            Some(m) if checksum(m.sql) == *sum => {}
            _ => return Ok(Some(ReadOnlyReason::ChecksumMismatch { version: *version })),
        }
    }
    let had_data = !applied.is_empty();
    let mut pending: Vec<&Migration> = migrations
        .iter()
        .filter(|m| !applied.iter().any(|a| a.0 == m.version))
        .collect();
    pending.sort_by_key(|m| m.version);

    for m in pending {
        if had_data {
            snapshot(conn, snapshots, m.version)?;
        }
        let outcome = (|| -> rusqlite::Result<()> {
            conn.execute_batch("BEGIN IMMEDIATE")?;
            conn.execute_batch(m.sql)?;
            conn.execute(
                "INSERT INTO schema_migrations (version, name, checksum, applied_at_utc) VALUES (?1, ?2, ?3, ?4)",
                params![m.version, m.name, checksum(m.sql), now_ms],
            )?;
            conn.execute_batch("COMMIT")
        })();
        if let Err(e) = outcome {
            let _ = conn.execute_batch("ROLLBACK");
            return Ok(Some(ReadOnlyReason::MigrationFailed {
                version: m.version,
                message: e.to_string(),
            }));
        }
    }
    Ok(None)
}

/// Highest applied migration, for diagnostics.
pub fn current_version(conn: &Connection) -> Result<Option<i64>> {
    Ok(conn
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| {
            r.get(0)
        })
        .optional()?
        .flatten())
}
