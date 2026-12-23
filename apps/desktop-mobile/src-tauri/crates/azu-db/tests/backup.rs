//! `.azubackup` round trip and the hostile-archive set (PHASE1_PLAN.md M6 DoD).

use std::io::{Cursor, Read, Write};

use azu_db::{Db, DbOptions, Limits, migrations};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const NOW: i64 = 1_765_270_800_000;
const HLC_A: &str = "1765270800000-0001-deviceaaaa";
const HLC_NEWER: &str = "1765270999999-0005-deviceaaaa";

struct Env {
    dir: TempDir,
    db: Db,
}

impl Env {
    fn new(device: &str) -> Env {
        let dir = TempDir::new().unwrap();
        let db = Db::open(
            &DbOptions::new(dir.path().join("azu.sqlite"), dir.path().join("snapshots")),
            migrations::EMBEDDED,
            NOW,
        )
        .unwrap();
        db.exec(
            "INSERT INTO device_state (id, device_id, last_hlc) VALUES (1, ?, ?)",
            &[json!(device), json!(format!("1765270000000-0000-{device}"))],
            None,
        )
        .unwrap();
        db.exec(
            "INSERT INTO user_stats (id, total_xp, updated_at_utc) VALUES (1, 999, 1)",
            &[],
            None,
        )
        .unwrap();
        Env { dir, db }
    }

    fn pre_restore_dir(&self) -> std::path::PathBuf {
        self.dir.path().join("backups")
    }

    fn import(&self, bytes: &[u8]) -> Result<azu_db::ImportReport, azu_db::DbError> {
        self.db.import_backup(
            bytes,
            "test",
            NOW + 1,
            &self.pre_restore_dir(),
            &Limits::default(),
        )
    }

    fn rows(&self, sql: &str) -> Vec<Map<String, Value>> {
        self.db.query(sql, &[], None).unwrap()
    }

    fn one(&self, sql: &str) -> Value {
        self.rows(sql)[0].values().next().unwrap().clone()
    }
}

