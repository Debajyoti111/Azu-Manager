import type { SqlRunner, SqlValue, SqliteExecutor } from './driver.js';

/**
 * The storage half of two-way sync (§9.3, Phase 7). Every local write already appends a
 * full-row entry to `sync_changelog` (the outbox). A transport (Google Drive later) moves
 * entries between devices; this module reads the outbox and merges what others sent.
 *
 * Merge rule: last writer wins per field, ordered by HLC text (order-preserving, §4.1). Each
 * column's clock lives in `field_clocks` (missing = the row's hlc), so two devices that edit
 * different fields of one task both keep their edit. A deletion is the `deleted_at_utc`
 * field, so it merges the same way. Applying the same change twice, or in any order, gives
 * the same result. A change without field clocks (an old outbox entry) counts every field
 * as written at its row hlc, which is plain last-writer-wins per row.
 */

/** One outbox entry as it travels between devices. */
export interface SyncChange {
  readonly entityType: string;
  readonly entityId: string;
  readonly hlc: string;
  readonly originDeviceId: string;
  /** The whole row, column name to value. */
  readonly row: Readonly<Record<string, SqlValue>>;
  /** Column to the HLC that last changed it; a missing column counts as `hlc`. */
  readonly fields?: Readonly<Record<string, string>>;
}

/**
 * A part of a file's bytes. Parts are written once, so they need no merging and are kept out
 * of the row functions below: a profile's files can be far larger than all its rows.
 */
export const CHUNK = 'attachment_chunk';

/** Entity type to table; only these tables sync. Parents come before children. */
const TABLES: Readonly<Record<string, string>> = {
  project: 'projects',
  milestone: 'milestones',
  task: 'tasks',
  note: 'notes',
  subtask: 'subtasks',
  occurrence: 'task_occurrences',
  reminder: 'reminders',
  attachment: 'attachments',
  link: 'project_links',
  xp_award: 'xp_awards',
};
const ORDER = Object.keys(TABLES);

/** Keys of the `xp_awards` rows that `keepFirstUse` writes. */
export const FIRST_USE_KEY = 'first-use:';

/** Leaves those rows out of a count of `sync_changelog`: they are not something a person did. */
export const NOT_FIRST_USE = `entity_id NOT LIKE '${FIRST_USE_KEY}%'`;

const isFirstUse = (c: SyncChange): boolean =>
  c.entityType === 'xp_award' && c.entityId.startsWith(FIRST_USE_KEY);

/** False for a copy that holds nothing a person made, which must not replace one that does. */
export const hasContent = (batches: readonly { readonly changes: readonly SyncChange[] }[]) =>
  batches.some((b) => b.changes.some((c) => !isFirstUse(c)));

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

/** The key `field_clocks` and changes use for a row: its sync primary key, joined. */
export function rowKey(table: string, row: Readonly<Record<string, SqlValue>>): string {
  return (PK[table] ?? ['id']).map((k) => String(row[k])).join('|');
}

const same = (a: SqlValue | undefined, b: SqlValue | undefined): boolean => {
  if (a instanceof Uint8Array && b instanceof Uint8Array)
    return a.length === b.length && a.every((v, i) => v === b[i]);
  return (a ?? null) === (b ?? null);
};

/**
 * Records that a local write changed these columns at `hlc`. Called by the repositories in
 * the write's transaction with the row as it was (undefined for a new row) and as it is now.
 */
export async function stampChangedFields(
  tx: SqlRunner,
  table: string,
  before: Readonly<Record<string, SqlValue>> | undefined,
  after: Readonly<Record<string, SqlValue>>,
  hlc: string,
): Promise<void> {
  const entityType = ENTITY_OF[table];
  if (!entityType) return;
  const key = rowKey(table, after);
  for (const [col, value] of Object.entries(after)) {
    if (col === 'hlc' || (before && same(before[col], value))) continue;
    await tx.exec(
      `INSERT INTO field_clocks (entity_type, entity_id, field, hlc) VALUES (?, ?, ?, ?)
       ON CONFLICT(entity_type, entity_id, field) DO UPDATE SET hlc = excluded.hlc`,
      [entityType, key, col, hlc],
    );
  }
}

const ENTITY_OF: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(TABLES).map(([e, t]) => [t, e]),
);

async function fieldClocks(
  db: SqlRunner,
  entityType: string,
  key: string,
): Promise<Record<string, string>> {
  const rows = await db.query(
    'SELECT field, hlc FROM field_clocks WHERE entity_type = ? AND entity_id = ?',
    [entityType, key],
  );
  return Object.fromEntries(rows.map((r) => [String(r['field']), String(r['hlc'])]));
}

