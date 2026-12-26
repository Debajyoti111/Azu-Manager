import {
  adoptCloudStore,
  applyCloudBatches,
  CHUNK,
  changelogTop,
  cloudBatchCount,
  cloudBatchSent,
  cloudCursors,
  cloudDeviceId,
  cloudPayload,
  cloudPendingCount,
  cloudSnapshot,
  nextCloudBatch,
  parseCloudPayload,
  requestCloudFullUpload,
  stageCloudOutbox,
  startCloudSync,
  storeChunks,
  syncCounts,
  type CloudBatch,
  type CloudMoved,
  type CloudStart,
  type SqliteExecutor,
} from '@azu/storage-sqlite';
import type {
  AccountResult,
  CloudDeviceCode,
  CloudMoveStep,
  CloudPlace,
  CloudProject,
  CloudProvider,
  CloudSyncApi,
  CloudUnlocked,
  CloudView,
  SyncChoice,
  SyncCounts,
  ValueResult,
} from '@azu/ui';

/**
 * The native half of cloud sync (Rust `cloud_*` commands). It owns sign-in, tokens, keys,
 * encryption and the network; batches cross as plaintext JSON. `next` aims a call at the
 * storage being moved to instead of the one in use.
 */
export interface CloudWire {
  status(): Promise<CloudNativeStatus>;
  /** Nothing returned means it is the storage in use. */
  connect(): Promise<CloudConnected | undefined>;
  connectProject(
    project: CloudProject,
    email: string,
    secret: string,
    create: boolean,
  ): Promise<CloudConnected>;
  sendCode(project: CloudProject, email: string): Promise<void>;
  setupText(): Promise<{ readonly sql: string; readonly rules: string }>;
  discardNext(): Promise<void>;
  /** Makes the storage being moved to the only one. Atomic. */
  commit(): Promise<{ readonly othersTold: boolean }>;
  cancel(): Promise<void>;
  lookup(next?: boolean): Promise<boolean>;
  newSyncKey(): Promise<string>;
  /**
   * Unwraps the cloud copy's key with a code or key, or takes the key a Wi-Fi import brought
   * or, for a move, this device's (`null`). Stores nothing yet.
   */
  unlock(
    secret: string | null,
    next?: boolean,
    /** The profile password: use a storage this profile was moved away from. */
    password?: string,
  ): Promise<{
    readonly canReplace: boolean;
    readonly needsKey?: boolean;
    readonly remoteExists?: boolean;
  }>;
  /**
   * Other devices' batches after `cursors`, a few megabytes at most; `more` says to call again
   * from where these end. `leaving` reads the storage being left.
   */
  pull(
    cursors: Readonly<Record<string, number>>,
    options?: { readonly next?: boolean; readonly leaving?: boolean },
  ): Promise<{
    readonly batches: readonly { deviceId: string; seq: number; payload: string }[];
    /** How many devices have a batch that is missing or does not decrypt. */
    readonly problems: number;
    readonly more?: boolean;
  }>;
  /**
   * Makes the unlocked key this device's and returns its new device id in the store.
   * `replace` first deletes the cloud copy and starts a new one.
   */
  activate(replace: boolean, next?: boolean): Promise<string>;
  /** Saves a local copy of this profile like the one made before a restore. */
  backupLocal(): Promise<void>;
  push(seq: number, payload: string, next?: boolean): Promise<void>;
  addDeviceCode(password: string): Promise<{ readonly code: string; readonly expiresAtMs: number }>;
  changeKey(password: string): Promise<string>;
  confirmKey(): Promise<string>;
  /** A new data key; returns this device's new id in the store. */
  replaceExposed(): Promise<string>;
  checkKey(secret: string): Promise<boolean>;
  dismissKeyNotice(): Promise<void>;
  disconnect(): Promise<void>;
}

export interface CloudConnected {
  /** Another storage is in use: this sign-in only waits for a move. */
  readonly next: boolean;
}

