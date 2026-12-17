import {
  applyCloudBatches,
  cloudBatchCount,
  cloudBatchSent,
  cloudCursors,
  cloudDeviceId,
  cloudPendingCount,
  nextCloudBatch,
  parseCloudPayload,
  stageCloudOutbox,
  startCloudSync,
  syncCounts,
  type CloudBatch,
  type CloudStart,
  type SqliteExecutor,
} from '@azu/storage-sqlite';
import type {
  AccountResult,
  CloudDeviceCode,
  CloudSyncApi,
  CloudUnlocked,
  CloudView,
  SyncChoice,
  SyncCounts,
  ValueResult,
} from '@azu/ui';

/**
 * The native half of cloud sync (Rust `cloud_*` commands). It owns sign-in, tokens, keys,
 * encryption and the network; batches cross as plaintext JSON.
 */
export interface CloudWire {
  status(): Promise<CloudNativeStatus>;
  connect(): Promise<void>;
  cancel(): Promise<void>;
  lookup(): Promise<boolean>;
  /**
   * Unwraps the cloud copy's key with a code or recovery key, or with the key a Wi-Fi import
   * brought (`null`), or prepares a new one. Stores nothing yet.
   */
  unlock(secret: string | null): Promise<{ readonly canReplace: boolean }>;
  /** Other devices' batches after `cursors`. */
  pull(cursors: Readonly<Record<string, number>>): Promise<{
    readonly batches: readonly { deviceId: string; seq: number; payload: string }[];
    /** How many devices have a batch that is missing or does not decrypt. */
    readonly problems: number;
  }>;
  /**
   * Makes the unlocked key this device's and returns its new device id in the store.
   * `replace` first deletes the cloud copy and starts a new one.
   */
  activate(replace: boolean): Promise<string>;
  /** Saves a local copy of this profile like the one made before a restore. */
  backupLocal(): Promise<void>;
  push(seq: number, payload: string): Promise<void>;
  addDeviceCode(password: string): Promise<{ readonly code: string; readonly expiresAtMs: number }>;
  disconnect(): Promise<void>;
}

export type CloudNativeStatus =
  | { readonly state: 'unavailable' | 'disconnected' }
  | { readonly state: 'signinNeeded'; readonly account: string }
  | { readonly state: 'connected'; readonly account: string; readonly joined: boolean }
  | { readonly state: 'ready'; readonly account: string; readonly deviceId: string };

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** With Auto-sync on, upload this long after the last local change (DESIGN.md §9.3). */
export const AFTER_CHANGE_MS = 30_000;

const START: Record<SyncChoice, CloudStart> = {
  merge: 'merge',
  use_other: 'use_cloud',
  keep_this: 'keep_local',
};

const UNREADABLE = {
  code: 'unreadable',
  message:
    'Some of the data in Google Drive could not be read. Nothing from it was applied. Try again later.',
};

type DeviceLabel = 'phone' | 'PC';

function failure(e: unknown): Extract<AccountResult, { ok: false }> {
  const r = e as { code?: unknown; message?: unknown } | null;
  if (r && typeof r.code === 'string' && typeof r.message === 'string')
    return { ok: false, code: r.code, message: r.message };
  return { ok: false, code: 'internal', message: e instanceof Error ? e.message : String(e) };
}

interface Received extends CloudBatch {
  readonly from: DeviceLabel | null;
}

/** A batch travels as `{ from, changes }`; both parts are untrusted. */
function decode(
  batches: readonly { deviceId: string; seq: number; payload: string }[],
): Received[] {
  return batches.map((b) => {
    let v: unknown;
    try {
      v = JSON.parse(b.payload);
    } catch {
      v = null;
    }
    const o = v as { from?: unknown; changes?: unknown } | null;
    return {
      deviceId: b.deviceId,
      seq: b.seq,
      from: o?.from === 'phone' || o?.from === 'PC' ? o.from : null,
      changes: parseCloudPayload(JSON.stringify(o?.changes ?? null)),
    };
  });
}

function updatedNote(applied: number, batches: readonly Received[]): string {
  const from = new Set(batches.map((b) => b.from));
  const [only] = from;
  const who = from.size === 1 && only ? `your ${only}` : 'your other devices';
  return `Updated from Drive: ${String(applied)} ${applied === 1 ? 'change' : 'changes'} from ${who}`;
}

