import { describe, expect, it } from 'vitest';
import { parseCivilDate, unwrap } from '@azu/core';
import { createCloudSync, memoryPrefs, type CloudWire } from '@azu/app-shell';
import { cloudSnapshot } from '@azu/storage-sqlite';
import type { CloudProject, CloudProvider } from '@azu/ui';
import { testApi } from './support.js';

const PROVIDERS: readonly CloudProvider[] = ['drive', 'supabase', 'firebase'];
const PAIRS = PROVIDERS.flatMap((from) =>
  PROVIDERS.filter((to) => to !== from).map((to) => [from, to] as const),
);

const PROJECTS: Record<'supabase' | 'firebase', CloudProject> = {
  supabase: { provider: 'supabase', url: 'https://x.supabase.co', key: 'k' },
  firebase: { provider: 'firebase', apiKey: 'k', projectId: 'p' },
};

/** One provider's storage: the data key it is under, and batches per device. */
interface Store {
  keyId: string | null;
  blobs: Map<string, Map<number, string>>;
}

interface Saved {
  provider: CloudProvider;
  deviceId: string;
  keyId: string;
}

/**
 * A stand-in for Rust and three providers. Like the native side, the saved remote changes only
 * in `commit`, and the candidate lives in memory.
 */
function world() {
  const stores = Object.fromEntries(
    PROVIDERS.map((p) => [p, { keyId: null, blobs: new Map() }]),
  ) as Record<CloudProvider, Store>;
  let minted = 0;
  let saved: Saved | null = null;
  let signedIn: CloudProvider | null = null;
  let next: { provider: CloudProvider; key?: Saved } | null = null;
  let unlocked: { keyId: string; wipe: boolean } | null = null;
  let left = false;
  const faults = new Map<string, number>();
  const calls: string[] = [];

  const step = (name: string) => {
    calls.push(name);
    const left = faults.get(name);
    if (left === undefined) return;
    if (left > 0) faults.set(name, left - 1);
    else {
      faults.delete(name);
      throw Object.assign(new Error(`${name} failed`), { code: 'offline' });
    }
  };
  const call = <T>(name: string, f: () => T): Promise<T> => {
    try {
      step(name);
      return Promise.resolve(f());
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  };
  const target = (isNext: boolean): Saved => {
    const s = isNext ? next?.key : saved;
    if (!s) throw new Error('not ready');
    return s;
  };
  const connect = (provider: CloudProvider) => {
    if (saved && saved.provider !== provider) {
      next = { provider };
      return { next: true };
    }
    signedIn = provider;
    return { next: false };
  };

  const wire: CloudWire = {
    status: () =>
      call('status', () => {
        const provider = saved?.provider ?? signedIn;
        if (!provider) return { state: 'disconnected' as const, provider: 'drive' as const };
        return saved
          ? { state: 'ready' as const, account: 'me', deviceId: saved.deviceId, provider }
          : { state: 'connected' as const, account: 'me', joined: false, provider };
      }),
    connect: () => call('connect', () => connect('drive')),
    connectProject: (project) => call('connect', () => connect(project.provider)),
    sendCode: () => Promise.resolve(),
    setupText: () => Promise.resolve({ sql: '', rules: '' }),
    discardNext: () =>
      call('discard', () => {
        next = null;
      }),
    commit: () =>
      call('commit', () => {
        saved = target(true);
        next = null;
        step('afterCommit');
        return { othersTold: true };
      }),
    cancel: () => Promise.resolve(),
    deleteData: () => Promise.reject(new Error('not used')),
    lookup: () => Promise.resolve(false),
    newSyncKey: () => Promise.resolve('SU-X'),
    unlock: (_secret, isNext = false, password) =>
      call('unlock', () => {
        if (left && !password)
          throw Object.assign(new Error('The profile moved.'), { code: 'moved' });
        const provider = isNext ? next!.provider : signedIn!;
        const theirs = stores[provider].keyId;
        const mine = saved?.keyId ?? 'key1';
        unlocked = { keyId: mine, wipe: false };
        const needsKey = theirs !== null && theirs !== mine;
        return { canReplace: needsKey, needsKey, remoteExists: theirs !== null };
      }),
    pull: (cursors, { next: isNext = false, leaving = false } = {}) =>
      call(isNext ? 'pullNew' : leaving ? 'pullOld' : 'pull', () => {
        // Like the native side: with a key unlocked and not yet activated, read everything.
        const pending = unlocked !== null;
        const provider = isNext ? next!.provider : (saved?.provider ?? signedIn!);
        const own = pending ? null : target(isNext).deviceId;
        const batches = [...stores[provider].blobs].flatMap(([deviceId, seqs]) =>
          deviceId === own
            ? []
            : [...seqs]
                .filter(([seq]) => seq > (cursors[deviceId] ?? 0))
                .map(([seq, payload]) => ({ deviceId, seq, payload })),
        );
        // 'garbage' stands for a batch that no longer decrypts.
        const good = batches.filter((b) => b.payload !== 'garbage');
        return { batches: good, problems: batches.length - good.length };
      }),
    activate: (replace, isNext = false) =>
      call('activate', () => {
        const provider = isNext ? next!.provider : signedIn!;
        const store = stores[provider];
        if (replace) store.blobs = new Map();
        store.keyId = unlocked!.keyId;
        const made = { provider, deviceId: `dev${String(++minted)}`, keyId: store.keyId };
        if (!isNext) unlocked = null;
        if (isNext) next!.key = made;
        else saved = made;
        return made.deviceId;
      }),
    backupLocal: () => call('backup', () => undefined),
    push: (seq, payload, isNext = false) =>
      call('push', () => {
        const s = target(isNext);
        const blobs = stores[s.provider].blobs;
        const seqs = blobs.get(s.deviceId) ?? new Map<number, string>();
        if (!seqs.has(seq)) seqs.set(seq, payload);
        blobs.set(s.deviceId, seqs);
      }),
    addDeviceCode: () => Promise.resolve({ code: 'A', expiresAtMs: 1 }),
    changeKey: () => Promise.resolve('SU-X'),
    confirmKey: () => Promise.resolve('active'),
    replaceExposed: () =>
      call('replaceExposed', () => {
        const s = target(false);
        stores[s.provider].blobs = new Map();
        saved = { ...s, deviceId: `dev${String(++minted)}` };
        return saved.deviceId;
      }),
    checkKey: () => Promise.resolve(true),
    dismissKeyNotice: () => Promise.resolve(),
    disconnect: () => Promise.resolve(),
  };
  const text = (p: CloudProvider) =>
    [...stores[p].blobs.values()].flatMap((m) => [...m.values()]).join('');
  return {
    wire,
    stores,
    calls,
    text,
    remote: () => saved?.provider,
    leave: () => (left = true),
    fail: (name: string, after = 0) => faults.set(name, after),
  };
}

type World = ReturnType<typeof world>;

async function device(w: World, seed: number) {
  const env = await testApi(undefined, { seed });
  const prefs = memoryPrefs();
  const open = async () => {
    const sync = createCloudSync({
      wire: w.wire,
      db: env.db,
      nowUtc: () => env.clock.nowUtcMs(),
      prefs,
      profileKey: 'p',
      deviceLabel: 'PC',
    });
    await sync.start();
    return sync;
  };
  const titles = () =>
    env.raw
      .prepare('SELECT title FROM tasks WHERE deleted_at_utc IS NULL ORDER BY title')
      .all()
      .map((r) => r['title']);
  const add = (title: string) =>
    env.api.createTask({
      title,
      schedule: {
        kind: 'once',
        horizon: 'dated',
        date: unwrap(parseCivilDate('2026-12-23')),
        startTime: null,
        endTime: null,
      },
    });
  return { env, open, titles, add };
}

const signIn = async (
  sync: Awaited<ReturnType<Awaited<ReturnType<typeof device>>['open']>>,
  to: CloudProvider,
) =>
  to === 'drive'
    ? sync.connect()
    : sync.connectProject(PROJECTS[to], 'me@example.test', 'secret', false);

/** A device syncing with `from`, holding one task that is already there. */
async function linked(from: CloudProvider) {
  const w = world();
  const d = await device(w, 1);
  const sync = await d.open();
  await signIn(sync, from);
  await d.add('first task');
  expect((await sync.unlock('SU-X')).ok).toBe(true);
  expect((await sync.finish('merge')).ok).toBe(true);
  expect(w.text(from)).toContain('first task');
  return { w, d, sync };
}

describe.each(PAIRS)('moving from %s to %s', (from, to) => {
  it('copies everything, switches, and uses only the new storage afterwards', async () => {
    const { w, d, sync } = await linked(from);
    await signIn(sync, to);
    expect(sync.view()).toMatchObject({ state: 'ready', switchingTo: to });
    expect(w.remote()).toBe(from);
    const r = await sync.prepareMove(false);
    expect(r).toMatchObject({ ok: true, value: { kind: 'done' } });
    expect(w.remote()).toBe(to);
    expect(w.text(to)).toContain('first task');
    expect(w.stores[to].keyId).toBe(w.stores[from].keyId);
    const before = w.text(from);
    await d.add('after the move');
    expect((await sync.syncNow()).ok).toBe(true);
    expect(w.text(to)).toContain('after the move');
    expect(w.text(from)).toBe(before);
    expect(sync.view()).toMatchObject({ switchingTo: null, provider: to, pending: 0 });
  });

  it.each(['pullOld', 'unlock', 'pullNew', 'activate', 'push', 'commit'])(
    'keeps the old storage and loses nothing when %s fails, and can be tried again',
    async (at) => {
      const { w, d, sync } = await linked(from);
      await d.add('not yet uploaded');
      await signIn(sync, to);
      w.fail(at);
      const r = await sync.prepareMove(false);
      if (at === 'pullOld')
        expect(r).toMatchObject({ ok: true, value: { kind: 'old_unreachable' } });
      else expect(r.ok).toBe(false);
      expect(w.remote()).toBe(from);
      expect(d.titles()).toEqual(['first task', 'not yet uploaded']);
      // The old storage still works.
      expect((await sync.syncNow()).ok).toBe(true);
      expect(w.text(from)).toContain('not yet uploaded');

      await d.add('added between tries');
      let again = await sync.prepareMove(false);
      // A part-finished try left data there, under the same key: the usual choice is asked.
      if (again.ok && again.value.kind === 'choose') again = await sync.completeMove('merge');
      expect(again).toMatchObject({ ok: true, value: { kind: 'done' } });
      expect(w.remote()).toBe(to);
      expect((await sync.syncNow()).ok).toBe(true);
      for (const title of ['first task', 'not yet uploaded', 'added between tries'])
        expect(w.text(to)).toContain(title);
    },
  );

  it('finishes on the next start when the app dies right after the switch', async () => {
    const { w, d, sync } = await linked(from);
    await signIn(sync, to);
    w.fail('afterCommit');
    expect((await sync.prepareMove(false)).ok).toBe(false);
    expect(w.remote()).toBe(to);
    const reopened = await d.open();
    expect(reopened.view()).toMatchObject({ state: 'ready', pending: 0 });
    await d.add('after restart');
    expect((await reopened.syncNow()).ok).toBe(true);
    expect(w.text(to)).toContain('after restart');
  });

  it('can stay, and can move on without an old storage that does not answer', async () => {
    const { w, d, sync } = await linked(from);
    await signIn(sync, to);
    expect((await sync.keepCurrent()).ok).toBe(true);
    expect(sync.view()).toMatchObject({ switchingTo: null });
    expect((await sync.prepareMove(false)).ok).toBe(false);
    expect(w.remote()).toBe(from);

    await signIn(sync, to);
    w.fail('pullOld');
    expect(await sync.prepareMove(false)).toMatchObject({
      ok: true,
      value: { kind: 'old_unreachable' },
    });
    expect(await sync.prepareMove(true)).toMatchObject({ ok: true, value: { kind: 'done' } });
    expect(w.text(to)).toContain('first task');
    expect(d.titles()).toEqual(['first task']);
  });
});

describe('a new storage that already has data', () => {
  async function occupied() {
    const other = await linked('firebase');
    const from = await linked('supabase');
    // The same three-provider world, with another copy already under another key.
    from.w.stores.firebase = { keyId: 'other', blobs: other.w.stores.firebase.blobs };
    await signIn(from.sync, 'firebase');
    return from;
  }

  it('asks for its key, then offers merge, use theirs or keep mine', async () => {
    const { w, sync } = await occupied();
    expect(await sync.prepareMove(false)).toMatchObject({
      ok: true,
      value: { kind: 'need_key', canReplace: true },
    });
    expect(w.remote()).toBe('supabase');
    expect(await sync.completeMove('keep_this')).toMatchObject({
      ok: true,
      value: { kind: 'done' },
    });
    expect(w.remote()).toBe('firebase');
    expect(w.stores.firebase.blobs.size).toBe(1);
  });

  it('takes the other data only after saving a copy, and uploads nothing', async () => {
    const { w, d, sync } = await linked('supabase');
    w.stores.drive.keyId = w.stores.supabase.keyId;
    const theirs = JSON.stringify({ from: 'phone', changes: [] });
    w.stores.drive.blobs.set('phone', new Map([[1, theirs]]));
    await signIn(sync, 'drive');
    expect(await sync.prepareMove(false)).toMatchObject({ ok: true, value: { kind: 'choose' } });
    // An empty copy never replaces what is here.
    expect((await sync.completeMove('use_other')).ok).toBe(false);
    expect(w.remote()).toBe('supabase');
    expect(d.titles()).toEqual(['first task']);
    w.calls.length = 0;
    expect((await sync.completeMove('merge')).ok).toBe(true);
    expect(w.remote()).toBe('drive');
  });
});

/** Another device's data, already in `to` under the same data key. */
async function otherDeviceIn(w: World, to: CloudProvider, title: string) {
  const other = await device(w, 7);
  await other.add(title);
  const [payload] = (await cloudSnapshot(other.env.db)).payloads;
  w.stores[to].keyId = 'key1';
  w.stores[to].blobs.set('phone', new Map([[1, `{"from":"phone","changes":${payload}}`]]));
}

async function occupiedMove() {
  const m = await linked('supabase');
  await otherDeviceIn(m.w, 'firebase', 'from the phone');
  await signIn(m.sync, 'firebase');
  expect(await m.sync.prepareMove(false)).toMatchObject({ ok: true, value: { kind: 'choose' } });
  return m;
}

const DONE = { ok: true, value: { kind: 'done' } };

describe('a move tried again', () => {
  it('after a failed merge, taking the other data still uploads what comes later', async () => {
    const { w, d, sync } = await occupiedMove();
    w.fail('commit');
    expect((await sync.completeMove('merge')).ok).toBe(false);
    expect(await sync.completeMove('use_other')).toMatchObject(DONE);
    await d.add('made after the move');
    expect((await sync.syncNow()).ok).toBe(true);
    expect(w.text('firebase')).toContain('made after the move');
  });

  it('after a failed take-theirs, merging uploads this device', async () => {
    const { w, sync } = await occupiedMove();
    w.fail('commit');
    expect((await sync.completeMove('use_other')).ok).toBe(false);
    expect(await sync.completeMove('merge')).toMatchObject(DONE);
    expect(w.text('firebase')).toContain('first task');
  });

  it('after a failed merge, keeping this device really replaces the new storage', async () => {
    const { w, sync } = await occupiedMove();
    w.fail('commit');
    expect((await sync.completeMove('merge')).ok).toBe(false);
    expect(await sync.completeMove('keep_this')).toMatchObject(DONE);
    expect(w.stores.firebase.blobs.has('phone')).toBe(false);
  });

  it('uploads what was added between the tries', async () => {
    const { w, d, sync } = await occupiedMove();
    w.fail('commit');
    expect((await sync.completeMove('merge')).ok).toBe(false);
    await d.add('between the tries');
    expect(await sync.completeMove('merge')).toMatchObject(DONE);
    expect(w.text('firebase')).toContain('between the tries');
  });

  it("does not offer this device's own half-finished upload as other data", async () => {
    const { w, d, sync } = await linked('supabase');
    await signIn(sync, 'firebase');
    w.fail('commit');
    expect((await sync.prepareMove(false)).ok).toBe(false);
    const reopened = await d.open();
    await signIn(reopened, 'firebase');
    expect(await reopened.prepareMove(false)).toMatchObject(DONE);
  });

  it('keeps edits made after an interrupted take-theirs switch', async () => {
    const { w, d, sync } = await occupiedMove();
    w.fail('afterCommit');
    // The app dies there: nothing after the switch runs.
    w.fail('status');
    expect((await sync.completeMove('use_other')).ok).toBe(false);
    await d.add('made while interrupted');
    w.calls.length = 0;
    const reopened = await d.open();
    expect(w.calls).toContain('backup');
    expect(d.titles()).toContain('made while interrupted');
    expect(d.titles()).toContain('from the phone');
    expect((await reopened.syncNow()).ok).toBe(true);
    expect(w.text('firebase')).toContain('made while interrupted');
  });
});

describe('an exposed key', () => {
  it('pulls the other devices first, and stops when that fails', async () => {
    const { w, d, sync } = await linked('supabase');
    await otherDeviceIn(w, 'supabase', 'only on the phone');
    w.fail('pull');
    expect(await sync.replaceExposedKey()).toMatchObject({ ok: false, code: 'unpulled' });
    expect(w.calls).not.toContain('replaceExposed');
    expect((await sync.replaceExposedKey()).ok).toBe(true);
    expect(d.titles()).toContain('only on the phone');
    expect(w.text('supabase')).toContain('only on the phone');
  });

  it('goes on without them only when told to', async () => {
    const { w, sync } = await linked('supabase');
    w.fail('pull');
    expect((await sync.replaceExposedKey(true)).ok).toBe(true);
    expect(w.calls).toContain('replaceExposed');
  });
});

describe('data that cannot be read', () => {
  it('can be replaced by this device, and by nothing less', async () => {
    const { w, sync } = await linked('supabase');
    w.stores.firebase.keyId = 'key1';
    w.stores.firebase.blobs.set('gone', new Map([[1, 'garbage']]));
    await signIn(sync, 'firebase');
    expect(await sync.prepareMove(false)).toMatchObject({
      ok: true,
      value: { kind: 'unreadable' },
    });
    expect((await sync.completeMove('merge')).ok).toBe(false);
    expect(await sync.completeMove('keep_this')).toMatchObject(DONE);
    expect(w.stores.firebase.blobs.has('gone')).toBe(false);
  });
});

describe('a storage the profile was moved away from', () => {
  it('is used again only with the password, after a local copy', async () => {
    const w = world();
    const sync = await (await device(w, 1)).open();
    w.leave();
    await sync.connectProject(PROJECTS.supabase, 'a@b.test', 'secret', false);
    expect((await sync.unlock('SU-X')).ok).toBe(false);
    expect(sync.view().moved).toBe('The profile moved.');
    expect((await sync.takeOver('secret-1')).ok).toBe(true);
    w.calls.length = 0;
    expect(await sync.finish('merge')).toMatchObject({ ok: true });
    expect(w.calls.indexOf('backup')).toBeLessThan(w.calls.indexOf('activate'));
    expect(w.calls).toContain('backup');
    expect(sync.view().moved).toBeUndefined();
  });
});
