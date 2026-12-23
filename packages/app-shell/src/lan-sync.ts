import { consentPlan } from '@azu/core';
import {
  allChanges,
  applyRemoteChanges,
  chunkChange,
  dataSummary,
  missingChunkIds,
  requestCloudFullUpload,
  syncCounts,
  type SqliteExecutor,
  type SyncChange,
} from '@azu/storage-sqlite';
import type {
  AccountResult,
  LanSyncApi,
  SyncChoice,
  SyncCounts,
  SyncOutcome,
  SyncSessionApi,
  ValueResult,
} from '@azu/ui';

/**
 * The open channel's raw operations (Rust `sync_send`, `sync_recv`, `sync_send_copy`,
 * `sync_receive_copy`). Whole-profile copies never pass through here as bytes.
 */
export interface LanWire {
  /** Tells Rust this device's person agreed; it sends no copy and no sync link before. */
  approve(): Promise<void>;
  send(message: string): Promise<void>;
  recv(waitMs: number): Promise<string>;
  /** True when the other device said it saved the copy; false when it is too old to say. */
  sendCopy(): Promise<boolean>;
  /** Replaces this profile's data with the other device's copy. */
  receiveCopy(): Promise<void>;
}

/** The other person may still be reading the consent screen. */
const DECISION_WAIT_MS = 10 * 60 * 1000;
const STEP_WAIT_MS = 60 * 1000;
const BATCH = 200;
/** One message may be 16 MiB (Rust `MAX_FRAME`); smaller ones also keep a phone's memory low. */
const BATCH_CHARS = 4 << 20;
/** Parts of files per message, each at most 256 KiB. */
const PARTS = 8;
/** More parts than the largest profile can have. */
const MAX_WANTED = 10_000;
/** Applying a batch on a slow phone can take a while; the sender waits this long for it. */
const APPLY_WAIT_MS = 5 * 60 * 1000;

type Msg =
  | { t: 'counts'; counts: SyncCounts }
  | { t: 'choice'; choice: SyncChoice | 'cancel' | 'nothing' }
  | { t: 'rows'; rows: SyncChange[]; last: boolean }
  | { t: 'ack' }
  /** All rows were sent: which parts of files are missing? */
  | { t: 'wants' }
  | { t: 'want'; ids: string[] }
  | { t: 'done'; applied: number };

class ProtocolError extends Error {}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Messages come off the network: every shape is checked before use. */
function parse(text: string): Msg {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new ProtocolError('The other device sent something unreadable.');
  }
  const o = v as Record<string, unknown> | null;
  if (o && o['t'] === 'counts') {
    const c = o['counts'] as Record<string, unknown> | null;
    const newest = c?.['newestChangeUtc'];
    if (
      c &&
      isCount(c['projects']) &&
      isCount(c['tasks']) &&
      isCount(c['notes']) &&
      (newest === null || isCount(newest))
    )
      return { t: 'counts', counts: c as unknown as SyncCounts };
  }
  if (
    o &&
    o['t'] === 'choice' &&
    ['merge', 'use_other', 'keep_this', 'cancel', 'nothing'].includes(String(o['choice']))
  )
    return o as unknown as Msg;
  if (o && o['t'] === 'rows' && Array.isArray(o['rows']) && typeof o['last'] === 'boolean') {
    // applyRemoteChanges validates each row against the schema; here only the envelope.
    for (const r of o['rows'] as unknown[]) {
      const c = r as Record<string, unknown> | null;
      if (
        !c ||
        typeof c['entityType'] !== 'string' ||
        typeof c['entityId'] !== 'string' ||
        typeof c['hlc'] !== 'string' ||
        typeof c['originDeviceId'] !== 'string' ||
        typeof c['row'] !== 'object' ||
        c['row'] === null
      )
        throw new ProtocolError('The other device sent a bad row.');
    }
    return o as unknown as Msg;
  }
  if (o && o['t'] === 'ack') return { t: 'ack' };
  if (o && o['t'] === 'wants') return { t: 'wants' };
  if (
    o &&
    o['t'] === 'want' &&
    Array.isArray(o['ids']) &&
    o['ids'].length <= MAX_WANTED &&
    o['ids'].every((id) => typeof id === 'string')
  )
    return o as unknown as Msg;
  if (o && o['t'] === 'done' && isCount(o['applied'])) return o as unknown as Msg;
  throw new ProtocolError('The other device sent an unexpected message.');
}

