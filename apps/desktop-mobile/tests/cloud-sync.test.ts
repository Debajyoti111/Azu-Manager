import { describe, expect, it } from 'vitest';
import { parseCivilDate, unwrap } from '@azu/core';
import { createCloudSync, memoryPrefs, type CloudWire, type Timers } from '@azu/app-shell';
import { storedBytes, testApi } from './support.js';

/** A stand-in for Rust plus the store: plaintext batches per device, numbered from 1. */
function fakeCloud() {
  let blobs = new Map<string, Map<number, string>>();
  let minted = 0;
  let generation = 0;
  const calls: string[] = [];
  let failPush: { code: string; message: string } | null = null;
  let problems = 0;
  /** Batches in one answer; Rust stops after a few megabytes. */
  let pageSize = Infinity;

  function wire(start: 'disconnected' | 'joined' = 'disconnected'): CloudWire {
    let device: { id: string; generation: number } | null = null;
    let connected = false;
    return {
      status: () =>
        Promise.resolve(
          !connected
            ? start === 'joined'
              ? { state: 'signinNeeded', account: 'me@example.test' }
              : { state: 'disconnected' }
            : device && device.generation === generation
              ? { state: 'ready', account: 'me@example.test', deviceId: device.id }
              : { state: 'connected', account: 'me@example.test', joined: start === 'joined' },
        ),
      connect: () => {
        connected = true;
        return Promise.resolve(undefined);
      },
      cancel: () => Promise.resolve(),
      lookup: () => Promise.resolve(blobs.size > 0),
      unlock: (secret) => {
        if (secret === null && start === 'joined') return Promise.resolve({ canReplace: false });
        if (secret === 'right') return Promise.resolve({ canReplace: true });
        return Promise.reject(Object.assign(new Error('no'), { code: 'wrong_key' }));
      },
      pull: (cursors) => {
        calls.push('pull');
        if (!connected) return Promise.reject(new Error('read without a sign-in'));
        if (device && device.generation !== generation)
          return Promise.reject(Object.assign(new Error('replaced'), { code: 'replaced' }));
        const batches = [...blobs].flatMap(([deviceId, seqs]) =>
          deviceId === device?.id
            ? []
            : [...seqs]
                .filter(([seq]) => seq > (cursors[deviceId] ?? 0))
                .map(([seq, payload]) => ({ deviceId, seq, payload })),
        );
        return Promise.resolve({
          batches: batches.slice(0, pageSize),
          problems,
          more: batches.length > pageSize,
        });
      },
      activate: (replace) => {
        if (replace) {
          blobs = new Map();
          generation += 1;
        }
        device = { id: `dev${String(++minted)}`, generation };
        return Promise.resolve(device.id);
      },
      backupLocal: () => {
        calls.push('backup');
        return Promise.resolve();
      },
      push: (seq, payload) => {
        calls.push('push');
        if (!connected || !device || device.generation !== generation)
          return Promise.reject(Object.assign(new Error('replaced'), { code: 'replaced' }));
        if (failPush) {
          const e = failPush;
          failPush = null;
          return Promise.reject(Object.assign(new Error(e.message), e));
        }
        const seqs = blobs.get(device.id) ?? new Map<number, string>();
        if (!seqs.has(seq)) seqs.set(seq, payload);
        blobs.set(device.id, seqs);
        return Promise.resolve();
      },
      ...unused,
      addDeviceCode: () => Promise.resolve({ code: 'AAAA-BBBB-CCCC-DDDD', expiresAtMs: 5 }),
      disconnect: () => {
        connected = false;
        device = null;
        return Promise.resolve();
      },
    };
  }
  return {
    wire,
    calls,
    size: () => [...blobs.values()].reduce((n, m) => n + m.size, 0),
    failNextPush: (code: string, message: string) => {
      failPush = { code, message };
    },
    setPageSize: (n: number) => {
      pageSize = n;
    },
    setProblems: (n: number) => {
      problems = n;
    },
  };
}

