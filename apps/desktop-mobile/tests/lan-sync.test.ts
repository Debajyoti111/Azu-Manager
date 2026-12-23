import { describe, expect, it } from 'vitest';
import { parseCivilDate, unwrap } from '@azu/core';
import { runSyncSession, type LanWire } from '@azu/app-shell';
import { storedBytes, testApi } from './support.js';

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
      approve: () => Promise.resolve(),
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
        return Promise.resolve(true);
      },
      // Like Rust, a receive blocks until the copy arrives.
      receiveCopy() {
        const c = copies[me].shift();
        if (c) return Promise.resolve();
        return new Promise(
          (resolve) =>
            (copyWaiters[me] = () => {
              resolve();
            }),
        );
      },
    };
  };
  return [end(0), end(1)] as const;
}

const yes = () => Promise.resolve(true);
/** For a side that must not be asked. */
const never = () => Promise.reject(new Error('this side is not asked'));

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
      runSyncSession(
        wa,
        a.db,
        true,
        (mine, theirs) => {
          asked++;
          expect(mine.tasks).toBe(1);
          expect(theirs.tasks).toBe(1);
          return Promise.resolve('merge');
        },
        yes,
      ),
      runSyncSession(
        wb,
        b.db,
        false,
        () => Promise.reject(new Error('only the scanner decides')),
        yes,
      ),
    ]);
    expect(asked).toBe(1);
    expect(ra.choice).toBe('merge');
    expect(rb.choice).toBe('merge');
    expect(a.titles()).toEqual(['Buy tickets', 'Plan trip']);
    expect(b.titles()).toEqual(a.titles());
    // Each side can say what moved.
    expect([ra.applied, ra.sent]).toEqual([rb.sent, rb.applied]);
    expect(ra.applied).toBeGreaterThan(0);
    expect(ra.totals).toEqual({ projects: 0, tasks: 2, habits: 0, notes: 0 });
    expect(rb.totals).toEqual(ra.totals);
  });

  it('merge brings files along, each part once', async () => {
    const a = await device(1);
    const b = await device(2);
    const bytes = Uint8Array.from({ length: 2_500_000 }, (_, i) => (i * 13) % 251);
    const project = unwrap(
      await a.api.createProject({
        title: 'Home',
        dates: { start: unwrap(parseCivilDate('2026-12-01')), end: null },
      }),
    );
    const file = unwrap(
      await a.api.addFile(
        { role: 'file', projectId: project.id },
        { name: 'plan.pdf', mime: 'application/pdf', bytes },
      ),
    );
    const merge = async () => {
      const [wa, wb] = pair([
        { from: a.titles as () => string[] },
        { from: b.titles as () => string[] },
      ]);
      let parts = 0;
      const counted: LanWire = {
        ...wa,
        send: (m) => {
          parts += m.split('"attachment_chunk"').length - 1;
          return wa.send(m);
        },
      };
      await Promise.all([
        runSyncSession(counted, a.db, true, () => Promise.resolve('merge'), yes),
        runSyncSession(wb, b.db, false, never, yes),
      ]);
      return parts;
    };
    expect(await merge()).toBeGreaterThan(0);
    expect(await storedBytes(b.db, file)).toEqual(bytes);
    expect(await merge()).toBe(0);
  });

  it('sends nothing about the profile until the showing side allows the device', async () => {
    const a = await device(1);
    const b = await device(2);
    unwrap(await a.add('A'));
    unwrap(await b.add('Secret'));
    const [wa, wb] = pair([{ from: () => [] }, { from: () => ['secret'] }]);
    const sent: string[] = [];
    const watched: LanWire = {
      ...wb,
      send: (m) => {
        sent.push(m);
        return wb.send(m);
      },
      sendCopy: () => Promise.reject(new Error('no copy without approval')),
    };
    let answer: (ok: boolean) => void = () => undefined;
    const approval = new Promise<boolean>((resolve) => (answer = resolve));
    let asked: () => void = () => undefined;
    const isAsked = new Promise<void>((resolve) => (asked = resolve));
    const scanner = runSyncSession(wa, a.db, true, never, yes);
    const shower = runSyncSession(watched, b.db, false, never, () => {
      asked();
      return approval;
    });
    await isAsked;
    expect(sent).toEqual([]);
    answer(false);
    const [ra, rb] = await Promise.all([scanner, shower]);
    expect(sent).toEqual(['{"t":"choice","choice":"cancel"}']);
    expect(ra.choice).toBe('declined');
    expect(rb.choice).toBe('cancelled');
    expect(a.titles()).toEqual(['A']);
  });

  it('sends nothing until the scanning side allows the device too', async () => {
    const a = await device(1);
    const b = await device(2);
    unwrap(await a.add('A'));
    const [wa, wb] = pair([{ from: () => [] }, { from: () => [] }]);
    const sent: string[] = [];
    const watched: LanWire = {
      ...wa,
      approve: () => Promise.reject(new Error('it was not allowed')),
      send: (m) => {
        sent.push(m);
        return wa.send(m);
      },
    };
    const [ra, rb] = await Promise.all([
      runSyncSession(watched, a.db, true, never, () => Promise.resolve(false)),
      runSyncSession(wb, b.db, false, never, never),
    ]);
    expect(sent).toEqual(['{"t":"choice","choice":"cancel"}']);
    expect(ra.choice).toBe('cancelled');
    expect(rb.choice).toBe('declined');
  });

  it('"use other device" on the scanner makes the other side send its copy', async () => {
    const a = await device(1);
    const b = await device(2);
    unwrap(await a.add('A'));
    unwrap(await b.add('B'));
    const [wa, wb] = pair([{ from: () => ['a'] }, { from: () => ['b1', 'b2'] }]);
    const [ra, rb] = await Promise.all([
      runSyncSession(wa, a.db, true, () => Promise.resolve('use_other'), yes),
      runSyncSession(wb, b.db, false, () => Promise.resolve(null), yes),
    ]);
    expect(ra).toMatchObject({ choice: 'use_other', applied: 0 });
    expect(rb).toMatchObject({ choice: 'keep_this', applied: 0 });
  });

  it('cancel on the scanner ends both sides with nothing changed', async () => {
    const a = await device(1);
    const b = await device(2);
    unwrap(await a.add('A'));
    unwrap(await b.add('B'));
    const [wa, wb] = pair([{ from: () => [] }, { from: () => [] }]);
    const [ra, rb] = await Promise.all([
      runSyncSession(wa, a.db, true, () => Promise.resolve(null), yes),
      runSyncSession(wb, b.db, false, () => Promise.resolve(null), yes),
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
      runSyncSession(wa, a.db, true, () => Promise.reject(new Error('no question expected')), yes),
      runSyncSession(wb, b.db, false, () => Promise.resolve(null), yes),
    ]);
    expect(ra.choice).toBe('use_other');
  });

  it('refuses malformed messages from the other device', async () => {
    const a = await device(1);
    const wire: LanWire = {
      approve: () => Promise.resolve(),
      send: () => Promise.resolve(),
      recv: () => Promise.resolve('{"t":"counts","counts":{"projects":-1}}'),
      sendCopy: () => Promise.resolve(true),
      receiveCopy: () => Promise.resolve(),
    };
    await expect(
      runSyncSession(wire, a.db, true, () => Promise.resolve('merge'), yes),
    ).rejects.toThrow('unexpected');
  });
});
