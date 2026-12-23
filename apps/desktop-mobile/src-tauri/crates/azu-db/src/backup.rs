//! `.azubackup` export and Replace import (DESIGN.md §9.2).
//!
//! An archive is a ZIP of `manifest.json` and `data/<table>.jsonl`. Import treats every
//! archive as hostile: only the exact paths of the format, bounded sizes and ratios, checksums,
//! every row inserted column by column into a fresh database where the schema's CHECKs and
//! foreign keys run, and nothing touches the live database until all of that has passed.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read, Write};

use rusqlite::{Connection, OptionalExtension, params_from_iter};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as Json};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::{DbError, Result};
use crate::migrations::{Migration, checksum};
use crate::{to_json, to_sql_value};

pub const FORMAT_VERSION: i64 = 1;

/// Exported tables in parent-first order. Device-local tables (`device_state`,
/// `reminder_firings`) and derived ones (`user_stats`, `schema_migrations`) are never in an
/// archive: a restore keeps this device's identity and recomputes the rest (§9.2).
pub const TABLES: &[&str] = &[
    "settings",
    "projects",
    "milestones",
    "tasks",
    "notes",
    "subtasks",
    "task_occurrences",
    "reminders",
    "xp_awards",
    "attachments",
    CHUNKS,
    "project_links",
    "sync_changelog",
    CLOCKS,
];

/// Per-field merge clocks: without them a copied device would count every column as new as
/// its row and could drop a newer edit. Written only when there are any, so older archives
/// and older apps (which refuse a path they do not know) are unaffected otherwise.
const CLOCKS: &str = "field_clocks";

/// The bytes of files, as base64. Stored without compression: photos do not shrink, and an
/// empty-looking file would shrink so well that the ratio check refuses the whole backup.
const CHUNKS: &str = "attachment_chunks";

