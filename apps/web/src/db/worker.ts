/// <reference lib="webworker" />
// The database worker: SQLite (sqlite-wasm) on the Origin Private File System through the
// "opfs-sahpool" VFS, which needs no cross-origin isolation headers. One tab owns it at a
// time (the page takes a Web Lock before starting this worker).
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import type { SqlValue } from '@azu/storage-sqlite';
import { createHandler } from './handler.js';
import type { DbRequest, DbResponse, Engine } from './protocol.js';

declare const self: DedicatedWorkerGlobalScope;

/** One file per account: "/azu.sqlite" (the first) or "/azu-<32 hex>.sqlite". */
const FILE = /^\/azu(-[0-9a-f]{32})?\.sqlite$/;

async function openEngine(file: string, drop: readonly string[]): Promise<Engine> {
  if (!FILE.test(file)) throw new Error('not an account database');
  const sqlite3 = await sqlite3InitModule();
  const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'azu' });
  // Deleted accounts: nothing has them open yet in this worker, so they can go now.
  for (const f of drop) if (FILE.test(f) && f !== file) pool.unlink(f);
  const db = new pool.OpfsSAHPoolDb(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;');
  const bind = (params: readonly SqlValue[]) => (params.length ? [...params] : undefined);
  return {
    all: (sql, params) => db.selectObjects(sql, bind(params)) as Record<string, SqlValue>[],
    run: (sql, params) => {
      if (params.length) db.exec({ sql, bind: [...params] });
      else db.exec(sql);
      return db.changes();
    },
    script: (sql) => {
      db.exec(sql);
    },
  };
}

// The first request ("open") names the file; one worker serves one account for its life.
let ready: Promise<(req: DbRequest) => DbResponse> | null = null;

self.addEventListener('message', (e: MessageEvent<DbRequest>) => {
  const req = e.data;
  ready ??=
    req.kind === 'open'
      ? openEngine(req.file, req.drop ?? []).then(createHandler)
      : Promise.reject(new Error('the database is not open'));
  ready.then(
    (handle) => {
      self.postMessage(handle(req));
    },
    (err: unknown) => {
      const res: DbResponse = {
        id: req.id,
        ok: false,
        message: `could not open storage: ${err instanceof Error ? err.message : String(err)}`,
      };
      self.postMessage(res);
    },
  );
});