/**
 * Applies changes from other devices in one transaction. Returns how many rows changed, for
 * people to read, so without the `keepFirstUse` rows.
 * Input is untrusted (it came over the network): unknown entity types and columns are
 * refused, values are bound as parameters, and any failure rolls the batch back.
 * `before` and `after` run in the same transaction, for state that must change exactly
 * when the rows do (cloud cursors).
 */
export async function applyRemoteChanges(
  db: SqliteExecutor,
  changes: readonly SyncChange[],
  hooks: {
    readonly before?: (tx: SqlRunner) => Promise<void>;
    readonly after?: (tx: SqlRunner) => Promise<void>;
  } = {},
): Promise<number> {
  const parts = changes.filter((c) => c.entityType === CHUNK).map(chunkFrom);
  const sorted = changes
    .filter((c) => c.entityType !== CHUNK)
    .sort(
      (a, b) =>
        ORDER.indexOf(a.entityType) - ORDER.indexOf(b.entityType) || (a.hlc < b.hlc ? -1 : 1),
    );
  return db.transaction(async (tx) => {
    await tx.exec('PRAGMA defer_foreign_keys = ON');
    await hooks.before?.(tx);
    for (const p of parts) await putChunk(tx, p);
    const columns = new Map<string, Set<string>>();
    let applied = 0;
    let newest = '';
    for (const c of sorted) {
      const table = TABLES[c.entityType];
      if (!table) throw newerApp(`unknown entity type ${JSON.stringify(c.entityType)}`);
      let cols = columns.get(table);
      if (!cols) {
        cols = new Set(
          (await tx.query(`PRAGMA table_info("${table}")`)).map((r) => String(r['name'])),
        );
        columns.set(table, cols);
      }
      const names = Object.keys(c.row);
      for (const n of names)
        if (!IDENT.test(n) || !cols.has(n)) throw newerApp(`${table} has no column ${n}`);
      if (c.row['hlc'] !== c.hlc) throw new Error('sync: row and change disagree on the HLC');
      const fields = c.fields ?? {};
      for (const [n, h] of Object.entries(fields))
        if (!cols.has(n) || typeof h !== 'string' || h.length > 80 || h > c.hlc)
          throw new Error(`sync: bad field clock for ${table}.${n}`);
      const pk = PK[table] ?? ['id'];
      const where = pk.map((k) => `"${k}" = ?`).join(' AND ');
      const keyValues = pk.map((k) => c.row[k] ?? null);
      const key = rowKey(table, c.row);
      const remoteClock = (n: string): string => fields[n] ?? c.hlc;
      const [current] = await tx.query(`SELECT * FROM "${table}" WHERE ${where}`, keyValues);
      let taken: string[];
      if (!current) {
        await upsertRow(tx, table, pk, c.row);
        taken = names;
      } else {
        const local = await fieldClocks(tx, c.entityType, key);
        const currentHlc = String(current['hlc']);
        taken = names.filter(
          (n) =>
            !pk.includes(n) &&
            n !== 'hlc' &&
            remoteClock(n) > (local[n] ?? currentHlc) &&
            !same(current[n], c.row[n]),
        );
        if (!taken.length) {
          if (c.hlc > currentHlc)
            await tx.exec(`UPDATE "${table}" SET hlc = ? WHERE ${where}`, [c.hlc, ...keyValues]);
          continue;
        }
        const merged: Record<string, SqlValue> = { ...current };
        for (const n of taken) merged[n] = c.row[n] ?? null;
        merged['hlc'] = c.hlc > currentHlc ? c.hlc : currentHlc;
        // Columns tied by a CHECK (a reminder's trigger and its time) can disagree once mixed.
        // Then the whole row follows its newer side instead.
        // No savepoint (the app's database refuses them): a statement that fails a
        // constraint is rolled back by SQLite on its own and the transaction goes on.
        try {
          await upsertRow(tx, table, pk, merged);
        } catch {
          if (c.hlc <= currentHlc) continue;
          await upsertRow(tx, table, pk, c.row);
          taken = names;
        }
      }
      for (const n of taken)
        if (n !== 'hlc')
          await tx.exec(
            `INSERT INTO field_clocks (entity_type, entity_id, field, hlc) VALUES (?, ?, ?, ?)
             ON CONFLICT(entity_type, entity_id, field) DO UPDATE SET hlc = excluded.hlc
             WHERE excluded.hlc > field_clocks.hlc`,
            [c.entityType, key, n, remoteClock(n)],
          );
      if (!isFirstUse(c)) applied += 1;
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
    await hooks.after?.(tx);
    return applied;
  });
}

/**
 * A row as other devices get it. Before beta 27 `after_minutes` was unknown, and a row with an
 * unknown column is refused, so it is sent only when used. It is never cleared again: a changed
 * reminder is a new row.
 */
export function rowToSend(
  entityType: string,
  row: Readonly<Record<string, SqlValue>>,
): Readonly<Record<string, SqlValue>> {
  if (entityType !== 'reminder' || (row['after_minutes'] ?? null) !== null) return row;
  return Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'after_minutes'));
}