/// Bounds for one archive. Files are its largest part: a profile keeps at most 120 MB, a third
/// more as base64.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub max_entries: usize,
    pub max_entry_bytes: u64,
    pub max_total_bytes: u64,
    /// Uncompressed:compressed, checked for entries above `ratio_floor_bytes` (zip bomb).
    pub max_ratio: u64,
    pub ratio_floor_bytes: u64,
    pub max_rows: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            max_entries: TABLES.len() + 1,
            max_entry_bytes: 256 << 20,
            max_total_bytes: 512 << 20,
            max_ratio: 100,
            ratio_floor_bytes: 64 << 10,
            max_rows: 1_000_000,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileEntry {
    sha256: String,
    rows: usize,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    format_version: i64,
    schema_version: i64,
    exported_at_utc: i64,
    app_version: String,
    files: BTreeMap<String, FileEntry>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ImportReport {
    /// Rows restored per table.
    pub rows: BTreeMap<String, usize>,
    pub exported_at_utc: i64,
    pub app_version: String,
}

fn invalid(msg: impl Into<String>) -> DbError {
    DbError::InvalidBackup(msg.into())
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Writes the archive from `conn`. The caller holds a read transaction so all tables come
/// from one snapshot.
pub fn export(
    conn: &Connection,
    schema_version: i64,
    app_version: &str,
    now_ms: i64,
    clocks: bool,
) -> Result<Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let zip_err = |e: zip::result::ZipError| DbError::Io(std::io::Error::other(e));

    for table in TABLES {
        if *table == CLOCKS && !clocks {
            continue;
        }
        // The clocks table has no rowid.
        let order = if *table == CLOCKS {
            "entity_type, entity_id, field"
        } else {
            "rowid"
        };
        let mut stmt = conn.prepare(&format!("SELECT * FROM \"{table}\" ORDER BY {order}"))?;
        let names: Vec<String> = stmt.column_names().map(str::to_owned).collect();
        let mut rows = stmt.query([])?;
        let mut body = Vec::new();
        let mut count = 0;
        while let Some(row) = rows.next()? {
            let mut obj = Map::with_capacity(names.len());
            for (i, name) in names.iter().enumerate() {
                obj.insert(name.clone(), to_json(row.get_ref(i)?));
            }
            serde_json::to_writer(&mut body, &obj).map_err(|e| invalid(e.to_string()))?;
            body.push(b'\n');
            count += 1;
        }
        if *table == CLOCKS && count == 0 {
            continue;
        }
        let path = format!("data/{table}.jsonl");
        files.insert(
            path.clone(),
            FileEntry {
                sha256: sha256_hex(&body),
                rows: count,
            },
        );
        let method = if *table == CHUNKS {
            opts.compression_method(CompressionMethod::Stored)
        } else {
            opts
        };
        zip.start_file(path, method).map_err(zip_err)?;
        zip.write_all(&body)?;
    }

    let manifest = Manifest {
        format_version: FORMAT_VERSION,
        schema_version,
        exported_at_utc: now_ms,
        app_version: app_version.to_owned(),
        files,
    };
    zip.start_file("manifest.json", opts).map_err(zip_err)?;
    zip.write_all(&serde_json::to_vec_pretty(&manifest).map_err(|e| invalid(e.to_string()))?)?;
    Ok(zip.finish().map_err(zip_err)?.into_inner())
}

struct Validated {
    manifest: Manifest,
    data: BTreeMap<String, Vec<u8>>,
}

fn allowed_path(name: &str) -> bool {
    name == "manifest.json"
        || name
            .strip_prefix("data/")
            .and_then(|n| n.strip_suffix(".jsonl"))
            .is_some_and(|t| TABLES.contains(&t))
}

/// The archive-level rules: exact paths, no links or folders, bounded sizes, checksums.
fn read_archive(bytes: &[u8], limits: &Limits) -> Result<Validated> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| invalid(e.to_string()))?;
    if zip.len() > limits.max_entries {
        return Err(invalid("too many entries"));
    }
    let mut total = 0u64;
    let mut entries = BTreeMap::new();
    for i in 0..zip.len() {
        let mut file = zip.by_index(i).map_err(|e| invalid(e.to_string()))?;
        let name = file
            .name()
            .map_err(|e| invalid(e.to_string()))?
            .into_owned();
        if !allowed_path(&name) {
            return Err(invalid(format!("unexpected path {name:?}")));
        }
        if file.is_dir() || file.is_symlink() || file.encrypted() {
            return Err(invalid(format!("{name:?} is not a plain file")));
        }
        let declared = file.size();
        if declared > limits.max_entry_bytes {
            return Err(invalid(format!("{name:?} is too large")));
        }
        // Never trust the declared size: read at most one byte past the limit.
        let mut body = Vec::new();
        (&mut file)
            .take(limits.max_entry_bytes + 1)
            .read_to_end(&mut body)
            .map_err(|e| invalid(e.to_string()))?;
        let actual = body.len() as u64;
        if actual > limits.max_entry_bytes || actual != declared {
            return Err(invalid(format!("{name:?} size does not match")));
        }
        if actual > limits.ratio_floor_bytes
            && actual / file.compressed_size().max(1) > limits.max_ratio
        {
            return Err(invalid(format!("{name:?} compresses suspiciously well")));
        }
        total += actual;
        if total > limits.max_total_bytes {
            return Err(invalid("archive is too large"));
        }
        if entries.insert(name.clone(), body).is_some() {
            return Err(invalid(format!("duplicate entry {name:?}")));
        }
    }

    let manifest_bytes = entries
        .remove("manifest.json")
        .ok_or_else(|| invalid("missing manifest.json"))?;
    let manifest: Manifest =
        serde_json::from_slice(&manifest_bytes).map_err(|e| invalid(format!("manifest: {e}")))?;
    if manifest.format_version != FORMAT_VERSION {
        return Err(invalid(format!(
            "unsupported format version {}",
            manifest.format_version
        )));
    }
    let listed: BTreeSet<&String> = manifest.files.keys().collect();
    let present: BTreeSet<&String> = entries.keys().collect();
    if listed != present {
        return Err(invalid("manifest and archive list different files"));
    }
    for (path, body) in &entries {
        if manifest.files[path].sha256 != sha256_hex(body) {
            return Err(invalid(format!("{path:?} checksum mismatch")));
        }
    }
    Ok(Validated {
        manifest,
        data: entries,
    })
}