fn seed(env: &Env) {
    let ex = |sql: &str, p: &[Value]| env.db.exec(sql, p, None).unwrap();
    ex(
        "INSERT INTO projects (id, title, start_date, status, created_at_utc, updated_at_utc, hlc) VALUES ('p1', 'Home', '2026-12-01', 'active', 1, 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO tasks (id, title, kind, horizon, project_id, start_date, end_date, start_time, status, created_at_utc, updated_at_utc, hlc)
         VALUES ('t1', 'Pay rent', 'once', 'dated', 'p1', '2026-12-10', '2026-12-10', '09:00', 'pending', 1, 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO tasks (id, title, kind, horizon, weekday_mask, status, created_at_utc, updated_at_utc, hlc)
         VALUES ('h1', 'Stretch', 'recurring', 'flexible', 127, 'active', 1, 1, ?)",
        &[json!(HLC_NEWER)],
    );
    ex(
        "INSERT INTO subtasks (id, task_id, text, is_done, sort_key, created_at_utc, updated_at_utc, hlc) VALUES ('s1', 't1', 'Transfer', 1, 'a', 1, 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO task_occurrences (id, task_id, occurrence_date, state, completed_at_utc, created_at_utc, updated_at_utc, hlc) VALUES ('o1', 'h1', '2026-12-09', 'done', 5, 5, 5, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO reminders (id, target_type, target_id, delivery, trigger_mode, offset_minutes, created_at_utc, updated_at_utc, hlc) VALUES ('r1', 'task', 't1', 'alarm', 'minutes_before', 30, 1, 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO xp_awards (source_key, event_type, award_date, xp, awarded_at_utc, revoked, hlc) VALUES ('task:x', 'task', '2026-12-09', 20, 5, 0, ?), ('task:y', 'task', '2026-12-09', 7, 5, 1, ?)",
        &[json!(HLC_A), json!(HLC_A)],
    );
    ex(
        "INSERT INTO settings (key, value_json, updated_at_utc, hlc) VALUES ('dayStartsAt', '\"04:00\"', 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO notes (id, title, body, kind, format, project_id, created_at_utc, updated_at_utc, hlc) VALUES ('n1', 'Days', '', 'diary', 'markdown', 'p1', 1, 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO notes (id, title, body, kind, format, book_id, page_date, created_at_utc, updated_at_utc, hlc) VALUES ('n2', '2026-12-09', '![](azu:f1)', 'page', 'markdown', 'n1', '2026-12-09', 1, 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO attachments (id, note_id, role, name, mime, size, chunk_count, created_at_utc, updated_at_utc, hlc) VALUES ('f1', 'n2', 'inline', 'a.png', 'image/png', 3, 1, 1, 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO attachment_chunks (id, attachment_id, seq, data, hlc) VALUES ('f1:0', 'f1', 0, 'AAAA', ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO project_links (id, project_id, title, url, created_at_utc, updated_at_utc, hlc) VALUES ('l1', 'p1', 'Plan', 'https://example.com', 1, 1, ?)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO sync_changelog (entity_type, entity_id, operation, changed_fields_json, hlc, origin_device_id, changed_at_utc) VALUES ('task', 't1', 'upsert', '[]', ?, 'deviceaaaa', 1)",
        &[json!(HLC_A)],
    );
    ex(
        "INSERT INTO reminder_firings (reminder_id, occurrence_key, state, fire_at_utc, updated_at_utc) VALUES ('r1', 'k', 'fired', 1, 1)",
        &[],
    );
}

const COMPARED: &[&str] = &[
    "settings",
    "projects",
    "tasks",
    "subtasks",
    "task_occurrences",
    "reminders",
    "xp_awards",
    "notes",
    "attachments",
    "attachment_chunks",
    "project_links",
    "sync_changelog",
];

fn dump(env: &Env) -> Vec<Vec<Map<String, Value>>> {
    COMPARED
        .iter()
        .map(|t| env.rows(&format!("SELECT * FROM {t} ORDER BY rowid")))
        .collect()
}

#[test]
fn round_trip_restores_everything_but_device_local_state() {
    let a = Env::new("deviceaaaa");
    seed(&a);
    let archive = a.db.export_backup("0.1.0", NOW).unwrap();

    let b = Env::new("devicebbbb");
    b.db.exec(
        "INSERT INTO projects (id, title, start_date, status, created_at_utc, updated_at_utc, hlc) VALUES ('old', 'Old', '2026-01-01', 'active', 1, 1, ?)",
        &[json!(HLC_A)],
        None,
    )
    .unwrap();
    let report = b.import(&archive).unwrap();
    assert_eq!(report.rows["tasks"], 2);
    assert_eq!(report.app_version, "0.1.0");

    assert_eq!(dump(&a), dump(&b));
    // Device-local: B keeps its id, its clock moves past the newest imported HLC.
    assert_eq!(
        b.one("SELECT device_id FROM device_state"),
        json!("devicebbbb")
    );
    assert_eq!(
        b.one("SELECT last_hlc FROM device_state"),
        json!("1765270999999-0005-devicebbbb")
    );
    assert_eq!(b.one("SELECT count(*) FROM reminder_firings"), json!(0));
    // Derived: recomputed from live awards, not copied.
    assert_eq!(b.one("SELECT total_xp FROM user_stats"), json!(20));
    // The data B had before is kept as a pre-restore backup, which itself imports.
    let saved: Vec<_> = std::fs::read_dir(b.pre_restore_dir()).unwrap().collect();
    assert_eq!(saved.len(), 1);
    let before = std::fs::read(saved[0].as_ref().unwrap().path()).unwrap();
    b.import(&before).unwrap();
    assert_eq!(b.one("SELECT id FROM projects"), json!("old"));
}

#[test]
fn the_archive_has_only_the_format_paths_and_valid_checksums() {
    let a = Env::new("deviceaaaa");
    seed(&a);
    let archive = a.db.export_backup("0.1.0", NOW).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(&archive)).unwrap();
    let mut names: Vec<String> = (0..zip.len())
        .map(|i| zip.by_index(i).unwrap().name().unwrap().into_owned())
        .collect();
    names.sort();
    assert!(names.contains(&"manifest.json".to_owned()));
    assert!(
        !names
            .iter()
            .any(|n| n.contains("device_state") || n.contains("firings"))
    );
    let mut manifest = String::new();
    zip.by_name("manifest.json")
        .unwrap()
        .read_to_string(&mut manifest)
        .unwrap();
    let m: Value = serde_json::from_str(&manifest).unwrap();
    assert_eq!(m["formatVersion"], json!(1));
    assert_eq!(
        m["schemaVersion"],
        json!(azu_db::migrations::EMBEDDED.len())
    );
    assert_eq!(m["files"]["data/tasks.jsonl"]["rows"], json!(2));
}

