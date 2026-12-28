import { describe, expect, it } from 'vitest';
import {
  newSyncMeta,
  parseCivilDate,
  parseWallTime,
  TaskService,
  unwrap,
  weekdayMaskFromDays,
  xpForLevel,
  type CivilDate,
  type IanaTimezone,
  type Project,
  type WallTime,
} from '@azu/core';
import {
  loadHabits,
  loadInbox,
  loadPlanned,
  loadProjects,
  loadProjectTasks,
  loadStats,
} from '../src/index.js';
import { freshStore, T0 } from './support.js';

const d = (s: string): CivilDate => unwrap(parseCivilDate(s));
const t = (s: string): WallTime => unwrap(parseWallTime(s));
const UTC = 'UTC' as IanaTimezone;
const DAY = 86_400_000;
const today = d('2026-12-09'); // Wednesday

async function setup() {
  const env = await freshStore();
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => t('00:00'),
  });
  return { ...env, service };
}

describe('loadPlanned', () => {
  it('holds open one-off tasks after today, soonest first', async () => {
    const env = await setup();
    const add = async (title: string, date: string, startTime: string | null = null) =>
      unwrap(
        await env.service.createTask({
          title,
          schedule: {
            kind: 'once',
            horizon: 'dated',
            date: d(date),
            startTime: startTime === null ? null : t(startTime),
            endTime: null,
          },
        }),
      );
    await add('Today', '2026-12-09');
    await add('Later', '2026-12-20');
    await add('Tomorrow, any time', '2026-12-10');
    await add('Tomorrow at 8', '2026-12-10', '08:00');
    const done = await add('Finished', '2026-12-11');
    unwrap(await env.service.setCompleted(done.id, true));
    unwrap(await env.service.deleteTask((await add('In the Trash', '2026-12-11')).id));
    expect((await loadPlanned(env.db, today)).map((x) => x.title)).toEqual([
      'Tomorrow at 8',
      'Tomorrow, any time',
      'Later',
    ]);
  });
});

describe('loadHabits', () => {
  it('builds the week strip from the creation day, with misses and today open', async () => {
    const env = await setup();
    env.clock.set(T0 - 3 * DAY); // created Sunday Dec 6
    const habit = unwrap(
      await env.service.createTask({
        title: 'Stretch',
        schedule: {
          kind: 'recurring',
          horizon: 'flexible',
          weekdays: unwrap(weekdayMaskFromDays([0, 1, 2, 3, 4, 5, 6])),
          activeDateRange: null,
        },
      }),
    );
    env.clock.set(T0);
    unwrap(await env.service.setOccurrence(habit.id, d('2026-12-06'), 'done'));
    unwrap(await env.service.setOccurrence(habit.id, d('2026-12-08'), 'skipped'));

    const [view] = await loadHabits(env.db, today, UTC);
    expect(view?.week.map((w) => w.state)).toEqual([
      'not_due', // Dec 3
      'not_due',
      'not_due',
      'done', // Dec 6
      'missed',
      'skipped',
      'open', // today
    ]);
    // One done, one miss (skips ignored, today still open).
    expect(view?.strength).toBe(12);
  });

  it('marks days outside the weekday mask as not due and hides ended habits', async () => {
    const env = await setup();
    env.clock.set(T0 - 10 * DAY);
    unwrap(
      await env.service.createTask({
        title: 'Gym',
        schedule: {
          kind: 'recurring',
          horizon: 'intraday',
          weekdays: unwrap(weekdayMaskFromDays([1, 3, 5])),
          startTime: t('07:00'),
          endTime: null,
          activeDateRange: null,
        },
      }),
    );
    env.clock.set(T0);
    const [view] = await loadHabits(env.db, today, UTC);
    // Dec 3 Thu .. Dec 9 Wed
    expect(view?.week.map((w) => w.state)).toEqual([
      'not_due',
      'missed', // Fri
      'not_due',
      'not_due',
      'missed', // Mon
      'not_due',
      'open', // Wed
    ]);
    env.raw.prepare("UPDATE tasks SET status = 'ended'").run();
    expect(await loadHabits(env.db, today, UTC)).toEqual([]);
  });
});

