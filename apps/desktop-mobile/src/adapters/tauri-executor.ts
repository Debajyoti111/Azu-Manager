import { invoke } from '@tauri-apps/api/core';
import type { Row, SqlRunner, SqlValue, SqliteExecutor } from '@azu/storage-sqlite';

/** Error shape returned by the Rust commands (azu-db IpcError). */
export interface IpcError {
  readonly code: string;
  readonly message: string;
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function toParams(params: readonly SqlValue[] = []): unknown[] {
  return params.map((p) => (p instanceof Uint8Array ? Array.from(p) : p));
}

/**
 * SqliteExecutor over the Rust IPC commands (DESIGN.md §10.2). The transaction lives in Rust:
 * tx_begin returns a handle every statement in the flow carries; reads without a handle go
 * to the read-only connection and see committed data only.
 */
export function tauriExecutor(call: Invoke = invoke): SqliteExecutor {
  const runner = (handle: number | null): SqlRunner => ({
    query: (sql, params) => call<Row[]>('db_query', { sql, params: toParams(params), handle }),
    exec: async (sql, params) => {
      const r = await call<{ changes: number }>('db_exec', {
        sql,
        params: toParams(params),
        handle,
      });
      return { changes: r.changes };
    },
  });
  return {
    ...runner(null),
    async transaction(fn) {
      const handle = await call<number>('tx_begin');
      try {
        const result = await fn(runner(handle));
        await call('tx_commit', { handle });
        return result;
      } catch (e) {
        // The handle may already be gone (idle rollback); the Rust side has rolled back then.
        await call('tx_rollback', { handle }).catch(() => undefined);
        throw e;
      }
    },
  };
}
