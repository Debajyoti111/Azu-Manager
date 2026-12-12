import {
  exportBackup,
  InvalidBackupError,
  normalizeSql,
  parseMigrationFileName,
  restoreBackup,
  runMigrations,
  type MigrationTarget,
} from '@azu/storage-sqlite';
import type { DbRequest, DbResponse, Engine } from './protocol.js';

/**
 * The worker's request handler, free of sqlite-wasm so tests run it on node:sqlite.
 * Statements run one at a time in arrival order; the page serialises transactions.
 */
export function createHandler(engine: Engine): (req: DbRequest) => DbResponse {
  let opened = false;
  const target: MigrationTarget = {
    execScript: (sql) => {
      engine.script(sql);
    },
    all: (sql, params = []) => engine.all(sql, params),
    run: (sql, params = []) => void engine.run(sql, params),
  };
  return (req) => {
    try {
      if (req.kind === 'open') {
        if (opened) return { id: req.id, ok: true };
        const checksums = new Map(req.migrations.map((m) => [normalizeSql(m.sql), m.sha256]));
        const migrations = req.migrations.flatMap((m) => {
          const p = parseMigrationFileName(m.file);
          return p ? [{ ...p, sql: m.sql }] : [];
        });
        const outcome = runMigrations(
          target,
          migrations,
          (text) => {
            // The page hashes every file it sends: SubtleCrypto is async and this callback is not.
            const sum = checksums.get(text);
            if (sum === undefined) throw new Error('no checksum for a migration');
            return sum;
          },
          req.nowUtc,
        );
        if (outcome.kind !== 'ok')
          return { id: req.id, ok: false, message: `migrations: ${JSON.stringify(outcome)}` };
        opened = true;
        return { id: req.id, ok: true };
      }
      if (!opened) return { id: req.id, ok: false, message: 'the database is not open' };
      if (req.kind === 'export') {
        // One read transaction, so every table comes from the same snapshot.
        engine.script('BEGIN');
        try {
          return { id: req.id, ok: true, bytes: exportBackup(target, req.appVersion, req.nowUtc) };
        } finally {
          engine.script('COMMIT');
        }
      }
      if (req.kind === 'restore')
        return {
          id: req.id,
          ok: true,
          restored: restoreBackup(target, req.bytes, req.nowUtc).rows,
        };
      if (req.kind === 'query')
        return { id: req.id, ok: true, rows: engine.all(req.sql, req.params) };
      return { id: req.id, ok: true, changes: engine.run(req.sql, req.params) };
    } catch (e) {
      if (e instanceof InvalidBackupError)
        return { id: req.id, ok: false, invalidBackup: true, message: e.message };
      return { id: req.id, ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  };
}