/** The parts of the wire that only projects, moves and key changes use. */
const unused = {
  connectProject: () => Promise.reject(new Error('not used')),
  sendCode: () => Promise.resolve(),
  setupText: () => Promise.resolve({ sql: '', rules: '' }),
  discardNext: () => Promise.resolve(),
  commit: () => Promise.resolve({ othersTold: true }),
  newSyncKey: () => Promise.resolve('SU-X'),
  changeKey: () => Promise.resolve('SU-X'),
  confirmKey: () => Promise.resolve('active'),
  replaceExposed: () => Promise.reject(new Error('not used')),
  checkKey: () => Promise.resolve(false),
  dismissKeyNotice: () => Promise.resolve(),
};

function manualTimers() {
  let pending: { fn: () => void; ms: number } | null = null;
  const timers: Timers = {
    set: (fn, ms) => (pending = { fn, ms }),
    clear: () => {
      pending = null;
    },
  };
  return { timers, pending: () => pending };
}

async function device(
  cloud: ReturnType<typeof fakeCloud>,
  seed: number,
  label: 'phone' | 'PC' = 'PC',
  start: 'disconnected' | 'joined' = 'disconnected',
  access?: () => 'yes' | 'ending' | 'no',
) {
  const env = await testApi(undefined, { seed });
  const t = manualTimers();
  const sync = createCloudSync({
    wire: cloud.wire(start),
    db: env.db,
    nowUtc: () => env.clock.nowUtcMs(),
    prefs: memoryPrefs(),
    profileKey: 'p',
    deviceLabel: label,
    timers: t.timers,
    ...(access ? { access } : {}),
  });
  await sync.start();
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
        date: unwrap(parseCivilDate('2026-12-10')),
        startTime: null,
        endTime: null,
      },
    });
  const join = async (choice: 'merge' | 'use_other' | 'keep_this') => {
    expect(await sync.connect()).toEqual({ ok: true });
    const counts = await sync.unlock('right');
    if (!counts.ok) throw new Error(counts.message);
    expect(await sync.finish(choice)).toEqual({ ok: true });
    return counts.value;
  };
  const ready = () => {
    const v = sync.view();
    if (v.state !== 'ready') throw new Error(`not ready: ${v.state}`);
    return v;
  };
  return { ...env, sync, titles, add, join, ready, timer: t.pending };
}

