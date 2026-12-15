import type { SqlRunner, SqlValue, SqliteExecutor } from './driver.js';

/**
 * The storage half of two-way sync (§9.3, Phase 7). Every local write already appends a
 * full-row entry to `sync_changelog` (the outbox). A transport (Google Drive later) moves
 * entries between devices; this module reads the outbox and merges what others sent.
 *
 * Merge rule: last writer wins per row, ordered by HLC text (order-preserving, §4.1). A
 * deletion is a row with `deleted_at_utc` set, so it merges the same way. Applying the same
 * change twice, or in any order, gives the same result.
 */

/** One outbox entry as it travels between devices. */
export interface SyncChange {
  readonly entityType: string;
  readonly entityId: string;
  readonly hlc: string;
  readonly originDeviceId: string;
  /** The whole row, column name to value. */
  readonly row: Readonly<Record<string, SqlValue>>;
}

/** Entity type to table; only these tables sync. Parents come before children. */
const TABLES: Readonly<Record<string, string>> = {
  project: 'projects',
  milestone: 'milestones',
  task: 'tasks',
  note: 'notes',
  subtask: 'subtasks',
  occurrence: 'task_occurrences',
  reminder: 'reminders',
  xp_award: 'xp_awards',
};
const ORDER = Object.keys(TABLES);

/** Primary keys that are not `id`. */
const PK: Readonly<Record<string, readonly string[]>> = {
  task_occurrences: ['task_id', 'occurrence_date'],
  xp_awards: ['source_key'],
};

/** Local changes not yet sent, oldest first, with the outbox sequence to acknowledge. */
export async function pendingChanges(
  db: SqlRunner,
  limit = 500,
): Promise<{ seq: number; change: SyncChange }[]> {
  const rows = await db.query(
    `SELECT seq, entity_type, entity_id, changed_fields_json, hlc, origin_device_id
     FROM sync_changelog WHERE synced_at_utc IS NULL ORDER BY seq LIMIT ?`,
    [limit],
  );
  return rows.map((r) => ({
    seq: Number(r['seq']),
    change: {
      entityType: String(r['entity_type']),
      entityId: String(r['entity_id']),
      hlc: String(r['hlc']),
      originDeviceId: String(r['origin_device_id']),
      row: JSON.parse(String(r['changed_fields_json'])) as Record<string, SqlValue>,
    },
  }));
}

