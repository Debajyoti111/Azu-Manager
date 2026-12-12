import type { Row, SqlRunner, SqlValue, SqliteExecutor } from '@azu/storage-sqlite';
import type { DbRequest, DbResponse } from './protocol.js';

type Send = (req: DbRequest) => Promise<DbResponse>;
type Body =
  | { kind: 'query' | 'exec'; sql: string; params: readonly SqlValue[] }
  | { kind: 'export'; appVersion: string; nowUtc: number }
  | { kind: 'restore'; bytes: Uint8Array; nowUtc: number };

/** Backup calls run under the same lock as transactions, so they never split one. */
export interface WorkerDb extends SqliteExecutor {
  exportBackup(appVersion: string, nowUtc: number): Promise<Uint8Array>;
  restoreBackup(bytes: Uint8Array, nowUtc: number): Promise<Readonly<Record<string, number>>>;
}

/** Each worker call is bounded (§4): a stuck worker surfaces as an error, not a hang. */
const CALL_TIMEOUT_MS = 15_000;

/**
 * The web SqliteExecutor. The worker has one connection, so the page owns the transaction
 * boundary: a transaction holds a lock that every other statement waits for, which keeps
 * reads outside it from seeing its uncommitted rows (the contract of driver.ts).
 */
export function workerExecutor(send: Send): WorkerDb {
  let nextId = 1;
  let tail: Promise<unknown> = Promise.resolve();

  const call = async (body: Body): Promise<DbResponse & { ok: true }> => {
    const id = nextId++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new Error(
            `database call timed out: ${'sql' in body ? body.sql.slice(0, 40) : body.kind}`,
          ),
        );
      }, CALL_TIMEOUT_MS);
    });
    try {
      const res = await Promise.race([send({ id, ...body }), timeout]);
      if (!res.ok)
        throw new Error(res.message, {
          cause: 'invalidBackup' in res ? 'invalid_backup' : undefined,
        });
      return res;
    } finally {
      clearTimeout(timer);
    }
  };

  const direct: SqlRunner = {
    query: async (sql, params = []) => (await call({ kind: 'query', sql, params })).rows ?? [],
    exec: async (sql, params = []) => ({
      changes: (await call({ kind: 'exec', sql, params })).changes ?? 0,
    }),
  };

  /** Runs `f` after everything queued before it, whether that succeeded or not. */
  const locked = <T>(f: () => Promise<T>): Promise<T> => {
    const run = tail.then(f, f);
    tail = run.catch(() => undefined);
    return run;
  };

  return {
    exportBackup: (appVersion, nowUtc) =>
      locked(async () => {
        const res = await call({ kind: 'export', appVersion, nowUtc });
        if (!res.bytes) throw new Error('the worker returned no backup');
        return res.bytes;
      }),
    restoreBackup: (bytes, nowUtc) =>
      locked(async () => (await call({ kind: 'restore', bytes, nowUtc })).restored ?? {}),
    query: (sql, params): Promise<Row[]> => locked(() => direct.query(sql, params)),
    exec: (sql, params) => locked(() => direct.exec(sql, params)),
    transaction: (fn) =>
      locked(async () => {
        await direct.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(direct);
          await direct.exec('COMMIT');
          return result;
        } catch (e) {
          await direct.exec('ROLLBACK').catch(() => undefined);
          throw e;
        }
      }),
  };
}

/** Request/response over a Worker's messages, matched by id. */
export function workerSend(worker: Worker): Send {
  const pending = new Map<number, (r: DbResponse) => void>();
  worker.addEventListener('message', (e: MessageEvent<DbResponse>) => {
    const resolve = pending.get(e.data.id);
    pending.delete(e.data.id);
    resolve?.(e.data);
  });
  return (req) =>
    new Promise((resolve) => {
      pending.set(req.id, resolve);
      worker.postMessage(req);
    });
}
