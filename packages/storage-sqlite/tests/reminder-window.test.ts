import { describe, expect, it } from 'vitest';
import {
  firingKey,
  parseCivilDate,
  parseWallTime,
  TaskService,
  unwrap,
  weekdayMaskFromDays,
  type CivilDate,
  type IanaTimezone,
  type WallTime,
} from '@azu/core';
import { applyFiringEvents, buildReminderWindow } from '../src/index.js';
import { freshStore, T0 } from './support.js';

const d = (s: string): CivilDate => unwrap(parseCivilDate(s));
const t = (s: string): WallTime => unwrap(parseWallTime(s));
const UTC = 'UTC' as IanaTimezone;
const MIN = 60_000;
const today = d('2026-12-09'); // T0 = 09:00 UTC

async function setup() {
  const env = await freshStore();
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => t('00:00'),
  });
  const window = () => buildReminderWindow(env.db, { nowUtc: env.clock.nowUtcMs(), zone: UTC });
  const firings = () =>
    env.raw.prepare('SELECT state, fire_at_utc FROM reminder_firings ORDER BY fire_at_utc').all();
  return { ...env, service, window, firings };
}

async function dailyHabitWithAlarm(env: Awaited<ReturnType<typeof setup>>) {
  const habit = unwrap(
    await env.service.createTask({
      title: 'Meds',
      schedule: {
        kind: 'recurring',
        horizon: 'intraday',
        weekdays: unwrap(weekdayMaskFromDays([0, 1, 2, 3, 4, 5, 6])),
        startTime: t('20:00'),
        endTime: null,
        activeDateRange: null,
      },
    }),
  );
  const reminder = unwrap(
    await env.service.addReminder(habit.id, { delivery: 'alarm', trigger: { mode: 'at_start' } }),
  );
  return { habit, reminder };
}

