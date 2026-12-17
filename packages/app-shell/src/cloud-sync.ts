import {
  applyCloudBatches,
  cloudBatchSent,
  cloudCursors,
  cloudDeviceId,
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
  CloudSyncApi,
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
  /** Unwraps the cloud copy's key, or prepares a new one. Stores nothing yet. */
  unlock(recoveryKey: string): Promise<void>;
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
  disconnect(): Promise<void>;
}

export type CloudNativeStatus =
  | { readonly state: 'unavailable' | 'disconnected' }
  | { readonly state: 'connected'; readonly account: string }
  | { readonly state: 'ready'; readonly account: string; readonly deviceId: string };

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** Sync this long after the last local change (DESIGN.md §9.3). */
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

function failure(e: unknown): Extract<AccountResult, { ok: false }> {
  const r = e as { code?: unknown; message?: unknown } | null;
  if (r && typeof r.code === 'string' && typeof r.message === 'string')
    return { ok: false, code: r.code, message: r.message };
  return { ok: false, code: 'internal', message: e instanceof Error ? e.message : String(e) };
}

const decode = (
  batches: readonly { deviceId: string; seq: number; payload: string }[],
): CloudBatch[] =>
  batches.map((b) => ({ deviceId: b.deviceId, seq: b.seq, changes: parseCloudPayload(b.payload) }));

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

/**
 * Cloud sync for the open profile over a native wire and this profile's database. `start`
 * loads the state and syncs if this device is connected; `noteLocalChange` schedules a sync.
 */
export function createCloudSync(deps: {
  readonly wire: CloudWire;
  readonly db: SqliteExecutor;
  readonly nowUtc: () => number;
  readonly timers?: Timers;
}): CloudSyncApi & {
  start(): Promise<void>;
  noteLocalChange(): void;
} {
  const { wire, db } = deps;
  const timers: Timers = deps.timers ?? {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => {
      clearTimeout(h as ReturnType<typeof setTimeout>);
    },
  };
  let view: CloudView = { state: 'loading' };
  const listeners = new Set<() => void>();
  const rowListeners = new Set<() => void>();
  /** What `unlock` downloaded, waiting for the person's choice. */
  let pulled: CloudBatch[] | null = null;
  let running: Promise<AccountResult> | null = null;
  let timer: unknown = null;

  // Read through a function after an await: the view may have changed meanwhile.
  const current = (): CloudView => view;
  const show = (next: CloudView) => {
    view = next;
    for (const l of listeners) l();
  };
  const remoteRows = () => {
    for (const l of rowListeners) l();
  };

  async function refresh(): Promise<void> {
    const s = await wire.status();
    if (!('account' in s)) {
      show({ state: s.state });
    } else if (s.state === 'ready' && s.deviceId === (await cloudDeviceId(db))) {
      show(
        view.state === 'ready' && view.account === s.account
          ? view
          : {
              state: 'ready',
              account: s.account,
              syncing: false,
              lastSyncedUtc: null,
              error: null,
            },
      );
    } else {
      // Also a restored profile: its database no longer knows what was sent or applied.
      show({ state: 'setup', account: s.account });
    }
  }

  async function exchange(): Promise<void> {
    await stageCloudOutbox(db, deps.nowUtc());
    for (let b = await nextCloudBatch(db); b; b = await nextCloudBatch(db)) {
      await wire.push(b.seq, b.payload);
      await cloudBatchSent(db, b.seq);
    }
    const r = await wire.pull(await cloudCursors(db));
    if (r.batches.length) {
      const applied = await applyCloudBatches(db, decode(r.batches));
      if (applied > 0) remoteRows();
    }
    if (r.problems > 0) throw Object.assign(new Error(UNREADABLE.message), UNREADABLE);
  }

  function syncNow(): Promise<AccountResult> {
    if (running) return running;
    if (view.state !== 'ready')
      return Promise.resolve({ ok: false, code: 'not_ready', message: 'Connect sync first.' });
    if (timer !== null) timers.clear(timer);
    timer = null;
    show({ ...view, syncing: true });
    running = (async (): Promise<AccountResult> => {
      try {
        await exchange();
        const after = current();
        if (after.state === 'ready')
          show({ ...after, syncing: false, lastSyncedUtc: deps.nowUtc(), error: null });
        return { ok: true };
      } catch (e) {
        const f = failure(e);
        if (f.code === 'replaced') {
          // Another device chose "Keep this device's data": ask here again before anything moves.
          await refresh();
        }
        const after = current();
        if (after.state === 'ready')
          show({ ...after, syncing: false, error: { code: f.code, message: f.message } });
        return f;
      } finally {
        running = null;
      }
    })();
    return running;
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
      if (view.state === 'ready') await syncNow();
    },
    noteLocalChange() {
      if (view.state !== 'ready') return;
      if (timer !== null) timers.clear(timer);
      timer = timers.set(() => {
        timer = null;
        // A sync already running may have staged before this change; look again after it.
        void (running ?? Promise.resolve()).then(() => syncNow());
      }, AFTER_CHANGE_MS);
    },
    async connect() {
      try {
        await wire.connect();
        await refresh();
        return { ok: true };
      } catch (e) {
        return failure(e);
      }
    },
    cancel: () => wire.cancel(),
    async unlock(recoveryKey): Promise<ValueResult<{ mine: SyncCounts; theirs: SyncCounts }>> {
      pulled = null;
      try {
        await wire.unlock(recoveryKey);
        const r = await wire.pull({});
        if (r.problems > 0) return { ok: false, ...UNREADABLE };
        pulled = decode(r.batches);
        return { ok: true, value: { mine: await syncCounts(db), theirs: countBatches(pulled) } };
      } catch (e) {
        return failure(e);
      }
    },
    async finish(choice) {
      const batches = pulled;
      if (!batches)
        return { ok: false, code: 'not_ready', message: 'Enter the recovery key again.' };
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
    },
    syncNow,
    async disconnect() {
      try {
        pulled = null;
        if (timer !== null) timers.clear(timer);
        timer = null;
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
