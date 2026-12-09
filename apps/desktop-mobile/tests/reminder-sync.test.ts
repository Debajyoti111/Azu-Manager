import { describe, expect, it } from 'vitest';
import { parseWallTime, unwrap, weekdayMaskFromDays } from '@azu/core';
import type { FiringEvent } from '@azu/storage-sqlite';
import type { MirrorEntry } from '../src/adapters/native.js';
import { createReminderSync, type ReminderPlugin } from '../src/app/reminder-sync.js';
import { testApi } from './support.js';

/** A stand-in for the Kotlin plugin: keeps the last window and queues events. */
function fakePlugin() {
  const windows: MirrorEntry[][] = [];
  let queued: FiringEvent[] = [];
  const plugin: ReminderPlugin = {
    setWindow: (entries) => {
      windows.push([...entries]);
      return Promise.resolve();
    },
    takePendingEvents: () => {
      const events = queued;
      queued = [];
      return Promise.resolve({ events });
    },
  };
  return {
    plugin,
    windows,
    queue: (e: FiringEvent) => {
      queued.push(e);
    },
  };
}

async function setup() {
  const env = await testApi();
  const fake = fakePlugin();
  const sync = createReminderSync({ db: env.db, clock: env.clock, plugin: fake.plugin });
  const habit = unwrap(
    await env.api.createTask({
      title: 'Meds',
      schedule: {
        kind: 'recurring',
        horizon: 'intraday',
        weekdays: unwrap(weekdayMaskFromDays([0, 1, 2, 3, 4, 5, 6])),
        startTime: unwrap(parseWallTime('20:00')),
        endTime: null,
        activeDateRange: null,
      },
    }),
  );
  unwrap(await env.api.addReminder(habit.id, { delivery: 'alarm', trigger: { mode: 'at_start' } }));
  return { ...env, ...fake, sync, habit };
}

describe('reminder sync', () => {
  it('hands the plugin a 7-day window of mirror entries', async () => {
    const env = await setup();
    await env.sync.request();
    const last = env.windows.at(-1)!;
    expect(last).toHaveLength(7);
    expect(last[0]).toMatchObject({
      title: 'Meds',
      delivery: 'alarm',
      snoozeMinutes: 10,
      taskId: env.habit.id,
    });
    expect(last[0]?.firingKey).toMatch(/\|.*:2026-12-09:20:00$/);
  });

  it('coalesces a burst of requests into at most two rebuilds', async () => {
    const env = await setup();
    await Promise.all([env.sync.request(), env.sync.request(), env.sync.request()]);
    expect(env.windows.length).toBeLessThanOrEqual(2);
  });

  it('applies a snooze before rebuilding, so an unrelated edit keeps it', async () => {
    const env = await setup();
    await env.sync.request();
    const first = env.windows.at(-1)![0]!;
    const fired = first.fireAtUtc;
    env.clock.set(fired + 60_000);
    env.queue({ type: 'delivered', firingKey: first.firingKey, atUtc: fired });
    env.queue({
      type: 'snoozed',
      firingKey: first.firingKey,
      atUtc: fired + 60_000,
      untilUtc: fired + 660_000,
    });
    unwrap(
      await env.api.createTask({
        title: 'Unrelated',
        schedule: { kind: 'once', horizon: 'unscheduled' },
      }),
    );
    await env.sync.request();
    expect(env.windows.at(-1)![0]).toMatchObject({
      firingKey: first.firingKey,
      fireAtUtc: fired + 660_000,
    });
  });

  it('removes today once the habit is checked off', async () => {
    const env = await setup();
    unwrap(await env.api.setOccurrence(env.habit.id, env.api.quickAddContext().today, 'done'));
    await env.sync.request();
    expect(env.windows.at(-1)!.some((e) => e.firingKey.includes('2026-12-09'))).toBe(false);
  });

  it('reports a failing plugin and keeps working afterwards', async () => {
    const env = await testApi();
    const errors: unknown[] = [];
    let fail = true;
    const sync = createReminderSync({
      db: env.db,
      clock: env.clock,
      plugin: {
        setWindow: () => (fail ? Promise.reject(new Error('plugin gone')) : Promise.resolve()),
        takePendingEvents: () => Promise.resolve({ events: [] }),
      },
      onError: (e) => errors.push(e),
    });
    await sync.request();
    expect(errors).toHaveLength(1);
    fail = false;
    await sync.request();
    expect(errors).toHaveLength(1);
  });
});