export type CloudNativeStatus = {
  readonly provider?: CloudProvider;
  readonly project?: CloudProject | null;
  readonly driveAvailable?: boolean;
  readonly keyState?: 'active' | 'pending' | 'none' | 'unknown';
  readonly keyNotice?: 'lost' | 'changed' | null;
} & (
  | { readonly state: 'unavailable' }
  | { readonly state: 'disconnected' }
  | { readonly state: 'signinNeeded'; readonly account: string }
  | { readonly state: 'connected'; readonly account: string; readonly joined: boolean }
  | { readonly state: 'ready'; readonly account: string; readonly deviceId: string }
);

export function cloudProviderName(provider: CloudProvider | undefined): string {
  return provider === 'supabase'
    ? 'Supabase'
    : provider === 'firebase'
      ? 'Firebase'
      : 'Google Drive';
}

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

const unreadable = (where: string) => ({
  code: 'unreadable',
  message: `Some of the data in ${where} could not be read. Nothing from it was applied. Try again later.`,
});

/** Rows of one download are applied together, so they are held in memory: this bounds them. */
const MAX_PULLED_ROWS = 256 << 20;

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

function updatedNote(where: string, applied: number, batches: readonly Received[]): string {
  const from = new Set(batches.map((b) => b.from));
  const [only] = from;
  const who = from.size === 1 && only ? `your ${only}` : 'your other devices';
  const source = where === 'Google Drive' ? 'Drive' : where;
  return `Updated from ${source}: ${String(applied)} ${applied === 1 ? 'change' : 'changes'} from ${who}`;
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
    if (
      c.row['deleted_at_utc'] == null &&
      c.row['kind'] !== 'page' &&
      Object.hasOwn(live, c.entityType)
    )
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
  /**
   * Whether this person may sync online (Questline Plus). `ending`: still yes, so what is
   * waiting goes up at every start. `no` reads and sends nothing, and changes nothing either.
   */
  readonly access?: () => 'yes' | 'ending' | 'no';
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
  const access = deps.access ?? (() => 'yes' as const);
  /** Everything that moves data stops here; signing out and looking do not. */
  const locked = (): Extract<AccountResult, { ok: false }> | null =>
    access() === 'no'
      ? { ok: false, code: 'plus_needed', message: 'Online sync is part of Questline Plus.' }
      : null;
  const autoKey = `azu.cloud.auto.${deps.profileKey}`;
  const lastKey = `azu.cloud.last.${deps.profileKey}`;
  const movedKey = `azu.cloud.moving.${deps.profileKey}`;
  const askedKey = `azu.cloud.keyprompt.${deps.profileKey}`;
  const rotatingKey = `azu.cloud.rotating.${deps.profileKey}`;
  /** Device ids this device used in move attempts: what they left behind is not other data. */
  const triedKey = `azu.cloud.tried.${deps.profileKey}`;
  let view: CloudView = { state: 'loading' };
  const listeners = new Set<() => void>();
  const rowListeners = new Set<() => void>();
  /** What `unlock` downloaded, waiting for the person's choice. */
  let pulled: Received[] | null = null;
  /** Some of what was found does not decrypt: it can only be replaced. */
  let damaged = false;
  /** A connect the storage refused because the profile moved away: what was tried. */
  let left: { secret: string | null; message: string } | null = null;
  /** The person chose that storage anyway, so this device is saved before anything changes. */
  let takingOver = false;
  let place: CloudPlace = {};
  /** The storage signed in for a move, until it is done or given up. */
  let movingTo: CloudProvider | null = null;
  let connectingTo: CloudProvider = 'drive';
  /** What earlier attempts of this move uploaded: only their positions are kept. */
  let leftovers: Received[] = [];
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

  const where = () => cloudProviderName(place.provider);

  /**
   * Everything after `from`, page by page. The parts of files go into the database at once, so
   * only rows are held here until they are applied. Parts whose rows are then not taken belong
   * to no file, and the next start clears them.
   */
  async function pullAll(
    from: Readonly<Record<string, number>>,
    options?: Parameters<CloudWire['pull']>[1],
  ): Promise<{ batches: Received[]; problems: number; parts: number }> {
    const cursors = { ...from };
    const batches: Received[] = [];
    let size = 0;
    let parts = 0;
    for (;;) {
      const r = await (options ? wire.pull(cursors, options) : wire.pull(cursors));
      for (const [i, b] of decode(r.batches).entries()) {
        const chunks = b.changes.filter((c) => c.entityType === CHUNK);
        await storeChunks(db, chunks);
        parts += chunks.length;
        if (chunks.length < b.changes.length) size += r.batches[i]?.payload.length ?? 0;
        batches.push({ ...b, changes: b.changes.filter((c) => c.entityType !== CHUNK) });
        cursors[b.deviceId] = b.seq;
      }
      if (!r.more) return { batches, problems: r.problems, parts };
      if (r.batches.length === 0 || size > MAX_PULLED_ROWS)
        throw new Error(`The data in ${where()} could not be downloaded completely.`);
    }
  }

  const tried = (): string[] => (prefs.get(triedKey) ?? '').split(',').filter(Boolean);

  /** Splits off this device's own earlier move attempts, keeping only how far they go. */
  function apart(all: readonly Received[]): { theirs: Received[]; own: Received[] } {
    const ids = new Set(tried());
    return {
      theirs: all.filter((b) => !ids.has(b.deviceId)),
      own: all.filter((b) => ids.has(b.deviceId)).map((b) => ({ ...b, changes: [] })),
    };
  }

  /**
   * Takes the new storage's data in place of this device's. Anything edited since that was
   * chosen (the switch may have been interrupted) is merged instead of dropped.
   */
  async function adoptTheirs(
    deviceId: string,
    theirs: readonly Received[],
    own: readonly Received[],
    upTo: number,
  ): Promise<void> {
    const edited = (await changelogTop(db)) > upTo;
    const empty = !theirs.some((b) => b.changes.length > 0);
    const start = edited || empty ? 'merge' : 'use_cloud';
    await startCloudSync(db, deviceId, start, [...theirs, ...own], deps.nowUtc());
  }

  /** Finishes a move that was interrupted after the switch. */
  async function resumeMove(deviceId: string): Promise<boolean> {
    type Marker = (Partial<CloudMoved> & { readonly takeTheirs?: boolean }) | null;
    let m: Marker;
    try {
      m = JSON.parse(prefs.get(movedKey) || 'null') as Marker;
    } catch {
      return false;
    }
    if (m?.deviceId !== deviceId) return false;
    if (m.takeTheirs) {
      try {
        await wire.backupLocal();
        const r = await pullAll({});
        if (r.problems > 0) return false;
        const { theirs, own } = apart(r.batches);
        await adoptTheirs(deviceId, theirs, own, m.upTo ?? 0);
      } catch {
        return false;
      }
    } else {
      await adoptCloudStore(db, m as CloudMoved, deps.nowUtc());
    }
    prefs.set(movedKey, '');
    prefs.set(triedKey, '');
    remoteRows();
    return true;
  }

  async function refresh(): Promise<void> {
    const s = await wire.status();
    // The data key was replaced but this database not yet told: upload everything again.
    if (s.state === 'ready' && prefs.get(rotatingKey)) {
      if (s.deviceId !== (await cloudDeviceId(db)))
        await startCloudSync(db, s.deviceId, 'keep_local', [], deps.nowUtc());
      prefs.set(rotatingKey, '');
    }
    place = {
      ...(s.provider ? { provider: s.provider } : {}),
      ...(s.project !== undefined ? { project: s.project } : {}),
      ...(s.driveAvailable !== undefined ? { driveAvailable: s.driveAvailable } : {}),
      ...(movingTo ? { switchingTo: movingTo } : {}),
      ...(left ? { moved: left.message } : {}),
    };
    // By name, never by which fields are present: the native side may send an empty `account`.
    if (s.state === 'unavailable' || s.state === 'disconnected') {
      show({ ...place, state: s.state });
    } else if (s.state === 'signinNeeded') {
      show({ ...place, state: 'signin_needed', account: s.account });
    } else if (
      s.state === 'ready' &&
      (s.deviceId === (await cloudDeviceId(db)) || (await resumeMove(s.deviceId)))
    ) {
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
        ...place,
        pending,
        autoSync: prefs.get(autoKey) === '1',
        switchingTo: movingTo,
        keyState: s.keyState ?? 'unknown',
        keyNotice: s.keyNotice ?? null,
        keyPrompt: s.keyState === 'none' && prefs.get(askedKey) !== '1',
      });
    } else {
      // Also a restored profile: its database no longer knows what was sent or applied.
      show({ ...place, state: 'setup', account: s.account });
    }
  }

  async function download(): Promise<void> {
    patch({ activity: { phase: 'download' } });
    const { batches, problems, parts } = await pullAll(await cloudCursors(db));
    if (batches.length) {
      const applied = await applyCloudBatches(db, batches);
      if (applied > 0) patch({ note: updatedNote(where(), applied, batches) });
      if (applied > 0 || parts > 0) remoteRows();
    }
    if (problems > 0) {
      const u = unreadable(where());
      throw Object.assign(new Error(u.message), u);
    }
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
      const no = locked();
      if (no) return no;
      patch({ syncing: true });
      try {
        if (withUpload) await upload();
        await download();
        const now = deps.nowUtc();
        prefs.set(lastKey, String(now));
        // A pending sync key may just have gone into force, or been replaced elsewhere.
        await refresh();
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

  function refused(next: typeof left): void {
    left = next;
    const rest = { ...view };
    const where = { ...place };
    delete rest.moved;
    delete where.moved;
    const moved = next ? { moved: next.message } : {};
    place = { ...where, ...moved };
    show({ ...rest, ...moved });
  }

  async function prepare(
    secret: string | null,
    password?: string,
  ): Promise<ValueResult<CloudUnlocked>> {
    const no = locked();
    if (no) return no;
    pulled = null;
    takingOver = false;
    try {
      const { canReplace } = await (password === undefined
        ? wire.unlock(secret)
        : wire.unlock(secret, false, password));
      takingOver = password !== undefined;
      if (left) refused(null);
      const r = await pullAll({});
      damaged = r.problems > 0;
      if (damaged && !canReplace) return { ok: false, ...unreadable(where()) };
      pulled = r.batches;
      return {
        ok: true,
        value: {
          mine: await syncCounts(db),
          theirs: countBatches(pulled),
          canReplace,
          ...(damaged ? { unreadable: true } : {}),
        },
      };
    } catch (e) {
      const f = failure(e);
      if (f.code === 'moved') refused({ secret, message: f.message });
      return f;
    }
  }

  async function finish(choice: SyncChoice): Promise<AccountResult> {
    const no = locked();
    if (no) return no;
    const batches = pulled;
    if (!batches) return { ok: false, code: 'not_ready', message: 'Enter the code again.' };
    if (damaged && choice !== 'keep_this') return { ok: false, ...unreadable(where()) };
    pulled = null;
    try {
      if (choice === 'use_other' || takingOver) await wire.backupLocal();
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

  const done = (step: CloudMoveStep): ValueResult<CloudMoveStep> => ({ ok: true, value: step });

  function forgetMove(): void {
    movingTo = null;
    leftovers = [];
    pulled = null;
    place = { ...place, switchingTo: null };
    show({ ...view, switchingTo: null });
  }

  /** What the new storage needs from the person before the upload. */
  async function lookAtNew(secret: string | null): Promise<ValueResult<CloudMoveStep>> {
    pulled = null;
    leftovers = [];
    damaged = false;
    let found;
    try {
      found = await wire.unlock(secret, true);
    } catch (e) {
      const f = failure(e);
      return f.code === 'need_key' ? done({ kind: 'new_key' }) : f;
    }
    if (found.needsKey) return done({ kind: 'need_key', canReplace: found.canReplace });
    const r = await pullAll({}, { next: true });
    damaged = r.problems > 0;
    ({ theirs: pulled, own: leftovers } = apart(r.batches));
    if (damaged) return done({ kind: 'unreadable' });
    // Nothing there that could be lost or duplicated: go on without asking.
    if (!pulled.length) return move('merge');
    return done({
      kind: 'choose',
      mine: await syncCounts(db),
      theirs: countBatches(pulled),
      canReplace: found.canReplace,
    });
  }

  /**
   * Uploads to the new storage and switches. Until `commit` succeeds the old storage is in
   * use and its bookkeeping here is untouched. Every try starts afresh under a new device id:
   * the choice or the data may differ, and a store never overwrites a batch.
   */
  async function move(choice: SyncChoice): Promise<ValueResult<CloudMoveStep>> {
    if (damaged && choice !== 'keep_this')
      return { ok: false, ...unreadable(cloudProviderName(movingTo ?? undefined)) };
    const takeTheirs = choice === 'use_other';
    const theirs = choice === 'keep_this' ? [] : (pulled ?? []);
    const own = choice === 'keep_this' ? [] : leftovers;
    const upToNow = await changelogTop(db);
    if (takeTheirs) {
      if (!theirs.some((b) => b.changes.length > 0))
        return {
          ok: false,
          code: 'invalid',
          message: 'The new storage is empty, so nothing on this device was replaced.',
        };
      await wire.backupLocal();
    }
    const deviceId = await wire.activate(choice === 'keep_this', true);
    let moved: CloudMoved | { deviceId: string; takeTheirs: true; upTo: number };
    if (takeTheirs) {
      moved = { deviceId, takeTheirs: true, upTo: upToNow };
    } else {
      if ((await applyCloudBatches(db, theirs)) > 0) {
        // Should the move stop here, the old storage gets these rows too.
        await requestCloudFullUpload(db);
        remoteRows();
      }
      const { payloads, upTo } = await cloudSnapshot(db);
      prefs.set(triedKey, [...tried(), deviceId].slice(-32).join(','));
      const total = payloads.length;
      for (const [i, payload] of payloads.entries()) {
        patch({ activity: { phase: 'upload', done: i, total } });
        const changes = await cloudPayload(db, payload);
        await wire.push(i + 1, `{"from":"${deps.deviceLabel}","changes":${changes}}`, true);
      }
      const cursors: Record<string, number> = {};
      for (const b of [...theirs, ...own])
        cursors[b.deviceId] = Math.max(b.seq, cursors[b.deviceId] ?? 0);
      moved = { deviceId, nextSeq: total + 1, upTo, cursors };
    }
    // Written before the switch: after a crash, `resumeMove` finishes from here.
    prefs.set(movedKey, JSON.stringify(moved));
    const { othersTold } = await wire.commit();
    if (takeTheirs) {
      await adoptTheirs(deviceId, theirs, own, upToNow);
      remoteRows();
    } else {
      await adoptCloudStore(db, moved as CloudMoved, deps.nowUtc());
    }
    prefs.set(movedKey, '');
    prefs.set(triedKey, '');
    forgetMove();
    prefs.set(lastKey, String(deps.nowUtc()));
    patch({ error: null, note: null });
    await refresh();
    patch({ lastSyncedUtc: lastSynced() });
    return done({ kind: 'done', othersTold });
  }

  /** One step of a move, alone, ending with no progress bar left behind. */
  function moving(
    step: () => Promise<ValueResult<CloudMoveStep>>,
  ): Promise<ValueResult<CloudMoveStep>> {
    return exclusive(async () => {
      const no = locked();
      if (no) return no;
      if (!movingTo) return { ok: false, code: 'not_ready', message: 'Sign in again first.' };
      try {
        return await step();
      } catch (e) {
        await refresh().catch(() => undefined);
        return failure(e);
      } finally {
        patch({ activity: null });
      }
    });
  }

  /** After a sign-in: finish a Wi-Fi join, or offer the move. */
  async function signedIn(connected: CloudConnected | undefined): Promise<AccountResult> {
    if (left) refused(null);
    if (connected?.next) {
      movingTo = connectingTo;
      await refresh();
      // Offered even when the old storage needs a new sign-in: the move says it is unreachable.
      show({ ...view, switchingTo: movingTo });
      patch({ error: null });
      return { ok: true };
    }
    movingTo = null;
    const s = await wire.status();
    await refresh();
    // The sync key came with the profile over Wi-Fi: nothing left to ask, so merge.
    if (s.state === 'connected' && s.joined) {
      const r = await prepare(null);
      return r.ok ? await finish('merge') : r;
    }
    if (current().state === 'ready') return syncNow();
    return { ok: true };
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
      if (current().state === 'ready') await exchange(access() === 'ending');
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
      const no = locked();
      if (no) return no;
      try {
        connectingTo = 'drive';
        return await signedIn(await wire.connect());
      } catch (e) {
        return failure(e);
      }
    },
    async connectProject(project, email, secret, create) {
      const no = locked();
      if (no) return no;
      try {
        connectingTo = project.provider;
        const connected = await wire.connectProject(project, email, secret, create);
        const r = await signedIn(connected);
        return r.ok ? { ok: true, value: { move: connected.next } } : r;
      } catch (e) {
        return failure(e);
      }
    },
    async sendCode(project, email) {
      const no = locked();
      if (no) return no;
      try {
        await wire.sendCode(project, email);
        return { ok: true };
      } catch (e) {
        return failure(e);
      }
    },
    async setupText() {
      try {
        return { ok: true, value: await wire.setupText() };
      } catch (e) {
        return failure(e);
      }
    },
    prepareMove: (skipOld) =>
      moving(async () => {
        if (!skipOld) {
          try {
            patch({ activity: { phase: 'download' } });
            const r = await pullAll(await cloudCursors(db), { leaving: true });
            if (r.problems > 0) throw new Error(unreadable(where()).message);
            if ((await applyCloudBatches(db, r.batches)) > 0) remoteRows();
          } catch (e) {
            return done({ kind: 'old_unreachable', message: failure(e).message });
          }
        }
        return lookAtNew(null);
      }),
    unlockMove: (secret) => moving(() => lookAtNew(secret)),
    completeMove: (choice) => moving(() => move(choice)),
    async keepCurrent() {
      try {
        await wire.discardNext();
        forgetMove();
        return { ok: true };
      } catch (e) {
        return failure(e);
      }
    },
    async newSyncKey() {
      try {
        return { ok: true, value: await wire.newSyncKey() };
      } catch (e) {
        return failure(e);
      }
    },
    async changeKey(password) {
      try {
        return { ok: true, value: await wire.changeKey(password) };
      } catch (e) {
        return failure(e);
      }
    },
    confirmKey: () =>
      exclusive(async (): Promise<ValueResult<'active' | 'pending' | 'lost'>> => {
        try {
          const state = await wire.confirmKey();
          prefs.set(askedKey, '1');
          await refresh();
          return { ok: true, value: state === 'active' || state === 'lost' ? state : 'pending' };
        } catch (e) {
          return failure(e);
        }
      }),
    async replaceExposedKey(anyway = false) {
      // It empties the online copy before it uploads again.
      const no = locked();
      if (no) return no;
      try {
        const stopped = await exclusive(async (): Promise<AccountResult | null> => {
          // Replacing wipes the store: what only the other devices wrote comes here first.
          try {
            await download();
          } catch (e) {
            if (!anyway) {
              const message = `What your other devices uploaded could not be read first, so nothing was changed. ${failure(e).message}`;
              return { ok: false, code: 'unpulled', message };
            }
          } finally {
            patch({ activity: null });
          }
          prefs.set(rotatingKey, '1');
          await wire.replaceExposed();
          await refresh();
          return null;
        });
        if (stopped) return stopped;
      } catch (e) {
        await refresh().catch(() => undefined);
        return failure(e);
      }
      return syncNow();
    },
    async checkKey(secret) {
      try {
        return { ok: true, value: await wire.checkKey(secret) };
      } catch (e) {
        return failure(e);
      }
    },
    dismissKeyNotice() {
      patch({ keyNotice: null });
      void wire.dismissKeyNotice().catch(() => undefined);
    },
    dismissKeyPrompt() {
      prefs.set(askedKey, '1');
      patch({ keyPrompt: false });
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
    takeOver: (password) =>
      left
        ? prepare(left.secret, password)
        : Promise.resolve({ ok: false, code: 'not_ready', message: 'Connect again.' }),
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
      left = null;
      try {
        pulled = null;
        movingTo = null;
        leftovers = [];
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
