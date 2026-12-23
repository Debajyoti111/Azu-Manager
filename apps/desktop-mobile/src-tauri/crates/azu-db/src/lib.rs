//! Azu Manager's SQLite, as the webview sees it through IPC (DESIGN.md §5, §10.2):
//! one guarded write connection whose transactions are owned by Rust behind handles, and a
//! read-only connection for reads outside a transaction.

pub mod backup;
mod error;
mod guard;
pub mod migrations;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::types::{Value, ValueRef};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::{Map, Value as Json};

pub use backup::{ImportReport, Limits};
pub use error::{DbError, IpcError, ReadOnlyReason, Result};
use guard::{TrustFlag, harden};
pub use guard::{check_statement, first_keyword};
pub use migrations::Migration;

#[derive(Debug, Clone)]
pub struct DbOptions {
    pub path: PathBuf,
    pub snapshots_dir: PathBuf,
    /// A transaction idle for longer is rolled back and its handle rejected (AGENTS.md §4).
    pub idle_timeout: Duration,
    /// How long a call without the handle waits for an open transaction to end.
    pub lock_wait: Duration,
}

impl DbOptions {
    pub fn new(path: impl Into<PathBuf>, snapshots_dir: impl Into<PathBuf>) -> Self {
        DbOptions {
            path: path.into(),
            snapshots_dir: snapshots_dir.into(),
            idle_timeout: Duration::from_secs(5),
            lock_wait: Duration::from_secs(3),
        }
    }
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ExecResult {
    pub changes: usize,
    pub last_insert_rowid: i64,
}

struct OpenTx {
    handle: u64,
    last_used: Instant,
}

struct Writer {
    conn: Connection,
    tx: Option<OpenTx>,
    next_handle: u64,
}

struct Inner {
    writer: Mutex<Writer>,
    released: Condvar,
    reader: Mutex<Connection>,
    trust: TrustFlag,
    read_only: Option<ReadOnlyReason>,
    migrations: Vec<Migration>,
    idle_timeout: Duration,
    lock_wait: Duration,
}

#[derive(Clone)]
pub struct Db(Arc<Inner>);

pub(crate) fn to_sql_value(v: &Json) -> Result<Value> {
    Ok(match v {
        Json::Null => Value::Null,
        Json::Bool(b) => Value::Integer(i64::from(*b)),
        Json::Number(n) => match n.as_i64() {
            Some(i) => Value::Integer(i),
            None => Value::Real(
                n.as_f64()
                    .ok_or_else(|| DbError::InvalidParam("number out of range".into()))?,
            ),
        },
        Json::String(s) => Value::Text(s.clone()),
        Json::Array(_) | Json::Object(_) => {
            return Err(DbError::InvalidParam("only scalars can be bound".into()));
        }
    })
}

pub(crate) fn to_json(v: ValueRef<'_>) -> Json {
    match v {
        ValueRef::Null => Json::Null,
        ValueRef::Integer(i) => Json::from(i),
        ValueRef::Real(f) => Json::from(f),
        ValueRef::Text(t) => Json::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Json::Array(b.iter().map(|x| Json::from(*x)).collect()),
    }
}

fn bind(params: &[Json]) -> Result<Vec<Value>> {
    params.iter().map(to_sql_value).collect()
}

fn run_query(conn: &Connection, sql: &str, params: &[Json]) -> Result<Vec<Map<String, Json>>> {
    check_statement(sql)?;
    let mut stmt = conn.prepare(sql).map_err(|e| match e {
        rusqlite::Error::MultipleStatement => DbError::MultipleStatements,
        e => DbError::Sqlite(e),
    })?;
    let names: Vec<String> = stmt.column_names().map(str::to_owned).collect();
    let values = bind(params)?;
    let mut rows = stmt.query(rusqlite::params_from_iter(values.iter()))?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut obj = Map::with_capacity(names.len());
        for (i, name) in names.iter().enumerate() {
            // Later duplicates (e.g. t.* then an alias) must not hide the first column.
            obj.entry(name.clone())
                .or_insert_with(|| to_json(row.get_ref_unwrap(i)));
        }
        out.push(obj);
    }
    Ok(out)
}

fn run_exec(conn: &Connection, sql: &str, params: &[Json]) -> Result<ExecResult> {
    check_statement(sql)?;
    let mut stmt = conn.prepare(sql).map_err(|e| match e {
        rusqlite::Error::MultipleStatement => DbError::MultipleStatements,
        e => DbError::Sqlite(e),
    })?;
    let values = bind(params)?;
    let changes = stmt.execute(rusqlite::params_from_iter(values.iter()))?;
    Ok(ExecResult {
        changes,
        last_insert_rowid: conn.last_insert_rowid(),
    })
}

