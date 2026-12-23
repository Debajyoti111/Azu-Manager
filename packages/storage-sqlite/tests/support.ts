import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LogService, ProjectService } from '@azu/core';
import { FakeClock, SeededIds } from '@azu/core/testing';
import {
  ensureDeviceState,
  parseMigrationFileName,
  runMigrations,
  SqliteStore,
  type Migration,
  type MigrationTarget,
  type Row,
  type SqlRunner,
  type SqlValue,
  type SqliteExecutor,
} from '../src/index.js';

export const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'src', 'migrations');

export function loadMigrations(): Migration[] {
  return readdirSync(MIGRATIONS_DIR)
    .flatMap((file) => {
      const parsed = parseMigrationFileName(file);
      return parsed ? [{ ...parsed, sql: readFileSync(join(MIGRATIONS_DIR, file), 'utf8') }] : [];
    })
    .sort((a, b) => a.version - b.version);
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Same connection setup as the Rust side (§5), minus WAL for in-memory databases. */
export function openDb(path = ':memory:'): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF;');
  return db;
}

export function migrationTarget(db: DatabaseSync): MigrationTarget {
  return {
    execScript: (sql) => {
      db.exec(sql);
    },
    all: (sql, params = []) =>
      db.prepare(sql).all(...(params as SqlValue[])) as Record<string, SqlValue>[],
    run: (sql, params = []) => void db.prepare(sql).run(...(params as SqlValue[])),
  };
}

/** node:sqlite behind the same SqliteExecutor the Tauri adapter implements. */
export function nodeExecutor(db: DatabaseSync): SqliteExecutor {
  const runner: SqlRunner = {
    query: (sql, params = []) =>
      Promise.resolve(db.prepare(sql).all(...(params as SqlValue[])) as Row[]),
    exec: (sql, params = []) =>
      Promise.resolve({ changes: Number(db.prepare(sql).run(...(params as SqlValue[])).changes) }),
  };
  return {
    ...runner,
    async transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(runner);
        db.exec('COMMIT');
        return result;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

export const T0 = Date.parse('2026-12-09T09:00:00Z');

export async function freshStore(seed = 42) {
  const raw = openDb();
  const outcome = runMigrations(migrationTarget(raw), loadMigrations(), sha256, T0);
  if (outcome.kind !== 'ok') throw new Error(`migration failed: ${JSON.stringify(outcome)}`);
  const clock = new FakeClock(T0);
  const ids = new SeededIds(seed, clock);
  const db = nodeExecutor(raw);
  await ensureDeviceState(db, ids, clock);
  const store = new SqliteStore(db, clock);
  return {
    raw,
    db,
    clock,
    ids,
    store,
    projects: new ProjectService({ storage: store, clock, ids }),
    logs: new LogService({ storage: store, ids }),
  };
}
