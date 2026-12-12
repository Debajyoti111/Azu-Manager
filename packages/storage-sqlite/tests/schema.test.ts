import { describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { loadMigrations, migrationTarget, openDb, sha256, T0 } from './support.js';
import { runMigrations } from '../src/index.js';

type Values = Record<string, string | number | null>;

function migrated(): DatabaseSync {
  const db = openDb();
  const r = runMigrations(migrationTarget(db), loadMigrations(), sha256, T0);
  expect(r.kind).toBe('ok');
  return db;
}

function insert(db: DatabaseSync, table: string, row: Values): void {
  const cols = Object.keys(row);
  db.prepare(
    `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
  ).run(...cols.map((c) => row[c] ?? null));
}

const META = { created_at_utc: 1, updated_at_utc: 1, hlc: 'h' };
const PROJECT: Values = {
  id: 'p1',
  title: 'P',
  start_date: '2026-12-01',
  end_date: '2026-12-31',
  status: 'active',
  ...META,
};
const DATED: Values = {
  id: 't1',
  title: 'T',
  kind: 'once',
  horizon: 'dated',
  start_date: '2026-12-09',
  end_date: '2026-12-09',
  status: 'pending',
  ...META,
};
const HABIT: Values = {
  id: 't2',
  title: 'H',
  kind: 'recurring',
  horizon: 'intraday',
  weekday_mask: 42,
  start_time: '07:00',
  status: 'active',
  ...META,
};
const REMINDER: Values = {
  id: 'r1',
  target_type: 'task',
  target_id: 't1',
  delivery: 'notification',
  trigger_mode: 'at_start',
  ...META,
};

// Each case: [table, a valid base row, the change that must be rejected]
const BAD: [string, Values, Values][] = [
  ['projects', PROJECT, { title: '   ' }],
  ['projects', PROJECT, { title: 'x'.repeat(201) }],
  ['projects', PROJECT, { start_date: '2026-02-30' }],
  ['projects', PROJECT, { end_date: '2026-11-01' }],
  ['projects', PROJECT, { status: 'done' }],
  ['projects', PROJECT, { custom_field_schema_json: '{bad' }],
  ['projects', PROJECT, { description: 'x'.repeat(20_001) }],
  ['tasks', DATED, { title: '' }],
  ['tasks', DATED, { kind: 'sometimes' }],
  ['tasks', DATED, { horizon: 'weekly' }],
  ['tasks', DATED, { end_date: '2026-12-10' }], // dated: start = end
  ['tasks', DATED, { start_date: '2026-13-01', end_date: '2026-13-01' }],
  ['tasks', DATED, { end_time: '09:00' }], // end time without start time
  ['tasks', DATED, { start_time: '10:00', end_time: '09:00' }],
  ['tasks', DATED, { start_time: '9:00' }],
  ['tasks', DATED, { weekday_mask: 3 }],
  ['tasks', DATED, { status: 'active' }],
  ['tasks', DATED, { status: 'completed' }], // completed needs completed_at_utc
  ['tasks', DATED, { completed_at_utc: 5 }], // and only completed has it
  ['tasks', DATED, { effort: 4 }],
  ['tasks', DATED, { due_time: '17:00' }], // due time is long_term only
  ['tasks', DATED, { milestone_id: 'm1' }], // milestone needs a project
  ['tasks', DATED, { project_id: 'nope' }], // FK
  ['tasks', HABIT, { weekday_mask: 0 }],
  ['tasks', HABIT, { weekday_mask: 128 }],
  ['tasks', HABIT, { start_time: null }], // timed habit needs a start
  ['tasks', HABIT, { status: 'pending' }],
  ['tasks', { ...HABIT, horizon: 'flexible', start_time: null }, { start_time: '07:00' }],
  ['tasks', { ...DATED, horizon: 'long_term', end_date: '2026-12-12' }, { end_date: null }],
  ['tasks', { ...DATED, horizon: 'long_term', end_date: '2026-12-12' }, { end_date: '2026-12-01' }],
  ['tasks', { ...DATED, horizon: 'long_term', end_date: '2026-12-12' }, { due_time: '25:00' }],
  [
    'tasks',
    { ...DATED, horizon: 'unscheduled', start_date: null, end_date: null },
    { start_date: '2026-12-09' },
  ],
  ['subtasks', { id: 's1', task_id: 't1', text: 'x', sort_key: 'a', ...META }, { text: ' ' }],
  ['subtasks', { id: 's1', task_id: 't1', text: 'x', sort_key: 'a', ...META }, { is_done: 2 }],
  [
    'subtasks',
    { id: 's1', task_id: 't1', text: 'x', sort_key: 'a', ...META },
    { task_id: 'missing' },
  ],
  [
    'task_occurrences',
    {
      id: 'o1',
      task_id: 't2',
      occurrence_date: '2026-12-09',
      state: 'done',
      completed_at_utc: 1,
      ...META,
    },
    { state: 'maybe' },
  ],
  [
    'task_occurrences',
    {
      id: 'o1',
      task_id: 't2',
      occurrence_date: '2026-12-09',
      state: 'done',
      completed_at_utc: 1,
      ...META,
    },
    { occurrence_date: '2026-12-32' },
  ],
  [
    'xp_awards',
    {
      source_key: 'k',
      event_type: 'task',
      award_date: '2026-12-09',
      xp: 5,
      awarded_at_utc: 1,
      hlc: 'h',
    },
    { xp: -1 },
  ],
  [
    'xp_awards',
    {
      source_key: 'k',
      event_type: 'task',
      award_date: '2026-12-09',
      xp: 5,
      awarded_at_utc: 1,
      hlc: 'h',
    },
    { revoked: 2 },
  ],
  [
    'sync_changelog',
    {
      entity_type: 'task',
      entity_id: 'x',
      operation: 'upsert',
      changed_fields_json: '{}',
      hlc: 'h',
      origin_device_id: 'd',
      changed_at_utc: 1,
    },
    { operation: 'merge' },
  ],
  [
    'sync_changelog',
    {
      entity_type: 'task',
      entity_id: 'x',
      operation: 'upsert',
      changed_fields_json: '{}',
      hlc: 'h',
      origin_device_id: 'd',
      changed_at_utc: 1,
    },
    { changed_fields_json: 'nope' },
  ],
  ['reminders', REMINDER, { delivery: 'email' }],
  ['reminders', REMINDER, { trigger_mode: 'minutes_before' }], // needs offset
  ['reminders', REMINDER, { offset_minutes: 5 }], // offset only with minutes_before
  [
    'reminders',
    { ...REMINDER, trigger_mode: 'minutes_before', offset_minutes: 5 },
    { offset_minutes: 10_081 },
  ],
  ['reminders', REMINDER, { trigger_mode: 'custom_time' }], // needs custom_time
  [
    'reminders',
    { ...REMINDER, trigger_mode: 'custom_time', custom_time: '09:00' },
    { custom_date: '2026-02-30' },
  ],
  ['reminders', REMINDER, { custom_date: '2026-12-09' }], // date only with custom_time
  ['reminders', REMINDER, { snooze_minutes: 0 }],
  ['reminders', REMINDER, { enabled: 3 }],
  [
    'reminder_firings',
    {
      reminder_id: 'r1',
      occurrence_key: 'k',
      state: 'scheduled',
      fire_at_utc: 1,
      updated_at_utc: 1,
    },
    { state: 'lost' },
  ],
  ['device_state', { id: 1, device_id: 'd', last_hlc: 'h' }, { id: 2 }],
  ['device_state', { id: 1, device_id: 'd', last_hlc: 'h' }, { first_day_of_week: 7 }],
  ['user_stats', { id: 1, updated_at_utc: 1 }, { id: 2 }],
  [
    'settings',
    { key: 'dayStartsAt', value_json: '"03:00"', updated_at_utc: 1, hlc: 'h' },
    { value_json: '03:00' },
  ],
  [
    'milestones',
    {
      id: 'm1',
      project_id: 'p1',
      short_name: 'M',
      start_date: '2026-12-01',
      end_date: '2026-12-05',
      sort_key: 'a',
      ...META,
    },
    { short_name: 'x'.repeat(33) },
  ],
];

describe('001_initial CHECK constraints', () => {
  it('accepts every valid base row', () => {
    const db = migrated();
    insert(db, 'projects', PROJECT);
    insert(db, 'tasks', DATED);
    insert(db, 'tasks', HABIT);
    insert(db, 'reminders', REMINDER);
  });

  it.each(
    BAD.map(
      ([table, base, change], i) => [i, table, JSON.stringify(change), base, change] as const,
    ),
  )('#%i %s rejects %s', (_i, table, _label, base, change) => {
    const db = migrated();
    insert(db, 'projects', PROJECT);
    insert(db, 'tasks', DATED);
    insert(db, 'tasks', HABIT);
    // Seeded projects/tasks share ids with the bases, so new rows of those tables get a fresh id.
    const fresh = table === 'projects' || table === 'tasks' ? { id: 'new' } : {};
    expect(() => {
      insert(db, table, { ...base, ...fresh, ...change });
    }).toThrow(/constraint failed|FOREIGN KEY/);
  });

  it('enforces the task/milestone same-project composite key', () => {
    const db = migrated();
    insert(db, 'projects', PROJECT);
    insert(db, 'projects', { ...PROJECT, id: 'p2' });
    insert(db, 'milestones', {
      id: 'm1',
      project_id: 'p1',
      short_name: 'M',
      start_date: '2026-12-01',
      end_date: '2026-12-05',
      sort_key: 'a',
      ...META,
    });
    expect(() => {
      insert(db, 'tasks', { ...DATED, id: 'tm', project_id: 'p2', milestone_id: 'm1' });
    }).toThrow(/FOREIGN KEY/);
    insert(db, 'tasks', { ...DATED, id: 'tm', project_id: 'p1', milestone_id: 'm1' });
  });
});

describe('TypeScript migration runner', () => {
  it('is idempotent and records checksums', () => {
    const db = openDb();
    const migrations = loadMigrations();
    expect(runMigrations(migrationTarget(db), migrations, sha256, T0)).toEqual({
      kind: 'ok',
      applied: migrations.map((m) => m.version),
    });
    expect(runMigrations(migrationTarget(db), migrations, sha256, T0)).toEqual({
      kind: 'ok',
      applied: [],
    });
  });
  it('blocks on a changed migration file', () => {
    const db = openDb();
    const migrations = loadMigrations();
    runMigrations(migrationTarget(db), migrations, sha256, T0);
    const edited = migrations.map((m) => ({ ...m, sql: m.sql + '\n-- edited' }));
    expect(runMigrations(migrationTarget(db), edited, sha256, T0)).toEqual({
      kind: 'checksum_mismatch',
      version: 1,
    });
  });
  it('treats CRLF and LF checkouts as the same file', () => {
    const db = openDb();
    const migrations = loadMigrations();
    runMigrations(migrationTarget(db), migrations, sha256, T0);
    const crlf = migrations.map((m) => ({ ...m, sql: m.sql.replace(/\n/g, '\r\n') }));
    expect(runMigrations(migrationTarget(db), crlf, sha256, T0).kind).toBe('ok');
  });
  it('reports a newer schema instead of touching it', () => {
    const db = openDb();
    runMigrations(migrationTarget(db), loadMigrations(), sha256, T0);
    db.prepare('INSERT INTO schema_migrations VALUES (99, ?, ?, ?)').run('future', 'x', 1);
    expect(runMigrations(migrationTarget(db), loadMigrations(), sha256, T0)).toEqual({
      kind: 'newer_schema',
      dbVersion: 99,
    });
  });
  it('rolls back a migration that fails part-way', () => {
    const db = openDb();
    const real = loadMigrations();
    const last = real[real.length - 1]?.version ?? 0;
    const migrations = [
      ...real,
      {
        version: last + 1,
        name: 'broken',
        sql: 'CREATE TABLE half (x INTEGER); INSERT INTO nowhere VALUES (1);',
      },
    ];
    const r = runMigrations(migrationTarget(db), migrations, sha256, T0);
    expect(r).toMatchObject({ kind: 'failed', version: last + 1 });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").all()).toEqual([]);
    expect(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()).toEqual({
      v: last,
    });
  });
});