impl Db {
    /// Opens the database, applies embedded migrations (after a raw snapshot) and hardens both
    /// connections. Migration problems do not fail the open: the app starts read-only instead.
    pub fn open(opts: &DbOptions, migrations: &[Migration], now_ms: i64) -> Result<Db> {
        let trust = TrustFlag::default();
        let mut conn = Connection::open(&opts.path)?;
        harden(&mut conn, &trust, true)?;
        let read_only =
            trust.run(|| migrations::migrate(&conn, migrations, &opts.snapshots_dir, now_ms))?;

        let mut reader = Connection::open_with_flags(
            &opts.path,
            OpenFlags::SQLITE_OPEN_READ_ONLY
                | OpenFlags::SQLITE_OPEN_NO_MUTEX
                | OpenFlags::SQLITE_OPEN_URI,
        )?;
        harden(&mut reader, &trust, false)?;

        let db = Db(Arc::new(Inner {
            writer: Mutex::new(Writer {
                conn,
                tx: None,
                next_handle: 1,
            }),
            released: Condvar::new(),
            reader: Mutex::new(reader),
            trust,
            read_only,
            migrations: migrations.to_vec(),
            idle_timeout: opts.idle_timeout,
            lock_wait: opts.lock_wait,
        }));
        Ok(db)
    }

    /// Convenience for the app: the embedded migrations from packages/storage-sqlite.
    pub fn open_app(path: &Path, snapshots_dir: &Path, now_ms: i64) -> Result<Db> {
        Db::open(
            &DbOptions::new(path, snapshots_dir),
            migrations::EMBEDDED,
            now_ms,
        )
    }

    pub fn read_only_reason(&self) -> Option<&ReadOnlyReason> {
        self.0.read_only.as_ref()
    }

    /// Rolls back a transaction that has been idle too long. Called before every write-side
    /// call and by the background reaper.
    fn reap(&self, w: &mut Writer) {
        if let Some(tx) = &w.tx
            && tx.last_used.elapsed() > self.0.idle_timeout
        {
            let _ = self.0.trust.run(|| w.conn.execute_batch("ROLLBACK"));
            w.tx = None;
            self.0.released.notify_all();
        }
    }

    pub fn reap_idle(&self) {
        let mut w = self.0.writer.lock().unwrap_or_else(|p| p.into_inner());
        self.reap(&mut w);
    }

    /// Starts a thread that reaps idle transactions every second for the life of the process.
    pub fn spawn_reaper(&self) {
        let weak = Arc::downgrade(&self.0);
        thread::spawn(move || {
            while let Some(inner) = weak.upgrade() {
                Db(inner).reap_idle();
                thread::sleep(Duration::from_secs(1));
            }
        });
    }

