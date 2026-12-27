/**
 * The storage half of cloud sync (DESIGN.md §9.3): the outbox of numbered batches, how far
 * each other device has been read, and the first connect. Encryption and the network are the
 * platform's; batches cross this boundary as JSON text.
 */
import type { SqlRunner, SqliteExecutor } from './driver.js';
import {
  allChanges,
  applyRemoteChanges,
  changesFor,
  CHUNK,
  chunkChange,
  chunkIds,
  FIRST_USE_KEY,
  hasContent,
  NOT_FIRST_USE,
  rowKey,
  SYNCED_TABLES,
  syncedTable,
  type SyncChange,
} from './sync.js';

/** Plaintext per batch, so one batch also fits the smallest backend object (byo-backend.md). */
export const CLOUD_BATCH_BYTES = 512 * 1024;

export interface CloudBatch {
  readonly deviceId: string;
  readonly seq: number;
  readonly changes: readonly SyncChange[];
}

/** A decrypted batch came from another device: its envelope is checked before any use. */
export function parseCloudPayload(text: string): SyncChange[] {
  const bad = () => new Error('sync: a cloud batch is not readable');
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw bad();
  }
  if (!Array.isArray(v)) throw bad();
  for (const item of v as unknown[]) {
    const c = item as Record<string, unknown> | null;
    if (
      !c ||
      typeof c['entityType'] !== 'string' ||
      typeof c['entityId'] !== 'string' ||
      typeof c['hlc'] !== 'string' ||
      typeof c['originDeviceId'] !== 'string' ||
      typeof c['row'] !== 'object' ||
      c['row'] === null ||
      (c['fields'] !== undefined && (typeof c['fields'] !== 'object' || c['fields'] === null))
    )
      throw bad();
  }
  return v as SyncChange[];
}

/** This device's id in the cloud store, or null until it has finished connecting. */
export async function cloudDeviceId(db: SqlRunner): Promise<string | null> {
  const [r] = await db.query('SELECT device_id FROM cloud_state WHERE id = 1');
  return r ? String(r['device_id']) : null;
}

/** The answer to the "Connecting sync" screen. */
export type CloudStart = 'merge' | 'use_cloud' | 'keep_local';

/**
 * Finishes a connect in one transaction. `merge` applies the cloud's batches and uploads every
 * local row; `use_cloud` replaces the synced tables with the batches and uploads nothing;
 * `keep_local` uploads every local row (the caller has emptied the store). Outbox entries from
 * before the connect are superseded in all three cases (DESIGN.md §9.3 step 5).
 */
export async function startCloudSync(
  db: SqliteExecutor,
  deviceId: string,
  start: CloudStart,
  batches: readonly CloudBatch[],
  nowUtc: number,
): Promise<number> {
  if (start === 'use_cloud' && !hasContent(batches))
    throw new Error('sync: refusing to replace this device with an empty cloud copy');
  const incoming = start === 'keep_local' ? [] : batches;
  return applyRemoteChanges(
    db,
    incoming.flatMap((b) => b.changes),
    {
      before: async (tx) => {
        if (start !== 'use_cloud') return;
        // Children first: ON DELETE RESTRICT is checked at once, even with deferred keys.
        // `attachment_chunks` stay: this copy's were stored just before, and parts without a
        // file are cleared at the next start.
        for (const table of [
          'reminder_firings',
          'attachments',
          'project_links',
          'xp_awards',
          'reminders',
          'task_occurrences',
          'subtasks',
          'notes',
          'tasks',
          'milestones',
          'projects',
          'field_clocks',
        ])
          await tx.exec(`DELETE FROM "${table}"`);
      },
      after: async (tx) => {
        await tx.exec('DELETE FROM cloud_outbox');
        await tx.exec('DELETE FROM cloud_cursors');
        await tx.exec('DELETE FROM cloud_state');
        await tx.exec(
          'INSERT INTO cloud_state (id, device_id, next_seq, full_upload) VALUES (1, ?, 1, ?)',
          [deviceId, start === 'use_cloud' ? 0 : 1],
        );
        await advanceCursors(tx, incoming);
        await tx.exec('UPDATE sync_changelog SET synced_at_utc = ? WHERE synced_at_utc IS NULL', [
          nowUtc,
        ]);
      },
    },
  );
}

async function advanceCursors(tx: SqlRunner, batches: readonly CloudBatch[]): Promise<void> {
  for (const b of batches)
    await tx.exec(
      `INSERT INTO cloud_cursors (device_id, last_seq) VALUES (?, ?)
       ON CONFLICT(device_id) DO UPDATE SET last_seq = excluded.last_seq
       WHERE excluded.last_seq > cloud_cursors.last_seq`,
      [b.deviceId, b.seq],
    );
}

/** Device id to the last batch applied from it. */
export async function cloudCursors(db: SqlRunner): Promise<Record<string, number>> {
  const rows = await db.query('SELECT device_id, last_seq FROM cloud_cursors');
  return Object.fromEntries(rows.map((r) => [String(r['device_id']), Number(r['last_seq'])]));
}