async function expect<T extends Msg['t']>(
  wire: LanWire,
  t: T,
  waitMs = STEP_WAIT_MS,
): Promise<Extract<Msg, { t: T }>> {
  const m = parse(await wire.recv(waitMs));
  if (m.t !== t) throw new ProtocolError('The other device is out of step.');
  return m as Extract<Msg, { t: T }>;
}

const send = (wire: LanWire, m: Msg) => wire.send(JSON.stringify(m));

async function sendRows(wire: LanWire, db: SqliteExecutor): Promise<void> {
  const batch = async (rows: SyncChange[], last: boolean) => {
    await send(wire, { t: 'rows', rows, last });
    // One batch in flight: the next waits until the other side has applied this one, so a
    // slow phone never leaves this side stuck in a full socket buffer.
    await expect(wire, 'ack', APPLY_WAIT_MS);
  };
  let rows: SyncChange[] = [];
  let chars = 0;
  for (const c of await allChanges(db)) {
    const size = JSON.stringify(c).length;
    if (rows.length === BATCH || (rows.length && chars + size > BATCH_CHARS)) {
      await batch(rows, false);
      rows = [];
      chars = 0;
    }
    rows.push(c);
    chars += size;
  }
  await batch(rows, false);
  // Files are large and never change, so only the parts the other side lacks are sent.
  await send(wire, { t: 'wants' });
  const { ids } = await expect(wire, 'want');
  for (let i = 0; i < ids.length || i === 0; i += PARTS) {
    const parts: SyncChange[] = [];
    for (const id of ids.slice(i, i + PARTS)) {
      const c = await chunkChange(db, id);
      if (c) parts.push(c);
    }
    await batch(parts, i + PARTS >= ids.length);
  }
}

async function receiveRows(wire: LanWire, db: SqliteExecutor): Promise<number> {
  let applied = 0;
  for (;;) {
    const m = parse(await wire.recv(STEP_WAIT_MS));
    if (m.t === 'wants') {
      await send(wire, { t: 'want', ids: (await missingChunkIds(db)).slice(0, MAX_WANTED) });
      continue;
    }
    if (m.t !== 'rows') throw new ProtocolError('The other device is out of step.');
    // Parents are sent first, so each batch applies on its own.
    if (m.rows.length) applied += await applyRemoteChanges(db, m.rows);
    await send(wire, { t: 'ack' });
    if (m.last) return applied;
  }
}

/** The choice as the other side sees it: "use the other device" swaps meaning. */
const mirrored = (c: SyncChoice): SyncChoice =>
  c === 'use_other' ? 'keep_this' : c === 'keep_this' ? 'use_other' : 'merge';

/**
 * One sync between two devices with the same profile (DESIGN.md §9.3 "Connecting sync").
 * Each side's person allows the other device before anything about this profile is sent to
 * it; counts then go both ways; the scanning side's person decides; then a merge
 * (both send every row, both apply through the LWW merge) or a full copy one way (with the
 * automatic local backup on the receiving side).
 */
