import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FakeClock, SeededIds } from '@azu/core/testing';
import {
  ensureDeviceState,
  loadAttachmentChunks,
  parseMigrationFileName,
  runMigrations,
  type Row,
  type SqlRunner,
  type SqlValue,
  type SqliteExecutor,
} from '@azu/storage-sqlite';
import { parseWallTime, unwrap, type Attachment } from '@azu/core';
import {
  createAzuApi,
  createPlusFromPhone,
  memoryPrefs,
  type AgentNative,
  type CloudWire,
  type Plus,
} from '@azu/app-shell';

const MIGRATIONS = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'packages',
  'storage-sqlite',
  'src',
  'migrations',
);

/** A store version for Windows, for someone who has not brought Plus from a phone. */
export function freeWindows(): Plus {
  const none = () => Promise.resolve({ play: null, test: null });
  const nothing = () => Promise.resolve();
  return createPlusFromPhone({
    account: {
      status: () => Promise.resolve({ available: true, account: null }),
      connect: none,
      read: none,
      write: nothing,
      forget: nothing,
      cancel: nothing,
    },
    licenseKey: 'a key',
    prefs: memoryPrefs(),
    nowUtc: () => Date.parse('2026-12-09T09:00:00Z'),
  });
}

/** The stored bytes of a file, or null while parts of it are missing. */
export async function storedBytes(
  db: SqliteExecutor,
  file: Attachment,
): Promise<Uint8Array | null> {
  const parts = await loadAttachmentChunks(db, file.id, file.chunkCount);
  return parts && new Uint8Array(Buffer.concat(parts.map((c) => Buffer.from(c, 'base64'))));
}

/** The real api on an in-memory node:sqlite database, as the Rust side would serve it. */
export async function testApi(
  nowUtc = Date.parse('2026-12-09T09:00:00Z'),
  {
    onboarded = true,
    seed = 7,
    plus,
    agents,
    cloud,
  }: {
    onboarded?: boolean;
    seed?: number;
    plus?: Plus;
    agents?: AgentNative;
    cloud?: CloudWire;
  } = {},
) {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const migrations = readdirSync(MIGRATIONS).flatMap((f) => {
    const p = parseMigrationFileName(f);
    return p ? [{ ...p, sql: readFileSync(join(MIGRATIONS, f), 'utf8') }] : [];
  });
  const outcome = runMigrations(
    {
      execScript: (sql) => {
        raw.exec(sql);
      },
      all: (sql, params = []) =>
        raw.prepare(sql).all(...(params as SqlValue[])) as Record<string, SqlValue>[],
      run: (sql, params = []) => void raw.prepare(sql).run(...(params as SqlValue[])),
    },
    migrations,
    (t) => createHash('sha256').update(t).digest('hex'),
    nowUtc,
  );
  if (outcome.kind !== 'ok') throw new Error(JSON.stringify(outcome));
  const runner: SqlRunner = {
    query: (sql, params = []) =>
      Promise.resolve(raw.prepare(sql).all(...(params as SqlValue[])) as Row[]),
    exec: (sql, params = []) =>
      Promise.resolve({ changes: Number(raw.prepare(sql).run(...(params as SqlValue[])).changes) }),
  };
  let tail: Promise<unknown> = Promise.resolve();
  const db: SqliteExecutor = {
    ...runner,
    // One at a time: like the Rust side and the web worker, a second one waits for the first.
    transaction(fn) {
      const run = tail.then(async () => {
        raw.exec('BEGIN IMMEDIATE');
        try {
          const r = await fn(runner);
          raw.exec('COMMIT');
          return r;
        } catch (e) {
          raw.exec('ROLLBACK');
          throw e;
        }
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };
  const clock = new FakeClock(nowUtc);
  const ids = new SeededIds(seed, clock);
  await ensureDeviceState(db, ids, clock);
  const reminderChanges: string[][] = [];
  const api = createAzuApi({
    db,
    clock,
    ids,
    dateOrder: 'DMY',
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
    onRemindersMayChange: (taskIds) => reminderChanges.push([...taskIds]),
    prefs: memoryPrefs(onboarded ? { 'azu.onboarded': '1' } : {}),
    ...(plus ? { plus } : {}),
    ...(agents ? { agents } : {}),
    ...(cloud ? { cloud } : {}),
  });
  return { api, raw, db, clock, reminderChanges };
}
