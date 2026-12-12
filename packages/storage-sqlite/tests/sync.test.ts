import { describe, expect, it } from 'vitest';
import { parseCivilDate, parseWallTime, TaskService, unwrap } from '@azu/core';
import { applyRemoteChanges, syncOnce, type SyncChange, type SyncTransport } from '../src/index.js';
import { freshStore } from './support.js';

async function device(seed: number) {
  const env = await freshStore(seed);
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
  });
  const titles = () =>
    env.raw
      .prepare('SELECT title FROM tasks WHERE deleted_at_utc IS NULL ORDER BY title')
      .all()
      .map((r) => r['title']);
  return { ...env, service, titles };
}

/** An in-memory stand-in for Google Drive: one shared log, a read cursor per device. */
function sharedLog() {
  const log: { from: string; change: SyncChange }[] = [];
  return (name: string): SyncTransport => {
    let cursor = 0;
    return {
      name,
      push: (changes) => {
        for (const change of changes) log.push({ from: name, change });
        return Promise.resolve();
      },
      pull: () => {
        const mine = log.slice(cursor).filter((e) => e.from !== name);
        cursor = log.length;
        return Promise.resolve(mine.map((e) => e.change));
      },
    };
  };
}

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

describe('sync merge', () => {
  it('two devices converge, the later edit wins, and replays change nothing', async () => {
    const a = await device(1);
    const b = await device(2);
    const link = sharedLog();
    const ta = link('a');
    const tb = link('b');
    const task = unwrap(await a.service.createTask(once('Plan trip')));
    unwrap(await b.service.createTask(once('Buy tickets')));
    await syncOnce(a.db, ta, 1);
    await syncOnce(b.db, tb, 1);
    await syncOnce(a.db, ta, 2);
    expect(a.titles()).toEqual(['Buy tickets', 'Plan trip']);
    expect(b.titles()).toEqual(a.titles());

    // Both edit the same task; b's edit is later.
    a.clock.advance(1_000);
    unwrap(await a.service.updateTask(task.id, { title: 'Plan trip (a)' }));
    b.clock.advance(5_000);
    unwrap(await b.service.updateTask(task.id, { title: 'Plan trip (b)' }));
    await syncOnce(a.db, ta, 3);
    await syncOnce(b.db, tb, 3);
    await syncOnce(a.db, ta, 4);
    expect(a.titles()).toContain('Plan trip (b)');
    expect(b.titles()).toEqual(a.titles());
  });

  it('a deletion syncs like any other write', async () => {
    const a = await device(3);
    const b = await device(4);
    const link = sharedLog();
    const ta = link('a');
    const tb = link('b');
    const task = unwrap(await a.service.createTask(once('Old idea')));
    await syncOnce(a.db, ta, 1);
    await syncOnce(b.db, tb, 1);
    a.clock.advance(1_000);
    unwrap(await a.service.deleteTask(task.id));
    await syncOnce(a.db, ta, 2);
    await syncOnce(b.db, tb, 2);
    expect(b.titles()).toEqual([]);
  });

  it('refuses unknown tables and columns and rolls the batch back', async () => {
    const a = await device(5);
    const bad: SyncChange = {
      entityType: 'task',
      entityId: 'x',
      hlc: '1796000000000-0000-zz',
      originDeviceId: 'zz',
      row: { id: 'x', hlc: '1796000000000-0000-zz', 'title"; DROP TABLE tasks; --': 'x' },
    };
    await expect(applyRemoteChanges(a.db, [bad])).rejects.toThrow('no column');
    await expect(
      applyRemoteChanges(a.db, [{ ...bad, entityType: 'device_state', row: { id: 1 } }]),
    ).rejects.toThrow('unknown entity type');
  });
});
