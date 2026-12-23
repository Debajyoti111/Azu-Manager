import { describe, expect, it } from 'vitest';
import {
  parseCivilDate,
  parseWallTime,
  TaskService,
  unwrap,
  weekdayMaskFromDays,
  type CivilDate,
  type EntityId,
  type WallTime,
} from '@azu/core';
import { freshStore } from './support.js';

const d = (s: string): CivilDate => unwrap(parseCivilDate(s));
const t = (s: string): WallTime => unwrap(parseWallTime(s));

async function setup() {
  const env = await freshStore();
  const changed: EntityId[][] = [];
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => t('00:00'),
    onRemindersMayChange: (ids) => changed.push([...ids]),
  });
  return { ...env, service, changed };
}

describe('TaskService.updateTask', () => {
  it('moves an inbox task onto a date and tells reminders', async () => {
    const env = await setup();
    const task = unwrap(
      await env.service.createTask({
        title: 'Call bank',
        schedule: { kind: 'once', horizon: 'unscheduled' },
      }),
    );
    const next = unwrap(
      await env.service.updateTask(task.id, {
        title: '  Call the bank ',
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: d('2026-12-10'),
          startTime: t('10:00'),
          endTime: null,
        },
      }),
    );
    expect(next.title).toBe('Call the bank');
    expect(next.schedule).toMatchObject({ horizon: 'dated', date: '2026-12-10' });
    expect(env.changed).toContainEqual([task.id]);
    const row = env.raw
      .prepare('SELECT start_date, start_time FROM tasks WHERE id = ?')
      .get(task.id);
    expect(row).toEqual({ start_date: '2026-12-10', start_time: '10:00' });
  });

  it('refuses to turn a task into a habit and leaves it unchanged', async () => {
    const env = await setup();
    const task = unwrap(
      await env.service.createTask({
        title: 'Read',
        schedule: { kind: 'once', horizon: 'unscheduled' },
      }),
    );
    const r = await env.service.updateTask(task.id, {
      schedule: {
        kind: 'recurring',
        horizon: 'flexible',
        weekdays: unwrap(weekdayMaskFromDays([1])),
        activeDateRange: null,
      },
    });
    expect(r.ok).toBe(false);
    expect(env.raw.prepare('SELECT kind FROM tasks WHERE id = ?').get(task.id)).toEqual({
      kind: 'once',
    });
  });

  it('keeps a dated task inside its new project', async () => {
    const env = await setup();
    const project = unwrap(
      await env.projects.createProject({
        title: 'Trip',
        dates: { start: d('2026-12-20'), end: d('2026-12-27') },
      }),
    );
    const task = unwrap(
      await env.service.createTask({
        title: 'Pack',
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: d('2026-12-10'),
          startTime: null,
          endTime: null,
        },
      }),
    );
    expect((await env.service.updateTask(task.id, { projectId: project.id })).ok).toBe(false);
    const moved = unwrap(
      await env.service.updateTask(task.id, {
        projectId: project.id,
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: d('2026-12-21'),
          startTime: null,
          endTime: null,
        },
      }),
    );
    expect(moved.projectId).toBe(project.id);
  });
});

describe('ProjectService.createProject', () => {
  it('validates the draft', async () => {
    const env = await setup();
    expect(
      (
        await env.projects.createProject({
          title: ' ',
          dates: { start: d('2026-12-01'), end: null },
        })
      ).ok,
    ).toBe(false);
    const p = unwrap(
      await env.projects.createProject({
        title: 'Home',
        dates: { start: d('2026-12-01'), end: null },
      }),
    );
    expect(p).toMatchObject({ title: 'Home', status: 'active', colorToken: 'indigo' });
  });
});