fn apply_migration(conn: &Connection, m: &Migration, now_ms: i64) -> Result<()> {
    conn.execute_batch(m.sql)?;
    conn.execute(
        "INSERT INTO schema_migrations (version, name, checksum, applied_at_utc) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![m.version, m.name, checksum(m.sql), now_ms],
    )?;
    Ok(())
}

/// "<13 digits>-<4 hex>-<device id>", the order-preserving HLC text (§4.1).
fn valid_hlc(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() > 19
        && b.len() <= 19 + 64
        && b[..13].iter().all(u8::is_ascii_digit)
        && b[13] == b'-'
        && b[14..18]
            .iter()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
        && b[18] == b'-'
        && b[19..]
            .iter()
            .all(|c| c.is_ascii_digit() || c.is_ascii_lowercase() || *c == b'-')
}

fn table_columns(conn: &Connection, table: &str) -> Result<BTreeSet<String>> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info(\"{table}\")"))?;
    let cols = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(cols)
}

/// Builds the restored database in memory and checks it completely. Returns it for the
/// caller to copy over the live database.
fn build_restored(
    v: &Validated,
    migrations: &[Migration],
    live: &Connection,
    limits: &Limits,
    now_ms: i64,
) -> Result<(Connection, BTreeMap<String, usize>)> {
    let known_max = migrations.iter().map(|m| m.version).max().unwrap_or(0);
    let version = v.manifest.schema_version;
    if version < 1 || version > known_max {
        return Err(invalid(format!(
            "backup schema {version} is not supported by this app (knows up to {known_max})"
        )));
    }
    let mut sorted: Vec<&Migration> = migrations.iter().collect();
    sorted.sort_by_key(|m| m.version);

    let fresh = Connection::open_in_memory()?;
    // Same page size as the live file, so the backup API can copy into a WAL database.
    let page_size: i64 = live.query_row("PRAGMA page_size", [], |r| r.get(0))?;
    fresh.execute_batch(&format!(
        "PRAGMA page_size = {page_size}; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;"
    ))?;
    fresh.execute_batch(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at_utc INTEGER NOT NULL)",
    )?;

    fresh.execute_batch("BEGIN")?;
    let result = (|| -> Result<BTreeMap<String, usize>> {
        for m in sorted.iter().filter(|m| m.version <= version) {
            apply_migration(&fresh, m, now_ms)?;
        }
        // Rows may reference each other in any order inside one table; check at the end.
        fresh.execute_batch("PRAGMA defer_foreign_keys = ON")?;
        let mut counts = BTreeMap::new();
        let mut total_rows = 0usize;
        for table in TABLES {
            let Some(body) = v.data.get(&format!("data/{table}.jsonl")) else {
                continue;
            };
            let columns = table_columns(&fresh, table)?;
            let text = std::str::from_utf8(body).map_err(|_| invalid("data is not UTF-8"))?;
            let mut count = 0usize;
            for (line_no, line) in text.lines().enumerate() {
                if line.is_empty() {
                    continue;
                }
                total_rows += 1;
                if total_rows > limits.max_rows {
                    return Err(invalid("too many rows"));
                }
                let row: Map<String, Json> = serde_json::from_str(line)
                    .map_err(|e| invalid(format!("{table} line {}: {e}", line_no + 1)))?;
                let mut names = Vec::with_capacity(row.len());
                let mut values = Vec::with_capacity(row.len());
                for (k, val) in &row {
                    if !columns.contains(k) {
                        return Err(invalid(format!("{table} has no column {k:?}")));
                    }
                    if k == "hlc" && !val.as_str().is_some_and(valid_hlc) {
                        return Err(invalid(format!("{table} line {}: bad HLC", line_no + 1)));
                    }
                    names.push(format!("\"{k}\""));
                    values.push(to_sql_value(val).map_err(|_| {
                        invalid(format!(
                            "{table} line {}: {k} is not a plain value",
                            line_no + 1
                        ))
                    })?);
                }
                if names.is_empty() {
                    return Err(invalid(format!("{table} line {}: empty row", line_no + 1)));
                }
                let sql = format!(
                    "INSERT INTO \"{table}\" ({}) VALUES ({})",
                    names.join(", "),
                    vec!["?"; names.len()].join(", ")
                );
                fresh
                    .execute(&sql, params_from_iter(values.iter()))
                    .map_err(|e| invalid(format!("{table} line {}: {e}", line_no + 1)))?;
                count += 1;
            }
            if count != v.manifest.files[&format!("data/{table}.jsonl")].rows {
                return Err(invalid(format!(
                    "{table} row count does not match the manifest"
                )));
            }
            counts.insert((*table).to_owned(), count);
        }
        let broken: i64 =
            fresh.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })?;
        if broken > 0 {
            return Err(invalid(format!("{broken} rows point at missing parents")));
        }
        for m in sorted.iter().filter(|m| m.version > version) {
            apply_migration(&fresh, m, now_ms)?;
        }

        // Keep this device's identity; move its clock past every imported HLC (§9.2).
        let own: Option<(String, String, i64)> = live
            .query_row(
                "SELECT device_id, last_hlc, first_day_of_week FROM device_state WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        // A profile an import has just created was never opened by the app, so it has no
        // identity yet: it gets one here, in the app's form (8 random bytes, hex).
        let (device_id, last_hlc, first_day) = match own {
            Some(own) => own,
            None => {
                let id: String =
                    fresh.query_row("SELECT lower(hex(randomblob(8)))", [], |r| r.get(0))?;
                let clock = format!("{now_ms:013}-0000-{id}");
                (id, clock, 1)
            }
        };
        let newest: Option<String> = fresh.query_row(
            "SELECT max(h) FROM (SELECT max(hlc) AS h FROM settings UNION ALL SELECT max(hlc) FROM projects
             UNION ALL SELECT max(hlc) FROM milestones UNION ALL SELECT max(hlc) FROM tasks
             UNION ALL SELECT max(hlc) FROM subtasks UNION ALL SELECT max(hlc) FROM task_occurrences
             UNION ALL SELECT max(hlc) FROM reminders UNION ALL SELECT max(hlc) FROM xp_awards
             UNION ALL SELECT max(hlc) FROM notes UNION ALL SELECT max(hlc) FROM attachments
             UNION ALL SELECT max(hlc) FROM project_links)",
            [],
            |r| r.get(0),
        )?;
        let clock = match newest {
            // Keep our device id in the HLC: only the timestamp and counter move forward.
            Some(n) if n.as_str() > last_hlc.as_str() => format!("{}-{device_id}", &n[..18]),
            _ => last_hlc,
        };
        fresh.execute(
            "INSERT INTO device_state (id, device_id, last_hlc, first_day_of_week) VALUES (1, ?1, ?2, ?3)",
            rusqlite::params![device_id, clock, first_day],
        )?;
        // Derived state is recomputed, never imported (§9.2).
        fresh.execute(
            "INSERT INTO user_stats (id, total_xp, updated_at_utc)
             VALUES (1, (SELECT coalesce(sum(xp), 0) FROM xp_awards WHERE revoked = 0), ?1)",
            [now_ms],
        )?;
        Ok(counts)
    })();
    match result {
        Ok(counts) => {
            fresh.execute_batch("COMMIT")?;
            Ok((fresh, counts))
        }
        Err(e) => {
            let _ = fresh.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Validates the archive and builds the restored database; nothing live is touched.
pub(crate) fn prepare_import(
    bytes: &[u8],
    migrations: &[Migration],
    live: &Connection,
    limits: &Limits,
    now_ms: i64,
) -> Result<(Connection, ImportReport)> {
    let v = read_archive(bytes, limits)?;
    let (fresh, rows) = build_restored(&v, migrations, live, limits, now_ms)?;
    Ok((
        fresh,
        ImportReport {
            rows,
            exported_at_utc: v.manifest.exported_at_utc,
            app_version: v.manifest.app_version,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::valid_hlc;

    #[test]
    fn hlc_shape() {
        assert!(valid_hlc("1796819733543-00a1-3f9c2b7d"));
        assert!(!valid_hlc("1796819733543-00A1-3f9c2b7d"));
        assert!(!valid_hlc("179681973354-00a1-3f9c2b7d"));
        assert!(!valid_hlc("1796819733543-00a1-"));
        assert!(!valid_hlc("1796819733543-00a1-x'; DROP"));
    }
}
