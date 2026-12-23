import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped, type Zippable } from 'fflate';
import type { SqlValue } from './driver.js';
import type { MigrationTarget } from './migrate.js';

/**
 * `.azubackup` (§9.2) for engines without the Rust crate (the web app). The archive is
 * byte-compatible with `azu-db/src/backup.rs`: the same paths, manifest and JSONL rows, so a
 * backup moves between Android, Windows and the browser. Keep the two in step.
 */
export const BACKUP_FORMAT_VERSION = 1;

/** Parent-first; device-local and derived tables are never archived (§9.2). */
export const BACKUP_TABLES = [
  'settings',
  'projects',
  'milestones',
  'tasks',
  'notes',
  'subtasks',
  'task_occurrences',
  'reminders',
  'xp_awards',
  'attachments',
  'attachment_chunks',
  'project_links',
  'sync_changelog',
  // Per-field merge clocks; in an archive only when there are any (see azu-db/src/backup.rs).
  'field_clocks',
] as const;

const LIMITS = {
  maxEntries: BACKUP_TABLES.length + 1,
  // Files are the largest entry: at most 120 MB in one profile, a third more as base64.
  maxEntryBytes: 256 << 20,
  maxTotalBytes: 512 << 20,
  maxRatio: 100,
  ratioFloorBytes: 64 << 10,
  maxRows: 1_000_000,
};

export class InvalidBackupError extends Error {
  override readonly name = 'InvalidBackupError';
}

const invalid = (msg: string) => new InvalidBackupError(msg);
const hex = (b: Uint8Array) => bytesToHex(sha256(b));

interface Manifest {
  formatVersion: number;
  schemaVersion: number;
  exportedAtUtc: number;
  appVersion: string;
  files: Record<string, { sha256: string; rows: number }>;
}

type Json = null | number | string | number[];

const toJson = (v: SqlValue): Json => (v instanceof Uint8Array ? Array.from(v) : v);

function fromJson(v: unknown): SqlValue {
  if (v === null || typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (Array.isArray(v) && v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255))
    return Uint8Array.from(v as number[]);
  throw invalid('not a plain value');
}

export function schemaVersionOf(db: MigrationTarget): number {
  const row = db.all('SELECT max(version) AS v FROM schema_migrations')[0];
  return Number(row?.['v'] ?? 0);
}

/** Reads every archived table; the caller holds a read transaction for one snapshot. */
export function exportBackup(db: MigrationTarget, appVersion: string, nowUtc: number): Uint8Array {
  const files: Manifest['files'] = {};
  const zip: Zippable = {};
  for (const table of BACKUP_TABLES) {
    // The clocks table has no rowid.
    const order = table === 'field_clocks' ? 'entity_type, entity_id, field' : 'rowid';
    const rows = db.all(`SELECT * FROM "${table}" ORDER BY ${order}`);
    if (table === 'field_clocks' && !rows.length) continue;
    const body = strToU8(
      rows
        .map((r) =>
          JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, toJson(v)]))),
        )
        .join('\n') + (rows.length ? '\n' : ''),
    );
    const path = `data/${table}.jsonl`;
    files[path] = { sha256: hex(body), rows: rows.length };
    // Files are mostly compressed already; the reader refuses an entry that shrank too well.
    zip[path] = table === 'attachment_chunks' ? [body, { level: 0 }] : body;
  }
  const manifest: Manifest = {
    formatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: schemaVersionOf(db),
    exportedAtUtc: nowUtc,
    appVersion,
    files,
  };
  zip['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  return zipSync(zip, { level: 6 });
}

const allowedPath = (name: string) =>
  name === 'manifest.json' ||
  (name.startsWith('data/') &&
    name.endsWith('.jsonl') &&
    (BACKUP_TABLES as readonly string[]).includes(name.slice(5, -6)));

