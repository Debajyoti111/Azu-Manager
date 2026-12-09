import { normalizeSql, parseMigrationFileName, runMigrations } from '@azu/storage-sqlite';
import type { DbRequest, DbResponse, Engine } from './protocol.js';

/**
 * The worker's request handler, free of sqlite-wasm so tests run it on node:sqlite.
 * Statements run one at a time in arrival order; the page serialises transactions.
 */
export function createHandler(engine: Engine): (req: DbRequest) => DbResponse {
  let opened = false;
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
          {
            execScript: (sql) => {
              engine.script(sql);
            },
            all: (sql, params = []) => engine.all(sql, params),
            run: (sql, params = []) => void engine.run(sql, params),
          },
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
      if (req.kind === 'query')
        return { id: req.id, ok: true, rows: engine.all(req.sql, req.params) };
      return { id: req.id, ok: true, changes: engine.run(req.sql, req.params) };
    } catch (e) {
      return { id: req.id, ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  };
}