/** What the cloud copy holds, for the consent screen: the newest version of each row. */
export function countBatches(batches: readonly CloudBatch[]): SyncCounts {
  const newest = new Map<string, CloudBatch['changes'][number]>();
  let newestMs: number | null = null;
  for (const b of batches)
    for (const c of b.changes) {
      const key = `${c.entityType}\n${c.entityId}`;
      const seen = newest.get(key);
      if (!seen || c.hlc > seen.hlc) newest.set(key, c);
      const ms = Number(c.hlc.slice(0, 13));
      if (Number.isSafeInteger(ms) && (newestMs === null || ms > newestMs)) newestMs = ms;
    }
  const live = { project: 0, task: 0, note: 0 };
  for (const c of newest.values())
    if (c.row['deleted_at_utc'] == null && Object.hasOwn(live, c.entityType))
      live[c.entityType as keyof typeof live] += 1;
  return { projects: live.project, tasks: live.task, notes: live.note, newestChangeUtc: newestMs };
}

interface Prefs {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/**
 * Cloud sync for the open profile over a native wire and this profile's database. Downloads
 * run on `start` and `check`; uploads run on `syncNow`, and by themselves only with Auto-sync
 * on. There is no polling.
 */
export function createCloudSync(deps: {
  readonly wire: CloudWire;
  readonly db: SqliteExecutor;
  readonly nowUtc: () => number;
  /** Device-local: the Auto-sync switch and the time of the last sync. */
  readonly prefs: Prefs;
  readonly profileKey: string;
  /** How other devices' notes name this one. */
  readonly deviceLabel: DeviceLabel;
  readonly timers?: Timers;
}): CloudSyncApi & {
  start(): Promise<void>;
  noteLocalChange(): void;
} {
  const { wire, db, prefs } = deps;
  const timers: Timers = deps.timers ?? {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => {
      clearTimeout(h as ReturnType<typeof setTimeout>);
    },
  };
  const autoKey = `azu.cloud.auto.${deps.profileKey}`;
  const lastKey = `azu.cloud.last.${deps.profileKey}`;
  let view: CloudView = { state: 'loading' };
  const listeners = new Set<() => void>();
  const rowListeners = new Set<() => void>();
  /** What `unlock` downloaded, waiting for the person's choice. */
  let pulled: Received[] | null = null;
  /** One exchange with the cloud at a time; later ones wait their turn. */
  let queue: Promise<unknown> = Promise.resolve();
  let timer: unknown = null;

  // Read through a function after an await: the view may have changed meanwhile.
  const current = (): CloudView => view;
  const show = (next: CloudView) => {
    view = next;
    for (const l of listeners) l();
  };
  const patch = (p: Partial<Extract<CloudView, { state: 'ready' }>>) => {
    const v = current();
    if (v.state === 'ready') show({ ...v, ...p });
  };
  const remoteRows = () => {
    for (const l of rowListeners) l();
  };
  const exclusive = <T>(f: () => Promise<T>): Promise<T> => {
    const run = queue.then(f, f);
    queue = run.catch(() => undefined);
    return run;
  };
  const stopTimer = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  const lastSynced = (): number | null => {
    const n = Number(prefs.get(lastKey) ?? NaN);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  };

  async function refresh(): Promise<void> {
    const s = await wire.status();
    if (!('account' in s)) {
      show({ state: s.state });
    } else if (s.state === 'signinNeeded') {
      show({ state: 'signin_needed', account: s.account });
    } else if (s.state === 'ready' && s.deviceId === (await cloudDeviceId(db))) {
      const pending = await cloudPendingCount(db);
      const v = current();
      show({
        state: 'ready',
        account: s.account,
        syncing: false,
        activity: null,
        lastSyncedUtc: lastSynced(),
        error: null,
        note: null,
        ...(v.state === 'ready' ? v : {}),
        pending,
        autoSync: prefs.get(autoKey) === '1',
      });
    } else {
      // Also a restored profile: its database no longer knows what was sent or applied.
      show({ state: 'setup', account: s.account });
    }
  }

  async function download(): Promise<void> {
    patch({ activity: { phase: 'download' } });
    const r = await wire.pull(await cloudCursors(db));
    if (r.batches.length) {
      const batches = decode(r.batches);
      const applied = await applyCloudBatches(db, batches);
      if (applied > 0) {
        patch({ note: updatedNote(applied, batches) });
        remoteRows();
      }
    }
    if (r.problems > 0) throw Object.assign(new Error(UNREADABLE.message), UNREADABLE);
  }

  async function upload(): Promise<void> {
    await stageCloudOutbox(db, deps.nowUtc());
    const total = await cloudBatchCount(db);
    let done = 0;
    if (total > 0) patch({ activity: { phase: 'upload', done, total } });
    for (let b = await nextCloudBatch(db); b; b = await nextCloudBatch(db)) {
      // Deterministic, so a retry of this batch is byte for byte the same content.
      await wire.push(b.seq, `{"from":"${deps.deviceLabel}","changes":${b.payload}}`);
      await cloudBatchSent(db, b.seq);
      done += 1;
      patch({ activity: { phase: 'upload', done, total } });
    }
  }

  function exchange(withUpload: boolean): Promise<AccountResult> {
    return exclusive(async (): Promise<AccountResult> => {
      if (current().state !== 'ready')
        return { ok: false, code: 'not_ready', message: 'Connect sync first.' };
      patch({ syncing: true });
      try {
        if (withUpload) await upload();
        await download();
        const now = deps.nowUtc();
        prefs.set(lastKey, String(now));
        patch({
          syncing: false,
          activity: null,
          lastSyncedUtc: now,
          error: null,
          pending: await cloudPendingCount(db),
        });
        return { ok: true };
      } catch (e) {
        const f = failure(e);
        if (f.code === 'replaced') {
          // Another device chose "Keep this device's data": ask here again before anything moves.
          await refresh();
        }
        patch({
          syncing: false,
          activity: null,
          error: { code: f.code, message: f.message },
          pending: await cloudPendingCount(db),
        });
        return f;
      }
    });
  }

  function syncNow(): Promise<AccountResult> {
    stopTimer();
    return exchange(true);
  }

  async function prepare(secret: string | null): Promise<ValueResult<CloudUnlocked>> {
    pulled = null;
    try {
      const { canReplace } = await wire.unlock(secret);
      const r = await wire.pull({});
      if (r.problems > 0) return { ok: false, ...UNREADABLE };
      pulled = decode(r.batches);
      return {
        ok: true,
        value: { mine: await syncCounts(db), theirs: countBatches(pulled), canReplace },
      };
    } catch (e) {
      return failure(e);
    }
  }

  async function finish(choice: SyncChoice): Promise<AccountResult> {
    const batches = pulled;
    if (!batches) return { ok: false, code: 'not_ready', message: 'Enter the code again.' };
    pulled = null;
    try {
      if (choice === 'use_other') await wire.backupLocal();
      const deviceId = await wire.activate(choice === 'keep_this');
      const applied = await startCloudSync(db, deviceId, START[choice], batches, deps.nowUtc());
      if (applied > 0) remoteRows();
      await refresh();
    } catch (e) {
      await refresh().catch(() => undefined);
      return failure(e);
    }
    return syncNow();
  }

  return {
    view: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onRemoteRows(listener) {
      rowListeners.add(listener);
      return () => void rowListeners.delete(listener);
    },
    async start() {
      try {
        await refresh();
      } catch {
        show({ state: 'unavailable' });
        return;
      }
      if (current().state === 'ready') await exchange(false);
    },
    async check() {
      if (current().state === 'ready') await exchange(false);
    },
    noteLocalChange() {
      if (current().state !== 'ready') return;
      void cloudPendingCount(db).then((pending) => {
        patch({ pending });
      });
      stopTimer();
      if (prefs.get(autoKey) !== '1') return;
      timer = timers.set(() => {
        timer = null;
        void syncNow();
      }, AFTER_CHANGE_MS);
    },
    setAutoSync(on) {
      prefs.set(autoKey, on ? '1' : '0');
      patch({ autoSync: on });
      stopTimer();
      const v = current();
      if (on && v.state === 'ready' && v.pending > 0) void syncNow();
    },
    dismissNote() {
      patch({ note: null });
    },
    async connect() {
      try {
        await wire.connect();
        const s = await wire.status();
        await refresh();
        // The sync key came with the profile over Wi-Fi: nothing left to ask, so merge.
        if (s.state === 'connected' && s.joined) {
          const r = await prepare(null);
          return r.ok ? await finish('merge') : r;
        }
        return { ok: true };
      } catch (e) {
        return failure(e);
      }
    },
    cancel: () => wire.cancel(),
    async lookup() {
      try {
        return { ok: true, value: await wire.lookup() };
      } catch (e) {
        return failure(e);
      }
    },
    unlock: (secret) => prepare(secret),
    finish,
    syncNow,
    async addDeviceCode(password): Promise<ValueResult<CloudDeviceCode>> {
      try {
        const r = await wire.addDeviceCode(password);
        return { ok: true, value: { code: r.code, expiresAtUtc: r.expiresAtMs } };
      } catch (e) {
        return failure(e);
      }
    },
    async disconnect() {
      try {
        pulled = null;
        stopTimer();
        await wire.disconnect();
        await refresh();
        return { ok: true };
      } catch (e) {
        return failure(e);
      }
    },
  };
}

/** `db`, calling `onWrite` after each committed transaction or direct write. */
export function watchWrites(db: SqliteExecutor, onWrite: () => void): SqliteExecutor {
  return {
    query: (sql, params) => db.query(sql, params),
    async exec(sql, params) {
      const r = await db.exec(sql, params);
      if (r.changes > 0) onWrite();
      return r;
    },
    async transaction(fn) {
      const r = await db.transaction(fn);
      onWrite();
      return r;
    },
  };
}