/** Merges pulled batches and moves their cursors in the same transaction. */
export function applyCloudBatches(
  db: SqliteExecutor,
  batches: readonly CloudBatch[],
): Promise<number> {
  return applyRemoteChanges(
    db,
    batches.flatMap((b) => b.changes),
    { after: (tx) => advanceCursors(tx, batches) },
  );
}

/**
 * Call after rows arrived by another transport: they are not in the outbox, so the next
 * upload must send everything. Does nothing on a device without cloud sync.
 */
export async function requestCloudFullUpload(db: SqlRunner): Promise<void> {
  await db.exec('UPDATE cloud_state SET full_upload = 1');
}

/**
 * Moves unsent changes into numbered batches, in one transaction. Numbers and contents are
 * fixed here, before any upload, so a retry after a crash re-sends the same batch under the
 * same number.
 */
export async function stageCloudOutbox(
  db: SqliteExecutor,
  nowUtc: number,
  maxBytes = CLOUD_BATCH_BYTES,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [state] = await tx.query('SELECT next_seq, full_upload FROM cloud_state WHERE id = 1');
    if (!state) throw new Error('sync: cloud sync is not connected');
    const [top] = await tx.query(
      'SELECT max(seq) AS seq FROM sync_changelog WHERE synced_at_utc IS NULL',
    );
    const upto = top?.['seq'] == null ? null : Number(top['seq']);
    const full = Number(state['full_upload']) === 1;
    if (!full && upto === null) return;

    const { rows, parts } =
      full || upto === null
        ? { rows: await allChanges(tx), parts: await chunkIds(tx) }
        : await changedRows(tx, upto);
    let seq = Number(state['next_seq']);
    for (const payload of [...cut(rows, maxBytes), ...partPayloads(parts)]) {
      await tx.exec('INSERT INTO cloud_outbox (seq, payload) VALUES (?, ?)', [seq, payload]);
      seq += 1;
    }
    await tx.exec('UPDATE cloud_state SET next_seq = ?, full_upload = 0 WHERE id = 1', [seq]);
    if (upto !== null)
      await tx.exec(
        'UPDATE sync_changelog SET synced_at_utc = ? WHERE synced_at_utc IS NULL AND seq <= ?',
        [nowUtc, upto],
      );
  });
}

/**
 * The rows the outbox entries are about, as they are now and with their field clocks (an
 * outbox entry alone has none, and would merge as last-writer-wins per row). A row that has
 * been purged since goes as the entry recorded it.
 */
async function changedRows(
  tx: SqlRunner,
  upto: number,
): Promise<{ rows: SyncChange[]; parts: string[] }> {
  const pending = new Map<string, SyncChange>();
  const keys = new Map<string, Set<string>>();
  const parts: string[] = [];
  const entries = await tx.query(
    `SELECT entity_type, entity_id, changed_fields_json, hlc, origin_device_id
     FROM sync_changelog WHERE synced_at_utc IS NULL AND seq <= ? ORDER BY seq`,
    [upto],
  );
  for (const e of entries) {
    const entityType = String(e['entity_type']);
    if (entityType === CHUNK) {
      parts.push(String(e['entity_id']));
      continue;
    }
    const table = syncedTable(entityType);
    if (!table) continue;
    const row = JSON.parse(String(e['changed_fields_json'])) as SyncChange['row'];
    const entityId = rowKey(table, row);
    const of = keys.get(entityType) ?? new Set();
    keys.set(entityType, of.add(entityId));
    pending.set(`${entityType}\n${entityId}`, {
      entityType,
      entityId,
      hlc: String(e['hlc']),
      originDeviceId: String(e['origin_device_id']),
      row,
    });
  }
  const out: SyncChange[] = [];
  for (const r of await changesFor(tx, keys))
    if (pending.delete(`${r.entityType}\n${r.entityId}`)) out.push(r);
  return { rows: [...out, ...pending.values()], parts };
}

/** Parts per batch: two of the largest still fit `CLOUD_BATCH_BYTES`. */
const PARTS_PER_BATCH = 2;

/**
 * Batches of file parts name them instead of holding a second copy of their bytes. Parts never
 * change, so `cloudPayload` builds the same text every time a batch is sent again.
 */
function partPayloads(ids: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += PARTS_PER_BATCH)
    out.push(JSON.stringify({ parts: ids.slice(i, i + PARTS_PER_BATCH) }));
  return out;
}

/** The changes to send for a staged batch, as JSON. */
export async function cloudPayload(db: SqlRunner, staged: string): Promise<string> {
  if (!staged.startsWith('{')) return staged;
  const { parts } = JSON.parse(staged) as { parts: string[] };
  const changes: SyncChange[] = [];
  for (const id of parts) {
    const c = await chunkChange(db, id);
    if (c) changes.push(c);
  }
  return JSON.stringify(changes);
}

function cut(changes: readonly SyncChange[], maxBytes: number): string[] {
  const enc = new TextEncoder();
  const out: string[] = [];
  let part: string[] = [];
  let size = 2;
  for (const c of changes) {
    const json = JSON.stringify(c);
    const bytes = enc.encode(json).length + 1;
    if (part.length && size + bytes > maxBytes) {
      out.push(`[${part.join(',')}]`);
      part = [];
      size = 2;
    }
    part.push(json);
    size += bytes;
  }
  if (part.length) out.push(`[${part.join(',')}]`);
  return out;
}