#[test]
fn a_read_only_database_can_still_be_exported() {
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("azu.sqlite");
    {
        let db = Db::open(
            &DbOptions::new(&path, dir.path().join("s")),
            migrations::EMBEDDED,
            NOW,
        )
        .unwrap();
        db.exec(
            "INSERT INTO projects (id, title, start_date, status, created_at_utc, updated_at_utc, hlc) VALUES ('p1', 'Home', '2026-12-01', 'active', 1, 1, ?)",
            &[json!(HLC_A)],
            None,
        )
        .unwrap();
    }
    // Opened by an older app: no migrations known past 0, so the schema is "newer".
    let changed = [migrations::Migration {
        version: 1,
        name: "initial",
        sql: "SELECT 1",
    }];
    let db = Db::open(&DbOptions::new(&path, dir.path().join("s")), &changed, NOW).unwrap();
    assert!(db.read_only_reason().is_some());
    assert!(!db.export_backup("0.1.0", NOW).unwrap().is_empty());
}

// ---- Hostile archives: each is rejected and the live data is untouched. ----

struct Entry<'a> {
    name: &'a str,
    body: Vec<u8>,
    method: CompressionMethod,
}

fn entry(name: &str, body: impl Into<Vec<u8>>) -> Entry<'_> {
    Entry {
        name,
        body: body.into(),
        method: CompressionMethod::Deflated,
    }
}

