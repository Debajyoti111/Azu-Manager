import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { normalizeSql, type SqlValue } from '@azu/storage-sqlite';
import { createHandler } from '../src/db/handler.js';
import { workerExecutor } from '../src/db/executor.js';
import type { DbRequest, Engine, MigrationFile } from '../src/db/protocol.js';

const DIR = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'packages',
  'storage-sqlite',
  'src',
  'migrations',
);

function files(): MigrationFile[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .map((file) => {
      const sql = normalizeSql(readFileSync(join(DIR, file), 'utf8'));
      return { file, sql, sha256: createHash('sha256').update(sql).digest('hex') };
    });
}

function nodeEngine(): Engine {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  return {
    all: (sql, params) =>
      db.prepare(sql).all(...(params as SqlValue[])) as Record<string, SqlValue>[],
    run: (sql, params) => Number(db.prepare(sql).run(...(params as SqlValue[])).changes),
    script: (sql) => {
      db.exec(sql);
    },
  };
}

/** The page side over the handler, with each reply arriving on a later tick like a worker's. */
async function open() {
  const handle = createHandler(nodeEngine());
  const send = (req: DbRequest) =>
    new Promise<ReturnType<typeof handle>>((r) =>
      setTimeout(() => {
        r(handle(req));
      }, 0),
    );
  const opened = await send({
    id: 0,
    kind: 'open',
    file: '/azu.sqlite',
    migrations: files(),
    nowUtc: 1,
  });
  expect(opened.ok).toBe(true);
  return workerExecutor(send);
}

const insert =
  "INSERT INTO projects (id, title, start_date, status, created_at_utc, updated_at_utc, hlc) VALUES (?, 'P', '2026-12-01', 'active', 1, 1, 'h')";

describe('web database worker', () => {
  it('refuses statements before the schema is migrated, and refuses a changed migration', () => {
    const engine = nodeEngine();
    const first = createHandler(engine);
    expect(first({ id: 1, kind: 'query', sql: 'SELECT 1', params: [] }).ok).toBe(false);
    const recorded = files().map((f) => ({ ...f, sha256: '00' }));
    expect(
      first({ id: 2, kind: 'open', file: '/azu.sqlite', migrations: recorded, nowUtc: 1 }).ok,
    ).toBe(true);
    // The next start sees a different checksum for an applied file and stops (§5).
    const next = createHandler(engine);
    const res = next({ id: 3, kind: 'open', file: '/azu.sqlite', migrations: files(), nowUtc: 1 });
    expect(res.ok ? '' : res.message).toContain('checksum_mismatch');
  });

  it('commits a transaction, rolls back a failed one, and hides uncommitted rows from reads', async () => {
    const db = await open();
    await db.transaction(async (tx) => {
      await tx.exec(insert, ['a']);
    });
    let seenDuring: number | null = null;
    const failing = db.transaction(async (tx) => {
      await tx.exec(insert, ['b']);
      throw new Error('boom');
    });
    // Queued behind the transaction, so it runs after the rollback.
    const read = db.query('SELECT count(*) AS n FROM projects').then((r) => {
      seenDuring = Number(r[0]?.['n']);
    });
    await expect(failing).rejects.toThrow('boom');
    await read;
    expect(seenDuring).toBe(1);
    await expect(db.exec(insert, ['a'])).rejects.toThrow(/UNIQUE/);
  });
});
