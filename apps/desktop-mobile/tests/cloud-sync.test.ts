import { describe, expect, it } from 'vitest';
import { parseCivilDate, unwrap } from '@azu/core';
import { createCloudSync, type CloudWire, type Timers } from '@azu/app-shell';
import { testApi } from './support.js';

/** A stand-in for Rust plus the store: plaintext batches per device, numbered from 1. */
function fakeCloud() {
  let blobs = new Map<string, Map<number, string>>();
  let minted = 0;
  let generation = 0;
  const calls: string[] = [];
  let failPush: { code: string; message: string } | null = null;
  let problems = 0;

  function wire(): CloudWire {
    let device: { id: string; generation: number } | null = null;
    let connected = false;
    return {
      status: () =>
        Promise.resolve(
          !connected
            ? { state: 'disconnected' }
            : device && device.generation === generation
              ? { state: 'ready', account: 'me@example.test', deviceId: device.id }
              : { state: 'connected', account: 'me@example.test' },
        ),
      connect: () => {
        connected = true;
        return Promise.resolve();
      },
      cancel: () => Promise.resolve(),
      unlock: (key) =>
        key === 'right'
          ? Promise.resolve()
          : Promise.reject(Object.assign(new Error('no'), { code: 'wrong_key' })),
      pull: (cursors) => {
        if (device && device.generation !== generation)
          return Promise.reject(Object.assign(new Error('replaced'), { code: 'replaced' }));
        const batches = [...blobs].flatMap(([deviceId, seqs]) =>
          deviceId === device?.id
            ? []
            : [...seqs]
                .filter(([seq]) => seq > (cursors[deviceId] ?? 0))
                .map(([seq, payload]) => ({ deviceId, seq, payload })),
        );
        return Promise.resolve({ batches, problems });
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
        if (!device || device.generation !== generation)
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
    setProblems: (n: number) => {
      problems = n;
    },
  };
}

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

async function device(cloud: ReturnType<typeof fakeCloud>, seed: number) {
  const env = await testApi(undefined, { seed });
  const t = manualTimers();
  const sync = createCloudSync({
    wire: cloud.wire(),
    db: env.db,
    nowUtc: () => env.clock.nowUtcMs(),
    timers: t.timers,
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
  return { ...env, sync, titles, add, join, timer: t.pending };
}

describe('cloud sync', () => {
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

  it('a wrong recovery key leaves the device in setup', async () => {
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
    await a.sync.syncNow();
    expect(a.titles()).toEqual(['From A', 'From B']);
    await a.add('Later');
    await a.sync.syncNow();
    await b.sync.syncNow();
    expect(b.titles()).toEqual(['From A', 'From B', 'Later']);
  });

  it('tells listeners when rows from another device arrived', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    const b = await device(cloud, 2);
    await a.join('merge');
    await b.join('merge');
    let told = 0;
    b.sync.onRemoteRows(() => (told += 1));
    await b.sync.syncNow();
    expect(told).toBe(0);
    await a.add('News');
    await a.sync.syncNow();
    await b.sync.syncNow();
    expect(told).toBe(1);
  });

  it('"use Google Drive data" saves a local copy first, then replaces', async () => {
    const cloud = fakeCloud();
    const a = await device(cloud, 1);
    const b = await device(cloud, 2);
    await a.add('Cloud');
    await a.join('merge');
    await b.add('Local');
    await b.join('use_other');
    expect(cloud.calls).toEqual(['backup']);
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
    expect(a.sync.view()).toMatchObject({ state: 'ready', error: { code: 'offline' } });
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

  it('schedules a sync 30 s after a local change, only when connected', async () => {
    const a = await device(fakeCloud(), 1);
    a.sync.noteLocalChange();
    expect(a.timer()).toBeNull();
    await a.join('merge');
    a.sync.noteLocalChange();
    expect(a.timer()?.ms).toBe(30_000);
    await a.sync.disconnect();
    expect(a.timer()).toBeNull();
    expect(a.sync.view().state).toBe('disconnected');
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