    /// The writer, either inside the caller's transaction (handle) or once no transaction is open.
    fn writer(&self, handle: Option<u64>) -> Result<MutexGuard<'_, Writer>> {
        let mut w = self.0.writer.lock().unwrap_or_else(|p| p.into_inner());
        self.reap(&mut w);
        match handle {
            Some(h) => match &mut w.tx {
                Some(tx) if tx.handle == h => {
                    tx.last_used = Instant::now();
                    Ok(w)
                }
                _ => Err(DbError::UnknownHandle),
            },
            None => {
                let deadline = Instant::now() + self.0.lock_wait;
                while w.tx.is_some() {
                    let now = Instant::now();
                    if now >= deadline {
                        return Err(DbError::Busy);
                    }
                    let wait = (deadline - now).min(Duration::from_millis(250));
                    w = self
                        .0
                        .released
                        .wait_timeout(w, wait)
                        .unwrap_or_else(|p| p.into_inner())
                        .0;
                    self.reap(&mut w);
                }
                Ok(w)
            }
        }
    }

    fn ensure_writable(&self) -> Result<()> {
        match &self.0.read_only {
            Some(r) => Err(DbError::ReadOnly(r.clone())),
            None => Ok(()),
        }
    }

    /// `db_query`: without a handle it reads committed data on the read-only connection and
    /// never waits for a writer; with a handle it reads inside that transaction.
    pub fn query(
        &self,
        sql: &str,
        params: &[Json],
        handle: Option<u64>,
    ) -> Result<Vec<Map<String, Json>>> {
        match handle {
            None => {
                let r = self.0.reader.lock().unwrap_or_else(|p| p.into_inner());
                run_query(&r, sql, params)
            }
            Some(_) => {
                let w = self.writer(handle)?;
                run_query(&w.conn, sql, params)
            }
        }
    }

    /// `db_exec`: one statement, in the caller's transaction or on its own (autocommit).
    pub fn exec(&self, sql: &str, params: &[Json], handle: Option<u64>) -> Result<ExecResult> {
        self.ensure_writable()?;
        let w = self.writer(handle)?;
        run_exec(&w.conn, sql, params)
    }

    pub fn tx_begin(&self) -> Result<u64> {
        self.ensure_writable()?;
        let mut w = self.writer(None)?;
        self.0
            .trust
            .run(|| w.conn.execute_batch("BEGIN IMMEDIATE"))?;
        let handle = w.next_handle;
        w.next_handle += 1;
        w.tx = Some(OpenTx {
            handle,
            last_used: Instant::now(),
        });
        Ok(handle)
    }

    fn tx_end(&self, handle: u64, sql: &str) -> Result<()> {
        let mut w = self.writer(Some(handle))?;
        let result = self.0.trust.run(|| w.conn.execute_batch(sql));
        if result.is_err() {
            let _ = self.0.trust.run(|| w.conn.execute_batch("ROLLBACK"));
        }
        w.tx = None;
        self.0.released.notify_all();
        Ok(result?)
    }

    pub fn tx_commit(&self, handle: u64) -> Result<()> {
        self.tx_end(handle, "COMMIT")
    }

    pub fn tx_rollback(&self, handle: u64) -> Result<()> {
        self.tx_end(handle, "ROLLBACK")
    }

    /// `backup_export`: a `.azubackup` of committed data, from one read snapshot. Works on a
    /// read-only database too, since exporting is the way out of one (§5).
    pub fn export_backup(&self, app_version: &str, now_ms: i64) -> Result<Vec<u8>> {
        self.export(app_version, now_ms, true)
    }

    /// The same for a Wi-Fi copy to an app from before backups held field clocks.
    pub fn export_backup_without_clocks(&self, app_version: &str, now_ms: i64) -> Result<Vec<u8>> {
        self.export(app_version, now_ms, false)
    }

    fn export(&self, app_version: &str, now_ms: i64, clocks: bool) -> Result<Vec<u8>> {
        let r = self.0.reader.lock().unwrap_or_else(|p| p.into_inner());
        self.0.trust.run(|| -> Result<Vec<u8>> {
            r.execute_batch("BEGIN")?;
            let out = migrations::current_version(&r)
                .and_then(|v| backup::export(&r, v.unwrap_or(0), app_version, now_ms, clocks));
            let _ = r.execute_batch("COMMIT");
            out
        })
    }

    /// `backup_import` (Replace everything): validates the archive into a fresh database,
    /// saves a pre-restore backup of the current data to `pre_restore_dir` (keeping 3), then
    /// copies the fresh database over the live one with the backup API. Any failure before
    /// the copy leaves the live data untouched.
    pub fn import_backup(
        &self,
        bytes: &[u8],
        app_version: &str,
        now_ms: i64,
        pre_restore_dir: &Path,
        limits: &Limits,
    ) -> Result<ImportReport> {
        self.ensure_writable()?;
        let mut w = self.writer(None)?;
        let (fresh, report) = self
            .0
            .trust
            .run(|| backup::prepare_import(bytes, &self.0.migrations, &w.conn, limits, now_ms))?;

        let current = self.0.trust.run(|| -> Result<Vec<u8>> {
            w.conn.execute_batch("BEGIN")?;
            let out = migrations::current_version(&w.conn)
                .and_then(|v| backup::export(&w.conn, v.unwrap_or(0), app_version, now_ms, true));
            let _ = w.conn.execute_batch("COMMIT");
            out
        })?;
        fs::create_dir_all(pre_restore_dir)?;
        let target = pre_restore_dir.join(format!("pre-restore-{now_ms}.azubackup"));
        let tmp = target.with_extension("tmp");
        fs::write(&tmp, &current)?;
        fs::rename(&tmp, &target)?;
        keep_newest(pre_restore_dir, "pre-restore-", 3)?;

        self.0.trust.run(|| -> Result<()> {
            let backup = rusqlite::backup::Backup::new(&fresh, &mut w.conn)?;
            backup.run_to_completion(256, Duration::ZERO, None)?;
            Ok(())
        })?;
        Ok(report)
    }
}

/// Deletes all but the newest `keep` files whose names start with `prefix` (names sort by time).
fn keep_newest(dir: &Path, prefix: &str, keep: usize) -> Result<()> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(prefix) && n.ends_with(".azubackup"))
        })
        .collect();
    files.sort();
    while files.len() > keep {
        let _ = fs::remove_file(files.remove(0));
    }
    Ok(())
}
