use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use azu_db::{Db, DbError, DbOptions, Migration, ReadOnlyReason, migrations};
use serde_json::{Value, json};
use tempfile::TempDir;

const NOW: i64 = 1_765_270_800_000;

fn opts(dir: &TempDir) -> DbOptions {
    let mut o = DbOptions::new(dir.path().join("azu.sqlite"), dir.path().join("snapshots"));
    o.idle_timeout = Duration::from_millis(300);
    o.lock_wait = Duration::from_millis(1500);
    o
}

fn open(dir: &TempDir) -> Db {
    Db::open(&opts(dir), migrations::EMBEDDED, NOW).expect("open")
}

fn insert_project(db: &Db, id: &str, handle: Option<u64>) {
    db.exec(
        "INSERT INTO projects (id, title, start_date, status, created_at_utc, updated_at_utc, hlc) VALUES (?, 'P', '2026-12-01', 'active', 1, 1, 'h')",
        &[json!(id)],
        handle,
    )
    .expect("insert");
}

fn count_projects(db: &Db) -> i64 {
    db.query("SELECT COUNT(*) AS n FROM projects", &[], None)
        .unwrap()[0]["n"]
        .as_i64()
        .unwrap()
}

fn denied(r: Result<impl std::fmt::Debug, DbError>) -> bool {
    match r {
        Err(e) => e.code() == "denied",
        Ok(v) => panic!("expected denial, got {v:?}"),
    }
}

#[test]
fn applies_embedded_migrations_and_reads_back() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    assert!(db.read_only_reason().is_none());
    insert_project(&db, "p1", None);
    let rows = db
        .query(
            "SELECT id, end_date FROM projects WHERE id = ?",
            &[json!("p1")],
            None,
        )
        .unwrap();
    assert_eq!(rows[0]["id"], json!("p1"));
    assert_eq!(rows[0]["end_date"], Value::Null);
    // Reopen: nothing to apply, checksums verify.
    drop(db);
    let db = open(&dir);
    assert!(db.read_only_reason().is_none());
    assert_eq!(count_projects(&db), 1);
}

#[test]
fn foreign_keys_and_checks_are_on() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    let fk = db.query("PRAGMA foreign_keys", &[], None).unwrap();
    assert_eq!(fk[0]["foreign_keys"], json!(1));
    let err = db
        .exec(
            "INSERT INTO tasks (id, title, kind, horizon, project_id, start_date, end_date, status, created_at_utc, updated_at_utc, hlc) VALUES ('t', 'T', 'once', 'dated', 'missing', '2026-12-09', '2026-12-09', 'pending', 1, 1, 'h')",
            &[],
            None,
        )
        .unwrap_err();
    assert_eq!(err.code(), "constraint");
}

#[test]
fn authorizer_denies_escape_hatches() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    let other = dir.path().join("other.sqlite").display().to_string();
    assert!(denied(db.exec(
        &format!("ATTACH DATABASE '{other}' AS x"),
        &[],
        None
    )));
    assert!(denied(db.exec("DETACH DATABASE x", &[], None)));
    assert!(denied(db.exec(
        &format!("VACUUM INTO '{other}'"),
        &[],
        None
    )));
    assert!(denied(db.exec(
        "  /* sneaky */ -- comment\n vacuum",
        &[],
        None
    )));
    assert!(denied(db.exec("PRAGMA foreign_keys = OFF", &[], None)));
    assert!(denied(db.exec("PRAGMA writable_schema = 1", &[], None)));
    assert!(denied(db.query("PRAGMA journal_mode = DELETE", &[], None)));
    assert!(denied(db.query("PRAGMA database_list", &[], None))); // not on the read allow-list
    assert!(denied(db.exec("CREATE TABLE evil (x)", &[], None)));
    assert!(denied(db.exec("CREATE TEMP TABLE evil (x)", &[], None)));
    assert!(denied(db.exec(
        "CREATE INDEX evil ON projects(title)",
        &[],
        None
    )));
    assert!(denied(db.exec(
        "CREATE TRIGGER evil AFTER INSERT ON projects BEGIN DELETE FROM projects; END",
        &[],
        None
    )));
    assert!(denied(db.exec("CREATE VIEW evil AS SELECT 1", &[], None)));
    assert!(denied(db.exec("DROP TABLE projects", &[], None)));
    assert!(denied(db.exec(
        "ALTER TABLE projects ADD COLUMN x",
        &[],
        None
    )));
    assert!(denied(db.exec("BEGIN", &[], None)));
    assert!(denied(db.exec("COMMIT", &[], None)));
    assert!(denied(db.exec("SAVEPOINT s", &[], None)));
    // Not compiled in at all (no load_extension feature); denied by the authorizer if it were.
    assert!(
        db.query("SELECT load_extension('evil')", &[], None)
            .is_err()
    );
    // Schema survived all of it.
    assert_eq!(count_projects(&db), 0);
    // Ordinary reads of allowed pragmas still work.
    assert!(db.query("PRAGMA integrity_check", &[], None).is_ok());
}

