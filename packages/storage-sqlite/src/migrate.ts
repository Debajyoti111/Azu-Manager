import type { SqlValue } from './driver.js';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/** A connection that can run a whole migration file (multi-statement); never the webview. */
export interface MigrationTarget {
  execScript(sql: string): void;
  all(sql: string, params?: readonly SqlValue[]): Record<string, SqlValue>[];
  run(sql: string, params?: readonly SqlValue[]): void;
}

export type MigrationOutcome =
  | { readonly kind: 'ok'; readonly applied: readonly number[] }
  /** The database was written by a newer app: open read-only and ask the user to update (§5). */
  | { readonly kind: 'newer_schema'; readonly dbVersion: number }
  /** An applied migration's file changed: block writes and offer "Export backup" (§5). */
  | { readonly kind: 'checksum_mismatch'; readonly version: number }
  | { readonly kind: 'failed'; readonly version: number; readonly message: string };

/** Checksums use LF line endings so a CRLF checkout does not look like a changed migration. */
export const normalizeSql = (sql: string): string => sql.replace(/\r\n/g, '\n');

export function parseMigrationFileName(file: string): { version: number; name: string } | null {
  const m = /^(\d{3})_([a-z0-9_]+)\.sql$/.exec(file);
  return m ? { version: Number(m[1]), name: m[2] ?? '' } : null;
}

/**
 * The TypeScript twin of the Rust start-up runner (§5), used by the Node integration tests.
 * Each migration runs in its own transaction; a failure rolls back and stops.
 */
export function runMigrations(
  db: MigrationTarget,
  migrations: readonly Migration[],
  sha256: (text: string) => string,
  nowUtcMs: number,
): MigrationOutcome {
  db.execScript(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at_utc INTEGER NOT NULL)',
  );
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  const known = new Map(sorted.map((m) => [m.version, m]));
  const applied = db.all('SELECT version, checksum FROM schema_migrations ORDER BY version');
  const maxKnown = sorted.at(-1)?.version ?? 0;
  for (const row of applied) {
    const version = Number(row['version']);
    if (version > maxKnown) return { kind: 'newer_schema', dbVersion: version };
    const m = known.get(version);
    if (!m || sha256(normalizeSql(m.sql)) !== row['checksum'])
      return { kind: 'checksum_mismatch', version };
  }
  const done = new Set(applied.map((r) => Number(r['version'])));
  const newlyApplied: number[] = [];
  for (const m of sorted) {
    if (done.has(m.version)) continue;
    try {
      db.execScript('BEGIN IMMEDIATE');
      db.execScript(m.sql);
      db.run(
        'INSERT INTO schema_migrations (version, name, checksum, applied_at_utc) VALUES (?, ?, ?, ?)',
        [m.version, m.name, sha256(normalizeSql(m.sql)), nowUtcMs],
      );
      db.execScript('COMMIT');
      newlyApplied.push(m.version);
    } catch (e) {
      db.execScript('ROLLBACK');
      return {
        kind: 'failed',
        version: m.version,
        message: e instanceof Error ? e.message : String(e),
      };
    }
  }
  return { kind: 'ok', applied: newlyApplied };
}