describe('loadProjects and loadProjectTasks', () => {
  it('counts one-off tasks and averages their progress', async () => {
    const env = await setup();
    const project = await env.store.runInTransaction(async (uow) => {
      const p: Project = {
        ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
        id: env.ids.newId(),
        title: 'Move house',
        description: '',
        dates: { start: d('2026-12-01'), end: null },
        status: 'active',
        colorToken: 'indigo',
        iconToken: 'folder',
        coverId: null,
        attachmentsOn: true,
        diariesOn: true,
      };
      await uow.putProject(p);
      return p;
    });
    const inProject = (title: string) =>
      env.service.createTask({
        title,
        projectId: project.id,
        schedule: { kind: 'once', horizon: 'dated', date: today, startTime: null, endTime: null },
      });
    const a = unwrap(await inProject('Book van'));
    const b = unwrap(await inProject('Pack books'));
    unwrap(await inProject('Cancel internet'));
    unwrap(await env.service.setCompleted(a.id, true));
    unwrap(await env.service.addSubtask(b.id, 'Shelf 1'));
    const s2 = unwrap(await env.service.addSubtask(b.id, 'Shelf 2'));
    unwrap(await env.service.setSubtaskDone(b.id, s2.id, true));

    const [view] = await loadProjects(env.db);
    expect(view?.openTasks).toBe(2);
    expect(view?.doneTasks).toBe(1);
    expect(view?.progress).toBeCloseTo((1 + 0.5 + 0) / 3);

    const titles = (await loadProjectTasks(env.db, project.id)).map((x) => x.title);
    expect(titles.at(-1)).toBe('Book van'); // completed last
    expect(titles).toHaveLength(3);
  });
});

describe('loadInbox and loadStats', () => {
  it('lists open undated tasks and today XP', async () => {
    const env = await setup();
    const inbox = unwrap(
      await env.service.createTask({
        title: 'Call bank',
        schedule: { kind: 'once', horizon: 'unscheduled' },
      }),
    );
    const done = unwrap(
      await env.service.createTask({
        title: 'Water plants',
        schedule: { kind: 'once', horizon: 'dated', date: today, startTime: null, endTime: null },
      }),
    );
    unwrap(await env.service.setCompleted(done.id, true));

    expect((await loadInbox(env.db)).map((x) => x.id)).toEqual([inbox.id]);
    const stats = await loadStats(env.db, today);
    expect(stats.xpToday).toBeGreaterThan(0);
    expect(stats.totalXp).toBe(stats.xpToday);
    // The task and the daily sweep are enough for the second level.
    expect(stats.level).toBe(2);
    expect(stats.xpIntoLevel).toBe(stats.totalXp - xpForLevel(2));
  });

  it('counts a day up to the cap, whatever order its tasks were done and undone in', async () => {
    const env = await setup();
    const day = d('2026-12-28');
    env.clock.set(Date.parse('2026-12-28T09:00:00Z'));
    const finish = async (i: number) => {
      const task = unwrap(
        await env.service.createTask({
          title: `Task ${String(i)}`,
          schedule: { kind: 'once', horizon: 'dated', date: day, startTime: null, endTime: null },
        }),
      );
      unwrap(await env.service.setCompleted(task.id, true));
      return task;
    };
    const tasks = [];
    for (let i = 0; i < 7; i++) tasks.push(await finish(i));
    expect(await loadStats(env.db, day)).toMatchObject({ xpToday: 100, totalXp: 100 });
    // The two past the cap were worth nothing, so undoing one of them takes nothing.
    const [first, second, third] = tasks;
    if (!first || !second || !third) throw new Error('no tasks');
    unwrap(await env.service.setCompleted(first.id, false));
    expect((await loadStats(env.db, day)).xpToday).toBe(100);
    unwrap(await env.service.setCompleted(second.id, false));
    unwrap(await env.service.setCompleted(third.id, false));
    expect((await loadStats(env.db, day)).xpToday).toBe(80);
    unwrap(await env.service.setCompleted(third.id, true));
    expect((await loadStats(env.db, day)).xpToday).toBe(100);
  });
});