function parseManifest(bytes: Uint8Array): Manifest {
  let m: unknown;
  try {
    m = JSON.parse(strFromU8(bytes));
  } catch {
    throw invalid('manifest is not JSON');
  }
  const keys = ['appVersion', 'exportedAtUtc', 'files', 'formatVersion', 'schemaVersion'];
  if (typeof m !== 'object' || m === null || Object.keys(m).sort().join() !== keys.join())
    throw invalid('manifest has the wrong fields');
  const o = m as Record<string, unknown>;
  const files = o['files'];
  if (
    typeof o['formatVersion'] !== 'number' ||
    typeof o['schemaVersion'] !== 'number' ||
    typeof o['exportedAtUtc'] !== 'number' ||
    typeof o['appVersion'] !== 'string' ||
    typeof files !== 'object' ||
    files === null
  )
    throw invalid('manifest has the wrong types');
  for (const f of Object.values(files)) {
    const e = f as Record<string, unknown>;
    if (
      typeof e['sha256'] !== 'string' ||
      typeof e['rows'] !== 'number' ||
      Object.keys(e).length !== 2
    )
      throw invalid('manifest file entry is malformed');
  }
  return m as Manifest;
}

/** The archive-level rules: exact paths, bounded sizes, checksums. Nothing is written. */
export function readBackup(bytes: Uint8Array): {
  manifest: Manifest;
  data: Map<string, Uint8Array>;
} {
  // "AZUBK1\n": a password-locked backup from the Android or Windows app (DESIGN.md §9.2).
  if ([65, 90, 85, 66, 75, 49, 10].every((b, i) => bytes[i] === b))
    throw invalid(
      'this backup is locked with a password; restore it in the Android or Windows app',
    );
  let entries: Unzipped;
  let count = 0;
  let declared = 0;
  try {
    entries = unzipSync(bytes, {
      // Sizes come from the central directory; checked before anything is inflated.
      filter: (f) => {
        count += 1;
        declared += f.originalSize;
        if (count > LIMITS.maxEntries) throw invalid('too many entries');
        if (!allowedPath(f.name)) throw invalid(`unexpected path ${JSON.stringify(f.name)}`);
        if (f.originalSize > LIMITS.maxEntryBytes || declared > LIMITS.maxTotalBytes)
          throw invalid('archive is too large');
        if (
          f.originalSize > LIMITS.ratioFloorBytes &&
          f.originalSize / Math.max(f.size, 1) > LIMITS.maxRatio
        )
          throw invalid('archive compresses suspiciously well');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof InvalidBackupError) throw e;
    throw invalid(`not a backup archive: ${e instanceof Error ? e.message : String(e)}`);
  }
  let total = 0;
  for (const body of Object.values(entries)) {
    total += body.length;
    if (body.length > LIMITS.maxEntryBytes || total > LIMITS.maxTotalBytes)
      throw invalid('archive is too large');
  }
  const manifestBytes = entries['manifest.json'];
  if (!manifestBytes) throw invalid('missing manifest.json');
  const manifest = parseManifest(manifestBytes);
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION)
    throw invalid(`unsupported format version ${manifest.formatVersion}`);
  const data = new Map(Object.entries(entries).filter(([k]) => k !== 'manifest.json'));
  const listed = Object.keys(manifest.files).sort().join('\n');
  if (listed !== [...data.keys()].sort().join('\n'))
    throw invalid('manifest and archive list different files');
  for (const [path, body] of data)
    if (manifest.files[path]?.sha256 !== hex(body)) throw invalid(`${path} checksum mismatch`);
  return { manifest, data };
}

/** "<13 digits>-<4 hex>-<device id>", as in the Rust check. */
export const validHlc = (s: string): boolean =>
  s.length > 19 && s.length <= 19 + 64 && /^\d{13}-[0-9a-f]{4}-[0-9a-z-]+$/.test(s);

export interface RestoreReport {
  readonly rows: Readonly<Record<string, number>>;
  readonly exportedAtUtc: number;
  readonly appVersion: string;
}

/**
 * Replaces every archived table inside one transaction; any failure rolls the whole restore
 * back and leaves the live data as it was. This device keeps its identity, its clock moves
 * past every imported HLC, and derived state is recomputed (§9.2).
 */
export function restoreBackup(
  db: MigrationTarget,
  bytes: Uint8Array,
  nowUtc: number,
): RestoreReport {
  const { manifest, data } = readBackup(bytes);
  const current = schemaVersionOf(db);
  // An older backup fits as it is: every migration so far only adds tables and columns with
  // defaults. One that changes existing data must run over the restored rows here as well.
  if (manifest.schemaVersion > current)
    throw invalid('this backup is from a newer Questline; update the app first');
  if (manifest.schemaVersion < 1) throw invalid('this backup has no schema version');
  db.execScript('PRAGMA foreign_keys = ON');
  db.execScript('BEGIN IMMEDIATE');
  try {
    db.execScript('PRAGMA defer_foreign_keys = ON');
    for (const table of ['reminder_firings', ...[...BACKUP_TABLES].reverse()])
      db.run(`DELETE FROM "${table}"`);
    const counts: Record<string, number> = {};
    let totalRows = 0;
    for (const table of BACKUP_TABLES) {
      const body = data.get(`data/${table}.jsonl`);
      if (!body) continue;
      const columns = new Set(
        db.all(`PRAGMA table_info("${table}")`).map((r) => String(r['name'])),
      );
      let count = 0;
      const lines = strFromU8(body).split('\n');
      for (const [i, line] of lines.entries()) {
        if (!line) continue;
        if (++totalRows > LIMITS.maxRows) throw invalid('too many rows');
        const where = `${table} line ${i + 1}`;
        let row: unknown;
        try {
          row = JSON.parse(line);
        } catch {
          throw invalid(`${where}: not JSON`);
        }
        if (typeof row !== 'object' || row === null || Array.isArray(row))
          throw invalid(`${where}: not an object`);
        const names: string[] = [];
        const values: SqlValue[] = [];
        for (const [k, v] of Object.entries(row)) {
          if (!columns.has(k)) throw invalid(`${table} has no column ${JSON.stringify(k)}`);
          if (k === 'hlc' && !(typeof v === 'string' && validHlc(v)))
            throw invalid(`${where}: bad HLC`);
          names.push(`"${k}"`);
          try {
            values.push(fromJson(v));
          } catch {
            throw invalid(`${where}: ${k} is not a plain value`);
          }
        }
        if (!names.length) throw invalid(`${where}: empty row`);
        try {
          db.run(
            `INSERT INTO "${table}" (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
            values,
          );
        } catch (e) {
          throw invalid(`${where}: ${e instanceof Error ? e.message : String(e)}`);
        }
        count += 1;
      }
      if (count !== manifest.files[`data/${table}.jsonl`]?.rows)
        throw invalid(`${table} row count does not match the manifest`);
      counts[table] = count;
    }
    const broken = Number(
      db.all('SELECT count(*) AS n FROM pragma_foreign_key_check')[0]?.['n'] ?? 0,
    );
    if (broken > 0) throw invalid(`${broken} rows point at missing parents`);

    const state = db.all('SELECT device_id, last_hlc FROM device_state WHERE id = 1')[0];
    if (!state) throw invalid('this device has no identity yet');
    const deviceId = String(state['device_id']);
    const newest = db.all(
      `SELECT max(h) AS h FROM (${BACKUP_TABLES.filter((t) => t !== 'sync_changelog')
        .map((t) => `SELECT max(hlc) AS h FROM "${t}"`)
        .join(' UNION ALL ')})`,
    )[0]?.['h'];
    if (typeof newest === 'string' && newest > String(state['last_hlc']))
      db.run('UPDATE device_state SET last_hlc = ? WHERE id = 1', [
        `${newest.slice(0, 18)}-${deviceId}`,
      ]);
    db.run(
      `INSERT INTO user_stats (id, total_xp, updated_at_utc)
       VALUES (1, (SELECT coalesce(sum(xp), 0) FROM xp_awards WHERE revoked = 0), ?)
       ON CONFLICT (id) DO UPDATE SET total_xp = excluded.total_xp, updated_at_utc = excluded.updated_at_utc`,
      [nowUtc],
    );
    db.execScript('COMMIT');
    return { rows: counts, exportedAtUtc: manifest.exportedAtUtc, appVersion: manifest.appVersion };
  } catch (e) {
    db.execScript('ROLLBACK');
    throw e;
  }
}
