import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MirrorEntry } from '../src/adapters/native.js';
import { createWindowsReminderPlugin } from '../src/adapters/windows-reminders.js';

const HOUR = 60 * 60 * 1000;

const entry = (firingKey: string, fireAtUtc: number): MirrorEntry => ({
  firingKey,
  fireAtUtc,
  title: 'Meds',
  delivery: 'notification',
  snoozeMinutes: 10,
  taskId: 't1',
});

describe('createWindowsReminderPlugin', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records a delivery when a timer fires', async () => {
    const plugin = createWindowsReminderPlugin();
    await plugin.setWindow([entry('a', HOUR)]);
    expect((await plugin.takePendingEvents()).events).toEqual([]);
    vi.advanceTimersByTime(HOUR);
    expect((await plugin.takePendingEvents()).events).toEqual([
      { type: 'delivered', firingKey: 'a', atUtc: HOUR },
    ]);
    expect((await plugin.takePendingEvents()).events).toEqual([]);
  });

  it('arms only firings within the next 24 hours', async () => {
    const plugin = createWindowsReminderPlugin();
    await plugin.setWindow([entry('past', -1), entry('near', 2 * HOUR), entry('far', 25 * HOUR)]);
    vi.advanceTimersByTime(26 * HOUR);
    const keys = (await plugin.takePendingEvents()).events.map((e) => e.firingKey);
    expect(keys).toEqual(['near']);
  });

  it('drops the old timers when a new window arrives', async () => {
    const plugin = createWindowsReminderPlugin();
    await plugin.setWindow([entry('old', HOUR)]);
    await plugin.setWindow([entry('new', 2 * HOUR)]);
    vi.advanceTimersByTime(3 * HOUR);
    const keys = (await plugin.takePendingEvents()).events.map((e) => e.firingKey);
    expect(keys).toEqual(['new']);
  });
});