/// The statements `applyRemoteChanges` (packages/storage-sqlite/src/sync.ts) needs from a
/// transaction. Its own tests run on node:sqlite, which has no authorizer.
#[test]
fn a_merge_of_remote_rows_runs_under_the_authorizer() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    let tx = db.tx_begin().unwrap();
    let h = Some(tx);
    db.exec("PRAGMA defer_foreign_keys = ON", &[], h).unwrap();
    let cols = db.query("PRAGMA table_info(\"projects\")", &[], h).unwrap();
    assert!(cols.iter().any(|c| c["name"] == json!("title")));
    insert_project(&db, "p1", h);
    // A row that breaks a CHECK fails alone: the merge catches it and carries on.
    let err = db
        .exec(
            "UPDATE projects SET status = 'nonsense' WHERE id = 'p1'",
            &[],
            h,
        )
        .unwrap_err();
    assert_eq!(err.code(), "constraint");
    let broken = db
        .query("SELECT count(*) AS n FROM pragma_foreign_key_check", &[], h)
        .unwrap();
    assert_eq!(broken[0]["n"], json!(0));
    db.tx_commit(tx).unwrap();
    assert_eq!(count_projects(&db), 1);
}

#[test]
fn only_the_needed_pragma_forms_are_opened() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    let tx = db.tx_begin().unwrap();
    let h = Some(tx);
    for sql in [
        "PRAGMA foreign_keys = OFF",
        "PRAGMA ignore_check_constraints = ON",
        "PRAGMA writable_schema = ON",
        "PRAGMA user_version = 99",
        "PRAGMA integrity_check = 1",
    ] {
        assert!(denied(db.exec(sql, &[], h)), "{sql}");
    }
    db.tx_rollback(tx).unwrap();
}

#[test]
fn rejects_multiple_statements() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    let r = db.exec(
        "INSERT INTO projects (id, title, start_date, status, created_at_utc, updated_at_utc, hlc) VALUES ('a','P','2026-12-01','active',1,1,'h'); DROP TABLE projects",
        &[],
        None,
    );
    // rusqlite prepares the tail to detect it; a denied tail fails first. Either way nothing runs.
    assert!(
        matches!(&r, Err(DbError::MultipleStatements))
            || r.as_ref().is_err_and(|e| e.code() == "denied")
    );
    assert!(matches!(
        db.query("SELECT 1; SELECT 2", &[], None),
        Err(DbError::MultipleStatements)
    ));
    assert_eq!(count_projects(&db), 0);
}

#[test]
fn rejects_non_scalar_params() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    assert!(matches!(
        db.query("SELECT ?", &[json!({"a": 1})], None),
        Err(DbError::InvalidParam(_))
    ));
}

#[test]
fn reads_without_a_handle_see_committed_data_and_never_wait() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    insert_project(&db, "committed", None);
    let h = db.tx_begin().unwrap();
    insert_project(&db, "pending", Some(h));
    let start = Instant::now();
    assert_eq!(count_projects(&db), 1); // the uncommitted row is invisible
    assert!(start.elapsed() < Duration::from_millis(100));
    let inside = db
        .query("SELECT COUNT(*) AS n FROM projects", &[], Some(h))
        .unwrap();
    assert_eq!(inside[0]["n"], json!(2));
    db.tx_commit(h).unwrap();
    assert_eq!(count_projects(&db), 2);
}

#[test]
fn a_second_writer_waits_for_the_open_transaction() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    let h = db.tx_begin().unwrap();
    insert_project(&db, "first", Some(h));
    let (tx, rx) = mpsc::channel();
    let db2 = db.clone();
    let waiter = thread::spawn(move || {
        let start = Instant::now();
        insert_project(&db2, "second", None);
        tx.send(start.elapsed()).unwrap();
    });
    thread::sleep(Duration::from_millis(150));
    assert!(
        rx.try_recv().is_err(),
        "second writer must still be waiting"
    );
    db.tx_commit(h).unwrap();
    let waited = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    waiter.join().unwrap();
    assert!(waited >= Duration::from_millis(100));
    assert_eq!(count_projects(&db), 2);
}

#[test]
fn a_writer_gives_up_when_the_lock_wait_expires() {
    let dir = TempDir::new().unwrap();
    let mut o = opts(&dir);
    o.idle_timeout = Duration::from_secs(30);
    o.lock_wait = Duration::from_millis(200);
    let db = Db::open(&o, migrations::EMBEDDED, NOW).unwrap();
    let _h = db.tx_begin().unwrap();
    assert!(matches!(
        db.exec("DELETE FROM projects", &[], None),
        Err(DbError::Busy)
    ));
}