fn zip_of(entries: &[Entry<'_>]) -> Vec<u8> {
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    for e in entries {
        z.start_file(
            e.name,
            SimpleFileOptions::default().compression_method(e.method),
        )
        .unwrap();
        z.write_all(&e.body).unwrap();
    }
    z.finish().unwrap().into_inner()
}

/// A valid archive with one data file, whose manifest the caller can bend.
fn archive_with(table: &str, rows: &[Value], tweak: impl Fn(&mut Value)) -> Vec<u8> {
    let body: String = rows.iter().map(|r| format!("{r}\n")).collect();
    let path = format!("data/{table}.jsonl");
    let mut manifest = json!({
        "formatVersion": 1,
        "schemaVersion": 1,
        "exportedAtUtc": NOW,
        "appVersion": "0.1.0",
        "files": { &path: { "sha256": hex::encode(Sha256::digest(body.as_bytes())), "rows": rows.len() } }
    });
    tweak(&mut manifest);
    zip_of(&[
        entry(&path, body.into_bytes()),
        entry("manifest.json", manifest.to_string().into_bytes()),
    ])
}

fn project(id: &str) -> Value {
    json!({"id": id, "title": "P", "start_date": "2026-12-01", "status": "active",
           "created_at_utc": 1, "updated_at_utc": 1, "hlc": HLC_A})
}

fn assert_rejected(env: &Env, bytes: &[u8]) {
    let before = dump(env);
    let err = env.import(bytes).expect_err("hostile archive was accepted");
    assert_eq!(err.code(), "invalid_backup", "{err}");
    assert_eq!(dump(env), before);
    assert!(
        !env.pre_restore_dir().exists(),
        "pre-restore written for a rejected archive"
    );
}

#[test]
fn hostile_archives_are_rejected_with_nothing_applied() {
    let env = Env::new("devicebbbb");
    seed(&env);
    let good_manifest = |files: Value| {
        json!({"formatVersion": 1, "schemaVersion": 1, "exportedAtUtc": NOW, "appVersion": "x", "files": files})
            .to_string()
    };

    // zip-slip and unknown paths
    for name in [
        "../evil.jsonl",
        "/abs/data.jsonl",
        "data/../../x.jsonl",
        "data/device_state.jsonl",
        "vault/x",
        "notes.txt",
    ] {
        assert_rejected(
            &env,
            &zip_of(&[
                entry(name, "{}"),
                entry("manifest.json", good_manifest(json!({}))),
            ]),
        );
    }
    // a folder entry
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    z.add_directory("data/", SimpleFileOptions::default())
        .unwrap();
    z.start_file("manifest.json", SimpleFileOptions::default())
        .unwrap();
    z.write_all(good_manifest(json!({})).as_bytes()).unwrap();
    assert_rejected(&env, &z.finish().unwrap().into_inner());
    // a symlink entry
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    z.add_symlink(
        "data/tasks.jsonl",
        "/etc/passwd",
        SimpleFileOptions::default(),
    )
    .unwrap();
    z.start_file("manifest.json", SimpleFileOptions::default())
        .unwrap();
    z.write_all(good_manifest(json!({})).as_bytes()).unwrap();
    assert_rejected(&env, &z.finish().unwrap().into_inner());

    // zip bomb: 8 MiB of zeros compresses far past 100:1
    assert_rejected(
        &env,
        &zip_of(&[
            entry("data/tasks.jsonl", vec![b' '; 8 << 20]),
            entry("manifest.json", good_manifest(json!({}))),
        ]),
    );
    // not a zip at all, and no manifest
    assert_rejected(&env, b"PK\x03\x04 definitely not a zip");
    assert_rejected(&env, &zip_of(&[entry("data/projects.jsonl", "")]));

    // manifest problems
    assert_rejected(
        &env,
        &archive_with("projects", &[project("x")], |m| {
            m["formatVersion"] = json!(2)
        }),
    );
    assert_rejected(
        &env,
        &archive_with("projects", &[project("x")], |m| {
            m["schemaVersion"] = json!(99)
        }),
    );
    assert_rejected(
        &env,
        &archive_with("projects", &[project("x")], |m| {
            m["files"]["data/projects.jsonl"]["sha256"] = json!("00")
        }),
    );
    assert_rejected(
        &env,
        &archive_with("projects", &[project("x")], |m| {
            m["files"]["data/projects.jsonl"]["rows"] = json!(5)
        }),
    );
    assert_rejected(
        &env,
        &archive_with("projects", &[project("x")], |m| m["extra"] = json!(true)),
    );
    assert_rejected(
        &env,
        &archive_with("projects", &[project("x")], |m| {
            m["files"]["data/tasks.jsonl"] = json!({"sha256": "00", "rows": 0})
        }),
    );

    // bad rows
    let mut bad_status = project("x");
    bad_status["status"] = json!("bogus");
    assert_rejected(&env, &archive_with("projects", &[bad_status], |_| {}));
    let mut unknown_col = project("x");
    unknown_col["is_admin"] = json!(1);
    assert_rejected(&env, &archive_with("projects", &[unknown_col], |_| {}));
    let mut injected_col = project("x");
    injected_col["title\") VALUES (1); --"] = json!(1);
    assert_rejected(&env, &archive_with("projects", &[injected_col], |_| {}));
    let mut bad_hlc = project("x");
    bad_hlc["hlc"] = json!("h");
    assert_rejected(&env, &archive_with("projects", &[bad_hlc], |_| {}));
    let mut nested = project("x");
    nested["title"] = json!({"a": 1});
    assert_rejected(&env, &archive_with("projects", &[nested], |_| {}));
    assert_rejected(
        &env,
        &archive_with("projects", &[project("x"), project("x")], |_| {}),
    );
    // a subtask whose task is not in the archive
    let orphan = json!({"id": "s9", "task_id": "missing", "text": "x", "sort_key": "a",
                        "created_at_utc": 1, "updated_at_utc": 1, "hlc": HLC_A});
    assert_rejected(&env, &archive_with("subtasks", &[orphan], |_| {}));
    // a truncated line
    let body = "{\"id\": \"x\", \"title\"";
    let manifest = good_manifest(
        json!({"data/projects.jsonl": {"sha256": hex::encode(Sha256::digest(body)), "rows": 1}}),
    );
    assert_rejected(
        &env,
        &zip_of(&[
            entry("data/projects.jsonl", body),
            entry("manifest.json", manifest),
        ]),
    );
}

#[test]
fn stored_entries_are_measured_by_what_is_read() {
    // A stored (uncompressed) entry larger than the per-entry limit is refused.
    let env = Env::new("devicebbbb");
    let limits = Limits {
        max_entry_bytes: 1024,
        ..Limits::default()
    };
    let big = Entry {
        name: "data/projects.jsonl",
        body: vec![b'x'; 4096],
        method: CompressionMethod::Stored,
    };
    let bytes = zip_of(&[big, entry("manifest.json", "{}")]);
    let err = env
        .db
        .import_backup(&bytes, "t", NOW, &env.pre_restore_dir(), &limits)
        .unwrap_err();
    assert_eq!(err.code(), "invalid_backup");
}

/// "Import existing profile" restores into a database made moments earlier: the app has not
/// opened it yet, so it has no `device_state` row (DESIGN.md §9.3.1).
#[test]
fn a_copy_imports_into_a_brand_new_profile() {
    let source = Env::new("devicea");
    seed(&source);
    let bytes = source.db.export_backup("test", NOW).unwrap();

    let dir = TempDir::new().unwrap();
    let db = Db::open(
        &DbOptions::new(dir.path().join("azu.sqlite"), dir.path().join("snapshots")),
        migrations::EMBEDDED,
        NOW,
    )
    .unwrap();
    let report = db
        .import_backup(
            &bytes,
            "test",
            NOW + 1,
            &dir.path().join("backups"),
            &Limits::default(),
        )
        .unwrap();
    assert!(report.rows["tasks"] > 0);
    let state = db
        .query(
            "SELECT device_id, last_hlc, first_day_of_week FROM device_state",
            &[],
            None,
        )
        .unwrap();
    let id = state[0]["device_id"].as_str().unwrap();
    assert_eq!(id.len(), 16);
    assert!(id.bytes().all(|b| b.is_ascii_hexdigit()));
    // Its clock starts past every imported row, under its own id.
    let clock = state[0]["last_hlc"].as_str().unwrap();
    assert!(clock.ends_with(id));
    assert!(clock[..18] >= HLC_A[..18]);
}

#[test]
fn field_clocks_travel_unless_left_out_for_an_older_app() {
    let a = Env::new("deviceaaaa");
    seed(&a);
    let b = Env::new("devicebbbb");
    b.import(&a.db.export_backup("0.1.0", NOW).unwrap())
        .unwrap();
    assert_eq!(b.one("SELECT count(*) FROM field_clocks"), json!(0));

    a.db.exec(
        "INSERT INTO field_clocks (entity_type, entity_id, field, hlc) VALUES ('task', 't1', 'title', ?)",
        &[json!(HLC_A)],
        None,
    )
    .unwrap();
    b.import(&a.db.export_backup("0.1.0", NOW).unwrap())
        .unwrap();
    assert_eq!(b.one("SELECT field FROM field_clocks"), json!("title"));

    let older = a.db.export_backup_without_clocks("0.1.0", NOW).unwrap();
    let mut zip = ZipArchive::new(Cursor::new(&older)).unwrap();
    assert!(zip.by_name("data/field_clocks.jsonl").is_err());
}
