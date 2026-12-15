import { describe, expect, it } from 'vitest';
import { parseCivilDate, unwrap } from '@azu/core';
import { runSyncSession, type LanWire } from '@azu/app-shell';
import { testApi } from './support.js';

const once = (title: string) => ({
  title,
  schedule: {
    kind: 'once' as const,
    horizon: 'dated' as const,
    date: unwrap(parseCivilDate('2026-12-10')),
    startTime: null,
    endTime: null,
  },
});

async function device(seed: number) {
  const env = await testApi(undefined, { seed });
  const titles = () =>
    env.raw
      .prepare('SELECT title FROM tasks WHERE deleted_at_utc IS NULL ORDER BY title')
      .all()
      .map((r) => r['title']);
  return { ...env, titles, add: (title: string) => env.api.createTask(once(title)) };
}

/** Two ends of an in-memory channel. A "copy" is the sender's row titles, as a stand-in. */
function pair(onCopy: { from: () => string[] }[]) {
  const queues: [string[], string[]] = [[], []];
  const waiters: [((s: string) => void) | null, ((s: string) => void) | null] = [null, null];
  const copies: [string[][], string[][]] = [[], []];
  const copyWaiters: [((c: string[]) => void) | null, ((c: string[]) => void) | null] = [
    null,
    null,
  ];
  const end = (me: 0 | 1): LanWire => {
    const other = (1 - me) as 0 | 1;
    return {
      send(m) {
        const w = waiters[other];
        if (w) {
          waiters[other] = null;
          w(m);
        } else queues[other].push(m);
        return Promise.resolve();
      },
      recv() {
        const m = queues[me].shift();
        if (m !== undefined) return Promise.resolve(m);
        return new Promise((resolve) => (waiters[me] = resolve));
      },
      sendCopy() {
        const c = onCopy[me]!.from();
        const w = copyWaiters[other];
        if (w) {
          copyWaiters[other] = null;
          w(c);
        } else copies[other].push(c);
        return Promise.resolve();
      },
      // Like Rust, a receive blocks until the copy arrives.
      receiveCopy() {
        const c = copies[me].shift();
        if (c) return Promise.resolve(c.length);
        return new Promise(
          (resolve) =>
            (copyWaiters[me] = (got) => {
              resolve(got.length);
            }),
        );
      },
    };
  };
  return [end(0), end(1)] as const;
}

describe('runSyncSession', () => {
  it('merge brings both devices to the same rows', async () => {
    const a = await device(1);
    const b = await device(2);
    unwrap(await a.add('Plan trip'));
    unwrap(await b.add('Buy tickets'));
    const [wa, wb] = pair([
      { from: a.titles as () => string[] },
      { from: b.titles as () => string[] },
    ]);
    let asked = 0;
    const [ra, rb] = await Promise.all([
      runSyncSession(wa, a.db, true, (mine, theirs) => {
        asked++;
        expect(mine.tasks).toBe(1);
        expect(theirs.tasks).toBe(1);
        return Promise.resolve('merge');
      }),
      runSyncSession(wb, b.db, false, () => Promise.reject(new Error('only the scanner decides'))),
    ]);
    expect(asked).toBe(1);
    expect(ra.choice).toBe('merge');
    expect(rb.choice).toBe('merge');
    expect(a.titles()).toEqual(['Buy tickets', 'Plan trip']);
    expect(b.titles()).toEqual(a.titles());
  });

  it('"use other device" on the scanner makes the other side send its copy', async () => {
    const a = await device(1);
    const b = await device(2);
    unwrap(await a.add('A'));
    unwrap(await b.add('B'));
    const [wa, wb] = pair([{ from: () => ['a'] }, { from: () => ['b1', 'b2'] }]);
    const [ra, rb] = await Promise.all([
      runSyncSession(wa, a.db, true, () => Promise.resolve('use_other')),
      runSyncSession(wb, b.db, false, () => Promise.resolve(null)),
    ]);
    expect(ra).toEqual({ choice: 'use_other', applied: 2 });
    expect(rb).toEqual({ choice: 'keep_this', applied: 0 });
  });

  it('cancel on the scanner ends both sides with nothing changed', async () => {
    const a = await device(1);
    const b = await device(2);
    unwrap(await a.add('A'));
    unwrap(await b.add('B'));
    const [wa, wb] = pair([{ from: () => [] }, { from: () => [] }]);
    const [ra, rb] = await Promise.all([
      runSyncSession(wa, a.db, true, () => Promise.resolve(null)),
      runSyncSession(wb, b.db, false, () => Promise.resolve(null)),
    ]);
    expect(ra.choice).toBe('cancelled');
    expect(rb.choice).toBe('cancelled');
    expect(a.titles()).toEqual(['A']);
    expect(b.titles()).toEqual(['B']);
  });

  it('an empty scanner takes the other copy without asking', async () => {
    const a = await device(1);
    const b = await device(2);
    unwrap(await b.add('B'));
    const [wa, wb] = pair([{ from: () => [] }, { from: () => ['b'] }]);
    const [ra] = await Promise.all([
      runSyncSession(wa, a.db, true, () => Promise.reject(new Error('no question expected'))),
      runSyncSession(wb, b.db, false, () => Promise.resolve(null)),
    ]);
    expect(ra.choice).toBe('use_other');
  });

  it('refuses malformed messages from the other device', async () => {
    const a = await device(1);
    const wire: LanWire = {
      send: () => Promise.resolve(),
      recv: () => Promise.resolve('{"t":"counts","counts":{"projects":-1}}'),
      sendCopy: () => Promise.resolve(),
      receiveCopy: () => Promise.resolve(0),
    };
    await expect(runSyncSession(wire, a.db, true, () => Promise.resolve('merge'))).rejects.toThrow(
      'unexpected',
    );
  });
});