/** How many rows are waiting to be uploaded, for "3 changes not synced". */
export async function cloudPendingCount(db: SqlRunner): Promise<number> {
  const [state] = await db.query('SELECT full_upload FROM cloud_state WHERE id = 1');
  if (!state) return 0;
  const [staged] = await db.query(
    // A batch of file parts counts as one: "4 changes" should not grow with a picture's size.
    `SELECT coalesce(sum(CASE json_type(payload) WHEN 'array' THEN json_array_length(payload) ELSE 1 END), 0) AS n
     FROM cloud_outbox`,
  );
  let n = Number(staged?.['n'] ?? 0);
  if (Number(state['full_upload']) === 1) {
    for (const table of SYNCED_TABLES) {
      const [r] = await db.query(`SELECT count(*) AS n FROM "${table}"`);
      n += Number(r?.['n'] ?? 0);
    }
    const [hidden] = await db.query(
      `SELECT count(*) AS n FROM xp_awards WHERE source_key LIKE '${FIRST_USE_KEY}%'`,
    );
    return n - Number(hidden?.['n'] ?? 0);
  }
  const rows = await db.query(
    `SELECT entity_type, count(DISTINCT entity_id) AS n FROM sync_changelog
     WHERE synced_at_utc IS NULL AND ${NOT_FIRST_USE} GROUP BY entity_type`,
  );
  for (const r of rows) if (syncedTable(String(r['entity_type']))) n += Number(r['n']);
  return n;
}

/** The newest local change, to tell later whether anything was edited since. */
export async function changelogTop(db: SqlRunner): Promise<number> {
  const [top] = await db.query(`SELECT max(seq) AS seq FROM sync_changelog WHERE ${NOT_FIRST_USE}`);
  return Number(top?.['seq'] ?? 0);
}

/** Everything on this device as batches, for a store that is being moved to. */
export interface CloudSnapshot {
  /** Staged batches: pass each through `cloudPayload` when it is sent. */
  readonly payloads: readonly string[];
  /** The last local change the payloads include. */
  readonly upTo: number;
}

export function cloudSnapshot(
  db: SqliteExecutor,
  maxBytes = CLOUD_BATCH_BYTES,
): Promise<CloudSnapshot> {
  return db.transaction(async (tx) => {
    const [top] = await tx.query('SELECT max(seq) AS seq FROM sync_changelog');
    return {
      payloads: [...cut(await allChanges(tx), maxBytes), ...partPayloads(await chunkIds(tx))],
      upTo: Number(top?.['seq'] ?? 0),
    };
  });
}

/** Where this device stands in a store it has just moved to. */
export interface CloudMoved {
  readonly deviceId: string;
  readonly nextSeq: number;
  /** From the snapshot that was uploaded; later changes are still to be sent. */
  readonly upTo: number;
  readonly cursors: Readonly<Record<string, number>>;
}

/**
 * Points this database at the store it moved to, in one transaction. Repeating it is safe,
 * so a move interrupted right after the switch can finish on the next start.
 */
export async function adoptCloudStore(
  db: SqliteExecutor,
  moved: CloudMoved,
  nowUtc: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.exec('DELETE FROM cloud_outbox');
    await tx.exec('DELETE FROM cloud_cursors');
    await tx.exec('DELETE FROM cloud_state');
    await tx.exec(
      'INSERT INTO cloud_state (id, device_id, next_seq, full_upload) VALUES (1, ?, ?, 0)',
      [moved.deviceId, moved.nextSeq],
    );
    for (const [deviceId, seq] of Object.entries(moved.cursors))
      await tx.exec('INSERT INTO cloud_cursors (device_id, last_seq) VALUES (?, ?)', [
        deviceId,
        seq,
      ]);
    await tx.exec(
      'UPDATE sync_changelog SET synced_at_utc = ? WHERE synced_at_utc IS NULL AND seq <= ?',
      [nowUtc, moved.upTo],
    );
  });
}

/** How many batches are waiting for the store, for upload progress. */
export async function cloudBatchCount(db: SqlRunner): Promise<number> {
  const [r] = await db.query('SELECT count(*) AS n FROM cloud_outbox');
  return Number(r?.['n'] ?? 0);
}

/** The oldest batch the store has not confirmed yet. */
export async function nextCloudBatch(
  db: SqlRunner,
): Promise<{ seq: number; payload: string } | null> {
  const [r] = await db.query('SELECT seq, payload FROM cloud_outbox ORDER BY seq LIMIT 1');
  return r
    ? { seq: Number(r['seq']), payload: await cloudPayload(db, String(r['payload'])) }
    : null;
}

/** Call only after the store confirmed the batch. */
export async function cloudBatchSent(db: SqlRunner, seq: number): Promise<void> {
  await db.exec('DELETE FROM cloud_outbox WHERE seq = ?', [seq]);
}