#[test]
fn an_idle_transaction_rolls_back_and_its_handle_dies() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    let h = db.tx_begin().unwrap();
    insert_project(&db, "abandoned", Some(h));
    thread::sleep(Duration::from_millis(400));
    db.reap_idle();
    assert!(matches!(
        db.exec("DELETE FROM projects", &[], Some(h)),
        Err(DbError::UnknownHandle)
    ));
    assert!(matches!(db.tx_commit(h), Err(DbError::UnknownHandle)));
    assert_eq!(count_projects(&db), 0);
    insert_project(&db, "next", None); // the lock is free again
}

#[test]
fn rollback_discards_and_a_wrong_handle_is_rejected() {
    let dir = TempDir::new().unwrap();
    let db = open(&dir);
    let h = db.tx_begin().unwrap();
    insert_project(&db, "gone", Some(h));
    assert!(matches!(
        db.exec("DELETE FROM projects", &[], Some(h + 1)),
        Err(DbError::UnknownHandle)
    ));
    db.tx_rollback(h).unwrap();
    assert_eq!(count_projects(&db), 0);
}

/// The version right after the last real migration.
fn next_version() -> i64 {
    migrations::EMBEDDED
        .iter()
        .map(|m| m.version)
        .max()
        .unwrap_or(0)
        + 1
}

static BROKEN: &str = "CREATE TABLE half_done (x INTEGER); INSERT INTO no_such_table VALUES (1);";

#[test]
fn a_failed_migration_leaves_the_database_unchanged_with_a_snapshot_and_read_only() {
    let dir = TempDir::new().unwrap();
    {
        let db = open(&dir);
        insert_project(&db, "keep", None);
    }
    let mut with_broken: Vec<Migration> = migrations::EMBEDDED.to_vec();
    let next = next_version();
    with_broken.push(Migration {
        version: next,
        name: "broken",
        sql: BROKEN,
    });
    let db = Db::open(&opts(&dir), &with_broken, NOW).unwrap();
    assert!(matches!(
        db.read_only_reason(),
        Some(ReadOnlyReason::MigrationFailed { version, .. }) if *version == next
    ));
    // Unchanged: the data is there and the half-made table is not.
    assert_eq!(count_projects(&db), 1);
    let half = db
        .query(
            "SELECT name FROM sqlite_master WHERE name = 'half_done'",
            &[],
            None,
        )
        .unwrap();
    assert!(half.is_empty());
    let version = db
        .query("SELECT MAX(version) AS v FROM schema_migrations", &[], None)
        .unwrap();
    assert_eq!(version[0]["v"], json!(next - 1));
    // Snapshot present.
    assert!(
        dir.path()
            .join("snapshots")
            .join(format!("pre-{next:03}.sqlite"))
            .exists()
    );
    // Read-only: writes are refused, reads still work.
    assert!(matches!(
        db.exec("DELETE FROM projects", &[], None),
        Err(DbError::ReadOnly(_))
    ));
    assert!(matches!(db.tx_begin(), Err(DbError::ReadOnly(_))));
}

#[test]
fn a_newer_or_changed_schema_opens_read_only() {
    let dir = TempDir::new().unwrap();
    let mut future: Vec<Migration> = migrations::EMBEDDED.to_vec();
    let next = next_version();
    future.push(Migration {
        version: next,
        name: "future",
        sql: "CREATE TABLE future_t (x)",
    });
    drop(Db::open(&opts(&dir), &future, NOW).unwrap());
    // An older app opens it.
    let db = open(&dir);
    assert_eq!(
        db.read_only_reason(),
        Some(&ReadOnlyReason::NewerSchema { db_version: next })
    );

    let dir2 = TempDir::new().unwrap();
    drop(open(&dir2));
    let edited: Vec<Migration> = migrations::EMBEDDED
        .iter()
        .map(|m| Migration {
            sql: Box::leak(format!("{}\n-- edited", m.sql).into_boxed_str()),
            ..*m
        })
        .collect();
    let db2 = Db::open(&opts(&dir2), &edited, NOW).unwrap();
    assert_eq!(
        db2.read_only_reason(),
        Some(&ReadOnlyReason::ChecksumMismatch { version: 1 })
    );
}

#[test]
fn checksums_match_the_typescript_runner() {
    // Both sides hash the LF-normalised file (packages/storage-sqlite/src/migrate.ts).
    assert_eq!(migrations::checksum("a\r\nb"), migrations::checksum("a\nb"));
    assert_eq!(
        migrations::checksum("abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}