export async function runSyncSession(
  wire: LanWire,
  db: SqliteExecutor,
  scanned: boolean,
  decide: (mine: SyncCounts, theirs: SyncCounts) => Promise<SyncChoice | null>,
  approve: () => Promise<boolean>,
): Promise<SyncOutcome> {
  const done = async (
    choice: SyncOutcome['choice'],
    applied = 0,
    sent = 0,
  ): Promise<SyncOutcome> => ({ choice, applied, sent, totals: await dataSummary(db) });
  const mine = await syncCounts(db);
  let theirs: SyncCounts;
  if (scanned) {
    if (!(await approve())) {
      await send(wire, { t: 'choice', choice: 'cancel' });
      return done('cancelled');
    }
    await wire.approve();
    await send(wire, { t: 'counts', counts: mine });
    // The other person may be a while allowing this device.
    const answer = parse(await wire.recv(DECISION_WAIT_MS));
    if (answer.t === 'choice' && answer.choice === 'cancel') return done('declined');
    if (answer.t !== 'counts') throw new ProtocolError('The other device is out of step.');
    theirs = answer.counts;
  } else {
    const first = parse(await wire.recv(DECISION_WAIT_MS));
    if (first.t === 'choice' && first.choice === 'cancel') return done('declined');
    if (first.t !== 'counts') throw new ProtocolError('The other device is out of step.');
    theirs = first.counts;
    if (!(await approve())) {
      await send(wire, { t: 'choice', choice: 'cancel' });
      return done('cancelled');
    }
    await wire.approve();
    await send(wire, { t: 'counts', counts: mine });
  }

  let choice: SyncChoice | 'cancel' | 'nothing';
  if (scanned) {
    const plan = consentPlan(mine, theirs);
    if (plan.kind === 'nothing_to_do') choice = 'nothing';
    else if (plan.kind === 'apply_silently') choice = 'use_other';
    else choice = (await decide(mine, theirs)) ?? 'cancel';
    await send(wire, { t: 'choice', choice });
  } else {
    const c = (await expect(wire, 'choice', DECISION_WAIT_MS)).choice;
    choice = c === 'cancel' || c === 'nothing' ? c : mirrored(c);
  }
  if (choice === 'cancel') return done('cancelled');
  if (choice === 'nothing') return done('nothing');

  let applied = 0;
  // The scanning side always goes first, so both ends agree on the order.
  const sendFirst = scanned;
  if (choice === 'merge') {
    if (sendFirst) {
      await sendRows(wire, db);
      applied = await receiveRows(wire, db);
    } else {
      applied = await receiveRows(wire, db);
      await sendRows(wire, db);
    }
    // These rows never passed through the outbox; cloud sync, if on, must send them too.
    if (applied > 0) await requestCloudFullUpload(db);
  } else if (choice === 'keep_this') {
    await wire.sendCopy();
  } else {
    await wire.receiveCopy();
  }

  let sent: number;
  if (sendFirst) {
    await send(wire, { t: 'done', applied });
    sent = (await expect(wire, 'done')).applied;
  } else {
    sent = (await expect(wire, 'done')).applied;
    await send(wire, { t: 'done', applied });
  }
  return done(choice, applied, sent);
}

function failure(e: unknown): Extract<AccountResult, { ok: false }> {
  if (e instanceof ProtocolError) return { ok: false, code: 'protocol', message: e.message };
  const r = e as { code?: unknown; message?: unknown } | null;
  if (r && typeof r.code === 'string' && typeof r.message === 'string')
    return { ok: false, code: r.code, message: r.message };
  return { ok: false, code: 'internal', message: String(e) };
}

/** The open profile's sync api over a LAN wire and this profile's database. */
export function syncSessionApi(lan: LanSyncApi, wire: LanWire, db: SqliteExecutor): SyncSessionApi {
  return {
    lan,
    async run(scanned, decide, approve): Promise<ValueResult<SyncOutcome>> {
      try {
        return { ok: true, value: await runSyncSession(wire, db, scanned, decide, approve) };
      } catch (e) {
        await lan.stop();
        return failure(e);
      }
    },
    async sendProfile() {
      try {
        const moved = await dataSummary(db);
        // Reached only from the person's "Send profile".
        await wire.approve();
        const confirmed = await wire.sendCopy();
        return { ok: true, value: { moved, confirmed } };
      } catch (e) {
        await lan.stop();
        return failure(e);
      }
    },
  };
}
