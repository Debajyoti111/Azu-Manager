/// <reference lib="webworker" />
// The database worker: SQLite (sqlite-wasm) on the Origin Private File System through the
// "opfs-sahpool" VFS, which needs no cross-origin isolation headers. One tab owns it at a
// time (the page takes a Web Lock before starting this worker).
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import type { SqlValue } from '@azu/storage-sqlite';
import { createHandler } from './handler.js';
import type { DbRequest, DbResponse, Engine } from './protocol.js';

declare const self: DedicatedWorkerGlobalScope;

async function openEngine(): Promise<Engine> {
  const sqlite3 = await sqlite3InitModule();
  const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'azu' });
  const db = new pool.OpfsSAHPoolDb('/azu.sqlite');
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

const ready = openEngine().then(createHandler);

self.addEventListener('message', (e: MessageEvent<DbRequest>) => {
  const req = e.data;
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