/** Marks sent entries so they are not sent again. */
export async function markSent(
  db: SqlRunner,
  seqs: readonly number[],
  nowUtc: number,
): Promise<void> {
  for (const seq of seqs)
    await db.exec('UPDATE sync_changelog SET synced_at_utc = ? WHERE seq = ?', [nowUtc, seq]);
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * Applies changes from other devices in one transaction. Returns how many rows changed.
 * Input is untrusted (it came over the network): unknown entity types and columns are
 * refused, values are bound as parameters, and any failure rolls the batch back.
 */
export async function applyRemoteChanges(
  db: SqliteExecutor,
  changes: readonly SyncChange[],
): Promise<number> {
  const sorted = [...changes].sort(
    (a, b) => ORDER.indexOf(a.entityType) - ORDER.indexOf(b.entityType) || (a.hlc < b.hlc ? -1 : 1),
  );
  return db.transaction(async (tx) => {
    await tx.exec('PRAGMA defer_foreign_keys = ON');
    const columns = new Map<string, Set<string>>();
    let applied = 0;
    let newest = '';
    for (const c of sorted) {
      const table = TABLES[c.entityType];
      if (!table) throw new Error(`sync: unknown entity type ${JSON.stringify(c.entityType)}`);
      let cols = columns.get(table);
      if (!cols) {
        cols = new Set(
          (await tx.query(`PRAGMA table_info("${table}")`)).map((r) => String(r['name'])),
        );
        columns.set(table, cols);
      }
      const names = Object.keys(c.row);
      for (const n of names)
        if (!IDENT.test(n) || !cols.has(n)) throw new Error(`sync: ${table} has no column ${n}`);
      if (c.row['hlc'] !== c.hlc) throw new Error('sync: row and change disagree on the HLC');
      const pk = PK[table] ?? ['id'];
      const where = pk.map((k) => `"${k}" = ?`).join(' AND ');
      const keyValues = pk.map((k) => c.row[k] ?? null);
      const [current] = await tx.query(`SELECT hlc FROM "${table}" WHERE ${where}`, keyValues);
      if (current && String(current['hlc']) >= c.hlc) continue; // ours is newer or the same
      const quoted = names.map((n) => `"${n}"`);
      const updates = names
        .filter((n) => !pk.includes(n))
        .map((n) => `"${n}" = excluded."${n}"`)
        .join(', ');
      await tx.exec(
        `INSERT INTO "${table}" (${quoted.join(', ')}) VALUES (${names.map(() => '?').join(', ')})
         ON CONFLICT(${pk.map((k) => `"${k}"`).join(', ')}) DO UPDATE SET ${updates}`,
        names.map((n) => c.row[n] ?? null),
      );
      applied += 1;
      if (c.hlc > newest) newest = c.hlc;
    }
    // Move this device's clock past everything it has seen, keeping its own device id.
    const [state] = await tx.query('SELECT device_id, last_hlc FROM device_state WHERE id = 1');
    if (state && newest > String(state['last_hlc']))
      await tx.exec('UPDATE device_state SET last_hlc = ? WHERE id = 1', [
        `${newest.slice(0, 18)}-${String(state['device_id'])}`,
      ]);
    const [broken] = await tx.query('SELECT count(*) AS n FROM pragma_foreign_key_check');
    if (Number(broken?.['n'] ?? 0) > 0)
      throw new Error('sync: a change points at a missing parent');
    await tx.exec(
      `UPDATE user_stats SET total_xp = (SELECT coalesce(sum(xp), 0) FROM xp_awards WHERE revoked = 0)
       WHERE id = 1`,
    );
    return applied;
  });
}

/**
 * Every synced row as a change, parents first. Wi-Fi "Merge" sends this whole set: applying it
 * is idempotent, so two devices need no cursor of what the other has seen (DESIGN.md §9.3.1).
 */
export async function allChanges(db: SqlRunner): Promise<SyncChange[]> {
  const [state] = await db.query('SELECT device_id FROM device_state WHERE id = 1');
  const origin = String(state?.['device_id'] ?? '');
  const out: SyncChange[] = [];
  for (const entityType of ORDER) {
    const table = TABLES[entityType] as string;
    const pk = PK[table] ?? ['id'];
    for (const row of await db.query(`SELECT * FROM "${table}"`)) {
      out.push({
        entityType,
        entityId: pk.map((k) => String(row[k])).join('|'),
        hlc: String(row['hlc']),
        originDeviceId: origin,
        row,
      });
    }
  }
  return out;
}

/** What the consent screen shows for one side (DESIGN.md §9.3 step 1). */
export async function syncCounts(db: SqlRunner): Promise<{
  projects: number;
  tasks: number;
  notes: number;
  attachments: number;
  newestChangeUtc: number | null;
}> {
  const [r] = await db.query(
    `SELECT
       (SELECT count(*) FROM projects WHERE deleted_at_utc IS NULL) AS projects,
       (SELECT count(*) FROM tasks WHERE deleted_at_utc IS NULL) AS tasks,
       (SELECT count(*) FROM notes WHERE deleted_at_utc IS NULL) AS notes,
       (SELECT max(changed_at_utc) FROM sync_changelog) AS newest`,
  );
  return {
    projects: Number(r?.['projects'] ?? 0),
    tasks: Number(r?.['tasks'] ?? 0),
    notes: Number(r?.['notes'] ?? 0),
    // Attachments (vault files) do not exist yet.
    attachments: 0,
    newestChangeUtc: r?.['newest'] == null ? null : Number(r['newest']),
  };
}

/** Moves changes between devices. Google Drive (§9.3) plugs in here; none ships yet. */
export interface SyncTransport {
  readonly name: string;
  push(changes: readonly SyncChange[]): Promise<void>;
  /** Changes from other devices since the last pull. */
  pull(): Promise<SyncChange[]>;
}

/** One push and pull. Local changes go out first so a crash never loses them. */
export async function syncOnce(
  db: SqliteExecutor,
  transport: SyncTransport,
  nowUtc: number,
): Promise<{ sent: number; applied: number }> {
  const pending = await pendingChanges(db);
  if (pending.length) {
    await transport.push(pending.map((p) => p.change));
    await markSent(
      db,
      pending.map((p) => p.seq),
      nowUtc,
    );
  }
  const incoming = await transport.pull();
  const applied = incoming.length ? await applyRemoteChanges(db, incoming) : 0;
  return { sent: pending.length, applied };
}