describe('cloud sync', () => {
  it('pauses without Plus, touches nothing, and goes on where it stopped', async () => {
    const cloud = fakeCloud();
    let access: 'yes' | 'ending' | 'no' = 'yes';
    const phone = await device(cloud, 1, 'phone', 'disconnected', () => access);
    const pc = await device(cloud, 2);
    await phone.join('merge');
    await pc.join('merge');
    access = 'no';
    await phone.add('Written while paused');
    await pc.add('From the PC');
    await pc.sync.syncNow();
    const before = { calls: cloud.calls.length, size: cloud.size() };
    for (const refused of [
      await phone.sync.syncNow(),
      await phone.sync.connect(),
      await phone.sync.finish('keep_this'),
      // Would empty the online copy first.
      await phone.sync.replaceExposedKey(true),
    ])
      expect(refused).toMatchObject({ ok: false, code: 'plus_needed' });
    await phone.sync.check();
    await phone.sync.start();
    expect({ calls: cloud.calls.length, size: cloud.size() }).toEqual(before);
    expect(phone.titles()).toEqual(['Written while paused']);

    access = 'yes';
    expect(await phone.sync.syncNow()).toEqual({ ok: true });
    await pc.sync.check();
    expect(phone.titles()).toEqual(['From the PC', 'Written while paused']);
    expect(pc.titles()).toEqual(['From the PC', 'Written while paused']);
  });

  it('uploads what is waiting at a start while Plus is ending', async () => {
    const cloud = fakeCloud();
    let access: 'yes' | 'ending' = 'yes';
    const phone = await device(cloud, 1, 'phone', 'disconnected', () => access);
    await phone.join('merge');
    await phone.add('Last words');
    await phone.sync.start();
    const before = cloud.size();
    access = 'ending';
    await phone.sync.start();
    expect(cloud.size()).toBeGreaterThan(before);
  });

  it('never takes an unlinked profile for a signed-in one', async () => {
    const env = await testApi();
    const wire = fakeCloud().wire('disconnected');
    // What the Rust side of beta 8 sent for a profile that was never linked.
    const status = { state: 'disconnected', account: null, joined: false, deviceId: null } as const;
    const sync = createCloudSync({
      wire: { ...wire, status: () => Promise.resolve(status) },
      db: env.db,
      nowUtc: () => env.clock.nowUtcMs(),
      prefs: memoryPrefs(),
      profileKey: 'p',
      deviceLabel: 'PC',
      timers: manualTimers().timers,
    });
    await sync.start();
    expect(sync.view().state).toBe('disconnected');
  });

  it('reads and uploads nothing before a Google sign-in', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    await a.add('Mine');
    a.sync.noteLocalChange();
    await a.sync.check();
    expect(await a.sync.syncNow()).toMatchObject({ ok: false, code: 'not_ready' });
    expect(cloud.calls).toEqual([]);
  });

  it('uploads nothing until the person has chosen on the consent screen', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    await a.add('Mine');
    await a.sync.connect();
    expect(a.sync.view().state).toBe('setup');
    const counts = await a.sync.unlock('right');
    expect(counts).toMatchObject({ ok: true, value: { mine: { tasks: 1 }, theirs: { tasks: 0 } } });
    expect(await a.sync.syncNow()).toMatchObject({ ok: false, code: 'not_ready' });
    expect(cloud.size()).toBe(0);
  });

  it('a wrong code leaves the device in setup', async () => {
    const a = await device(fakeCloud(), 1);
    await a.sync.connect();
    expect(await a.sync.unlock('wrong')).toMatchObject({ ok: false, code: 'wrong_key' });
    expect(await a.sync.finish('merge')).toMatchObject({ ok: false, code: 'not_ready' });
  });

  it('merges two devices and keeps them in step', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    const b = await device(cloud, 2);
    await a.add('From A');
    await a.join('merge');
    await b.add('From B');
    const counts = await b.join('merge');
    expect(counts.theirs.tasks).toBe(1);
    expect(b.titles()).toEqual(['From A', 'From B']);
    await a.sync.check();
    expect(a.titles()).toEqual(['From A', 'From B']);
    await a.add('Later');
    await a.sync.syncNow();
    await b.sync.check();
    expect(b.titles()).toEqual(['From A', 'From B', 'Later']);
  });

  it('downloads page by page, with the pictures of a note', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    const b = await device(cloud, 2);
    await a.join('merge');
    await b.join('merge');
    const bytes = Uint8Array.from({ length: 600_000 }, (_, i) => (i * 7) % 251);
    const note = unwrap(await a.api.saveNote({ kind: 'note', title: 'Trip', body: '' }));
    const file = unwrap(
      await a.api.addFile(
        { role: 'inline', noteId: note.id },
        { name: 'a.png', mime: 'image/png', bytes, width: 10, height: 10 },
      ),
    );
    await a.sync.syncNow();
    await a.add('Later');
    await a.sync.syncNow();
    await a.add('Last');
    await a.sync.syncNow();
    cloud.setPageSize(1);
    const before = cloud.calls.length;
    await b.sync.check();
    expect(cloud.calls.length - before).toBeGreaterThan(2);
    expect(b.titles()).toEqual(['Last', 'Later']);
    expect(await storedBytes(b.db, file)).toEqual(bytes);
  });

  it('a check downloads and never uploads', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    await a.join('merge');
    await a.add('Not sent yet');
    cloud.calls.length = 0;
    await a.sync.check();
    expect(cloud.calls).toEqual(['pull']);
    expect(a.ready().pending).toBeGreaterThan(0);
    await a.sync.syncNow();
    expect(a.ready().pending).toBe(0);
  });

  it('reports uploading, then downloading, then nothing', async () => {
    const a = await device(fakeCloud(), 1);
    await a.join('merge');
    await a.add('Watch me go');
    const seen: string[] = [];
    a.sync.subscribe(() => {
      const act = a.ready().activity;
      const label = !act
        ? 'idle'
        : act.phase === 'download'
          ? 'download'
          : `upload ${String(act.done)}/${String(act.total)}`;
      if (seen.at(-1) !== label) seen.push(label);
    });
    await a.sync.syncNow();
    expect(seen).toEqual(['idle', 'upload 0/1', 'upload 1/1', 'download', 'idle']);
  });

  it('stops reporting progress when an upload fails', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    await a.join('merge');
    await a.add('Nope');
    cloud.failNextPush('offline', 'No internet connection.');
    await a.sync.syncNow();
    expect(a.ready().activity).toBeNull();
  });

  it('says how many changes arrived and from what', async () => {
    const cloud = fakeCloud();
    const phone = await device(cloud, 1, 'phone');
    const pc = await device(cloud, 2);
    await phone.join('merge');
    await pc.join('merge');
    let told = 0;
    pc.sync.onRemoteRows(() => (told += 1));
    await pc.sync.check();
    expect(told).toBe(0);
    expect(pc.ready().note).toBeNull();
    await phone.add('News');
    await phone.sync.syncNow();
    await pc.sync.check();
    expect(told).toBe(1);
    expect(pc.ready().note).toMatch(/^Updated from Drive: \d+ changes? from your phone$/);
    pc.sync.dismissNote();
    expect(pc.ready().note).toBeNull();
  });

  it('"use Google Drive data" saves a local copy first, then replaces', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    const b = await device(cloud, 2);
    await a.add('Cloud');
    await a.join('merge');
    await b.add('Local');
    await b.join('use_other');
    expect(cloud.calls).toContain('backup');
    expect(b.titles()).toEqual(['Cloud']);
  });

  it('"keep this device" sends the other devices back to the consent screen', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    const b = await device(cloud, 2);
    await a.add('From A');
    await a.join('merge');
    await b.add('From B');
    await b.join('keep_this');
    expect(b.titles()).toEqual(['From B']);
    expect(await a.sync.syncNow()).toMatchObject({ ok: false, code: 'replaced' });
    expect(a.sync.view().state).toBe('setup');
    expect(a.titles()).toEqual(['From A']);
  });

  it('keeps a batch after a failed upload and sends it on the next try', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    await a.join('merge');
    await a.add('Offline work');
    cloud.failNextPush('offline', 'No internet connection.');
    expect(await a.sync.syncNow()).toMatchObject({ ok: false, code: 'offline' });
    expect(a.ready()).toMatchObject({ error: { code: 'offline' } });
    expect(a.ready().pending).toBeGreaterThan(0);
    expect(await a.sync.syncNow()).toEqual({ ok: true });
    const b = await device(cloud, 2);
    await b.join('merge');
    expect(b.titles()).toEqual(['Offline work']);
  });

  it('reports data that could not be read, after applying what could', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    const b = await device(cloud, 2);
    await a.join('merge');
    await b.join('merge');
    await a.add('Readable');
    await a.sync.syncNow();
    cloud.setProblems(1);
    expect(await b.sync.syncNow()).toMatchObject({ ok: false, code: 'unreadable' });
    expect(b.titles()).toEqual(['Readable']);
  });

  it('does not upload by itself until Auto-sync is switched on', async () => {
    const a = await device(fakeCloud(), 1);
    await a.join('merge');
    a.sync.noteLocalChange();
    expect(a.timer()).toBeNull();
    a.sync.setAutoSync(true);
    a.sync.noteLocalChange();
    expect(a.timer()?.ms).toBe(30_000);
    await a.sync.disconnect();
    expect(a.timer()).toBeNull();
    expect(a.sync.view().state).toBe('disconnected');
  });

  it('a profile that came over Wi-Fi waits for its own sign-in, then merges', async () => {
    const cloud = fakeCloud();
    const pc = await device(cloud, 1);
    await pc.add('From PC');
    await pc.join('merge');
    cloud.calls.length = 0;
    const phone = await device(cloud, 2, 'phone', 'joined');
    expect(phone.sync.view()).toEqual({ state: 'signin_needed', account: 'me@example.test' });
    await phone.sync.check();
    expect(await phone.sync.syncNow()).toMatchObject({ ok: false, code: 'not_ready' });
    expect(cloud.calls).toEqual([]);
    expect(await phone.sync.connect()).toEqual({ ok: true });
    expect(phone.sync.view().state).toBe('ready');
    expect(phone.titles()).toEqual(['From PC']);
  });

  it('a database that no longer knows its cloud device goes back to setup', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    await a.join('merge');
    a.raw.exec('DELETE FROM cloud_state');
    await a.sync.start();
    expect(a.sync.view().state).toBe('setup');
  });
});
