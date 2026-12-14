import { describe, expect, it } from 'vitest';
import { parseCivilDate, parseWallTime, TaskService, unwrap, type CivilDate } from '@azu/core';
import { loadTrash, loadXpHistory, searchTasks } from '../src/index.js';
import { freshStore } from './support.js';

const d = (s: string): CivilDate => unwrap(parseCivilDate(s));

async function setup() {
  const env = await freshStore();
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
  });
  const add = async (title: string) =>
    unwrap(
      await service.createTask({
        title,
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: d('2026-12-09'),
          startTime: null,
          endTime: null,
        },
      }),
    );
  return { ...env, service, add };
}

describe('search, trash and XP history', () => {
  it('search matches titles first and treats wildcards literally', async () => {
    const env = await setup();
    await env.add('Buy milk');
    await env.add('100% effort');
    await env.add('Milkshake run');
    const milk = (await searchTasks(env.db, 'milk')).map((t) => t.title);
    expect(milk.sort()).toEqual(['Buy milk', 'Milkshake run']);
    expect((await searchTasks(env.db, '%')).map((t) => t.title)).toEqual(['100% effort']);
    expect(await searchTasks(env.db, '   ')).toEqual([]);
  });

  it('trash lists deleted tasks until they are restored', async () => {
    const env = await setup();
    const t = await env.add('Old plan');
    unwrap(await env.service.deleteTask(t.id));
    expect((await loadTrash(env.db)).map((x) => x.title)).toEqual(['Old plan']);
    expect(await searchTasks(env.db, 'plan')).toEqual([]);
    unwrap(await env.service.restoreTask(t.id));
    expect(await loadTrash(env.db)).toEqual([]);
  });

  it('XP history is zero-filled and ends today', async () => {
    const env = await setup();
    const t = await env.add('Done thing');
    unwrap(await env.service.setCompleted(t.id, true));
    const days = await loadXpHistory(env.db, d('2026-12-09'), 7);
    expect(days).toHaveLength(7);
    expect(days[0]?.date).toBe('2026-12-03');
    expect(days[6]?.date).toBe('2026-12-09');
    expect(days.slice(0, 6).every((x) => x.xp === 0)).toBe(true);
  });
});