/** Rows this version does not know come from a newer app; the message is shown as it is. */
const newerApp = (detail: string): Error =>
  new Error(
    `Another device uses a newer Questline. Update the app here to sync. (sync: ${detail})`,
  );

interface Chunk {
  readonly id: string;
  readonly attachmentId: string;
  readonly seq: number;
  readonly data: string;
  readonly hlc: string;
}

function chunkFrom(c: SyncChange): Chunk {
  const { id, attachment_id: attachmentId, seq, data, hlc } = c.row;
  if (
    typeof attachmentId !== 'string' ||
    typeof seq !== 'number' ||
    !Number.isInteger(seq) ||
    typeof data !== 'string' ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data) ||
    hlc !== c.hlc ||
    id !== `${attachmentId}:${String(seq)}`
  )
    throw new Error('sync: a part of a file is not readable');
  return { id, attachmentId, seq, data, hlc };
}

async function putChunk(tx: SqlRunner, p: Chunk): Promise<void> {
  await tx.exec(
    `INSERT INTO attachment_chunks (id, attachment_id, seq, data, hlc) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [p.id, p.attachmentId, p.seq, p.data, p.hlc],
  );
}

/** Stores parts of files as they arrive, before the rows that came with them are applied. */
export async function storeChunks(
  db: SqliteExecutor,
  changes: readonly SyncChange[],
): Promise<void> {
  const parts = changes.filter((c) => c.entityType === CHUNK).map(chunkFrom);
  if (parts.length === 0) return;
  await db.transaction(async (tx) => {
    for (const p of parts) await putChunk(tx, p);
  });
}

/** Ids of every part of a file here, file by file. */
export async function chunkIds(db: SqlRunner): Promise<string[]> {
  const rows = await db.query('SELECT id FROM attachment_chunks ORDER BY attachment_id, seq');
  return rows.map((r) => String(r['id']));
}

/** Parts that a file here is still waiting for. */
export async function missingChunkIds(db: SqlRunner): Promise<string[]> {
  const rows = await db.query(
    `SELECT id, chunk_count,
       (SELECT group_concat(seq) FROM attachment_chunks c WHERE c.attachment_id = a.id) AS have
     FROM attachments a
     WHERE chunk_count > (SELECT count(*) FROM attachment_chunks c WHERE c.attachment_id = a.id)`,
  );
  return rows.flatMap((r) => {
    const have = new Set(String(r['have'] ?? '').split(','));
    return Array.from({ length: Number(r['chunk_count']) }, (_, i) => String(i))
      .filter((seq) => !have.has(seq))
      .map((seq) => `${String(r['id'])}:${seq}`);
  });
}

/** One part as a change, or null when its file has been purged. */
export async function chunkChange(db: SqlRunner, id: string): Promise<SyncChange | null> {
  const [row] = await db.query('SELECT * FROM attachment_chunks WHERE id = ?', [id]);
  if (!row) return null;
  return {
    entityType: CHUNK,
    entityId: id,
    hlc: String(row['hlc']),
    originDeviceId: '',
    row,
  };
}

async function upsertRow(
  tx: SqlRunner,
  table: string,
  pk: readonly string[],
  row: Readonly<Record<string, SqlValue>>,
): Promise<void> {
  const names = Object.keys(row);
  const updates = names
    .filter((n) => !pk.includes(n))
    .map((n) => `"${n}" = excluded."${n}"`)
    .join(', ');
  await tx.exec(
    `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})
     ON CONFLICT(${pk.map((k) => `"${k}"`).join(', ')}) DO UPDATE SET ${updates}`,
    names.map((n) => row[n] ?? null),
  );
}

/**
 * Every synced row as a change, parents first, without the bytes of files (`chunkIds`). Wi-Fi "Merge" sends this whole set: applying it
 * is idempotent, so two devices need no cursor of what the other has seen (DESIGN.md §9.3.1).
 */
export function allChanges(db: SqlRunner): Promise<SyncChange[]> {
  return readChanges(db, null);
}

/** The rows with these keys (entity type to keys) as they are now, parents first. */
export async function changesFor(
  db: SqlRunner,
  keys: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<SyncChange[]> {
  return readChanges(db, keys);
}

async function readChanges(
  db: SqlRunner,
  only: ReadonlyMap<string, ReadonlySet<string>> | null,
): Promise<SyncChange[]> {
  const [state] = await db.query('SELECT device_id FROM device_state WHERE id = 1');
  const origin = String(state?.['device_id'] ?? '');
  const out: SyncChange[] = [];
  for (const entityType of ORDER) {
    const wanted = only?.get(entityType);
    if (only && !wanted?.size) continue;
    const table = TABLES[entityType] as string;
    const pk = PK[table] ?? ['id'];
    const keySql = pk.map((k) => `"${k}"`).join(` || '|' || `);
    const list = wanted ? JSON.stringify([...wanted]) : null;
    const clocks = new Map<string, Record<string, string>>();
    for (const r of await db.query(
      `SELECT entity_id, field, hlc FROM field_clocks WHERE entity_type = ?1
         AND (?2 IS NULL OR entity_id IN (SELECT value FROM json_each(?2)))`,
      [entityType, list],
    )) {
      const id = String(r['entity_id']);
      const m = clocks.get(id) ?? {};
      m[String(r['field'])] = String(r['hlc']);
      clocks.set(id, m);
    }
    // A diary goes before its pages, so a set cut into parts never sends a page first.
    const order = table === 'notes' ? ' ORDER BY book_id IS NOT NULL' : '';
    for (const row of await db.query(
      `SELECT * FROM "${table}"
       WHERE ?1 IS NULL OR ${keySql} IN (SELECT value FROM json_each(?1))${order}`,
      [list],
    )) {
      const entityId = pk.map((k) => String(row[k])).join('|');
      const hlc = String(row['hlc']);
      const sent = rowToSend(entityType, row);
      // A clock newer than its row would be refused by the other side; it cannot happen
      // through this module, so drop it rather than fail the whole sync.
      const fields = Object.fromEntries(
        Object.entries(clocks.get(entityId) ?? {}).filter(([n, h]) => h <= hlc && n in sent),
      );
      out.push({ entityType, entityId, hlc, originDeviceId: origin, row: sent, fields });
    }
  }
  return out;
}

/** What the consent screen shows for one side (DESIGN.md §9.3 step 1). */
export async function syncCounts(db: SqlRunner): Promise<{
  projects: number;
  tasks: number;
  notes: number;
  newestChangeUtc: number | null;
}> {
  const [r] = await db.query(
    `SELECT
       (SELECT count(*) FROM projects WHERE deleted_at_utc IS NULL) AS projects,
       (SELECT count(*) FROM tasks WHERE deleted_at_utc IS NULL) AS tasks,
       (SELECT count(*) FROM notes WHERE deleted_at_utc IS NULL AND kind <> 'page') AS notes,
       (SELECT max(changed_at_utc) FROM sync_changelog WHERE ${NOT_FIRST_USE}) AS newest`,
  );
  return {
    projects: Number(r?.['projects'] ?? 0),
    tasks: Number(r?.['tasks'] ?? 0),
    notes: Number(r?.['notes'] ?? 0),
    newestChangeUtc: r?.['newest'] == null ? null : Number(r['newest']),
  };
}

/** What a person counts, for saying what a sync moved. Trashed rows are left out. */
export async function dataSummary(
  db: SqlRunner,
): Promise<{ projects: number; tasks: number; habits: number; notes: number }> {
  const [r] = await db.query(
    `SELECT
       (SELECT count(*) FROM projects WHERE deleted_at_utc IS NULL) AS projects,
       (SELECT count(*) FROM tasks WHERE deleted_at_utc IS NULL AND kind = 'once') AS tasks,
       (SELECT count(*) FROM tasks WHERE deleted_at_utc IS NULL AND kind = 'recurring') AS habits,
       (SELECT count(*) FROM notes WHERE deleted_at_utc IS NULL AND kind <> 'page') AS notes`,
  );
  return {
    projects: Number(r?.['projects'] ?? 0),
    tasks: Number(r?.['tasks'] ?? 0),
    habits: Number(r?.['habits'] ?? 0),
    notes: Number(r?.['notes'] ?? 0),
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

/** The table behind a synced entity type, or undefined for a type that does not sync. */
export function syncedTable(entityType: string): string | undefined {
  return TABLES[entityType];
}

/** Every table whose rows sync, the parts of files left out. */
export const SYNCED_TABLES: readonly string[] = Object.values(TABLES);