describe('buildReminderWindow', () => {
  it('plans 7 days of a daily habit and caches them as scheduled', async () => {
    const env = await setup();
    await dailyHabitWithAlarm(env);
    const w = await env.window();
    expect(w).toHaveLength(7);
    expect(w[0]?.fireAtUtc).toBe(Date.parse('2026-12-09T20:00:00Z'));
    expect(w[0]?.delivery).toBe('alarm');
    expect(env.firings()).toHaveLength(7);
  });

  it('drops a habit day once it is done, and every day once the task is deleted', async () => {
    const env = await setup();
    const { habit } = await dailyHabitWithAlarm(env);
    unwrap(await env.service.setOccurrence(habit.id, today, 'done'));
    const w = await env.window();
    expect(w).toHaveLength(6);
    expect(w[0]?.occurrenceKey).toContain('2026-12-10');

    unwrap(await env.service.deleteTask(habit.id));
    expect(await env.window()).toEqual([]);
    expect(env.firings()).toEqual([]);
  });

  it('keeps minutes after the start, and rings again today when the time is changed', async () => {
    const env = await setup();
    const { habit } = await dailyHabitWithAlarm(env);
    const after = unwrap(
      await env.service.addReminder(habit.id, {
        delivery: 'notification',
        trigger: { mode: 'minutes_after', offsetMinutes: 5 },
        snoozeMinutes: 3,
      }),
    );
    env.clock.set(Date.parse('2026-12-09T20:06:00Z'));
    const [first] = (await env.window()).filter((f) => f.reminderId === after.id);
    expect(first?.fireAtUtc).toBe(Date.parse('2026-12-10T20:05:00Z'));
    const key = firingKey(after.id, `${habit.id}:2026-12-09:20:00`);
    await applyFiringEvents(
      env.db,
      [{ type: 'delivered', firingKey: key, atUtc: env.clock.nowUtcMs() }],
      env.clock.nowUtcMs(),
    );
    const later = unwrap(
      await env.service.replaceReminder(habit.id, after.id, {
        delivery: 'alarm',
        trigger: { mode: 'minutes_after', offsetMinutes: 30 },
      }),
    );
    expect(later).toMatchObject({ snoozeMinutes: 3, delivery: 'alarm', deletedAtUtc: null });
    const w = await env.window();
    expect(w.some((f) => f.reminderId === after.id)).toBe(false);
    expect(w[0]).toMatchObject({
      reminderId: later.id,
      fireAtUtc: Date.parse('2026-12-09T20:30:00Z'),
    });
  });

  it('never rings a completed one-off task', async () => {
    const env = await setup();
    const task = unwrap(
      await env.service.createTask({
        title: 'Dentist',
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: today,
          startTime: t('15:00'),
          endTime: null,
        },
      }),
    );
    unwrap(
      await env.service.addReminder(task.id, {
        delivery: 'notification',
        trigger: { mode: 'minutes_before', offsetMinutes: 30 },
      }),
    );
    expect((await env.window()).map((f) => f.fireAtUtc)).toEqual([
      Date.parse('2026-12-09T14:30:00Z'),
    ]);
    unwrap(await env.service.setCompleted(task.id, true));
    expect(await env.window()).toEqual([]);
  });

  it('keeps a snooze through an unrelated edit (§8.1.1)', async () => {
    const env = await setup();
    const { reminder } = await dailyHabitWithAlarm(env);
    const [first] = await env.window();
    const key = firingKey(reminder.id, first!.occurrenceKey);
    const fired = Date.parse('2026-12-09T20:00:00Z');
    env.clock.set(fired + MIN);
    await applyFiringEvents(
      env.db,
      [
        { type: 'delivered', firingKey: key, atUtc: fired },
        { type: 'snoozed', firingKey: key, atUtc: fired + MIN, untilUtc: fired + 11 * MIN },
      ],
      env.clock.nowUtcMs(),
    );
    // An unrelated write triggers a rebuild.
    unwrap(
      await env.service.createTask({
        title: 'Other',
        schedule: { kind: 'once', horizon: 'unscheduled' },
      }),
    );
    const w = await env.window();
    expect(w[0]).toMatchObject({
      occurrenceKey: first!.occurrenceKey,
      fireAtUtc: fired + 11 * MIN,
    });
    // The snoozed firing appears once, not also as a fresh planned firing.
    expect(w.filter((f) => f.occurrenceKey === first!.occurrenceKey)).toHaveLength(1);
  });

  it('does not plan a firing that was already delivered, dismissed or missed', async () => {
    const env = await setup();
    const { reminder } = await dailyHabitWithAlarm(env);
    const w = await env.window();
    await applyFiringEvents(
      env.db,
      [
        { type: 'dismissed', firingKey: firingKey(reminder.id, w[0]!.occurrenceKey), atUtc: T0 },
        { type: 'missed', firingKey: firingKey(reminder.id, w[1]!.occurrenceKey), atUtc: T0 },
        { type: 'delivered', firingKey: 'garbage', atUtc: T0 },
      ],
      T0,
    );
    expect((await env.window()).map((f) => f.occurrenceKey)).toEqual(
      w.slice(2).map((f) => f.occurrenceKey),
    );
  });

  it('records delivery time for the tester report', async () => {
    const env = await setup();
    const { reminder } = await dailyHabitWithAlarm(env);
    const [first] = await env.window();
    const key = firingKey(reminder.id, first!.occurrenceKey);
    await applyFiringEvents(
      env.db,
      [{ type: 'delivered', firingKey: key, atUtc: first!.fireAtUtc + 5000 }],
      T0,
    );
    // Replaying the same file is harmless.
    await applyFiringEvents(
      env.db,
      [{ type: 'delivered', firingKey: key, atUtc: first!.fireAtUtc + 5000 }],
      T0,
    );
    const row = env.raw
      .prepare(
        'SELECT state, delivered_at_utc AS at FROM reminder_firings WHERE occurrence_key = ?',
      )
      .get(first!.occurrenceKey);
    expect(row).toEqual({ state: 'fired', at: first!.fireAtUtc + 5000 });
  });
});

describe('TaskService reminders', () => {
  it('rejects a reminder the task cannot fire, and caps reminders per task', async () => {
    const env = await setup();
    const inbox = unwrap(
      await env.service.createTask({
        title: 'Someday',
        schedule: { kind: 'once', horizon: 'unscheduled' },
      }),
    );
    expect(
      (
        await env.service.addReminder(inbox.id, {
          delivery: 'alarm',
          trigger: { mode: 'at_start' },
        })
      ).ok,
    ).toBe(false);
    const { habit, reminder } = await dailyHabitWithAlarm(env);
    for (let i = 0; i < 4; i++)
      unwrap(
        await env.service.addReminder(habit.id, {
          delivery: 'notification',
          trigger: { mode: 'minutes_before', offsetMinutes: i + 1 },
        }),
      );
    expect(
      (
        await env.service.addReminder(habit.id, {
          delivery: 'notification',
          trigger: { mode: 'at_start' },
        })
      ).ok,
    ).toBe(false);
    unwrap(await env.service.deleteReminder(habit.id, reminder.id));
    expect(
      (
        await env.service.addReminder(habit.id, {
          delivery: 'notification',
          trigger: { mode: 'at_start' },
        })
      ).ok,
    ).toBe(true);
  });
});
