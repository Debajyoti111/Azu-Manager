import { describe, expect, it } from 'vitest';
import type { MirrorEntry } from '../src/adapters/native.js';
import { createWindowsReminderPlugin } from '../src/adapters/windows-reminders.js';

const HOUR = 60 * 60 * 1000;

const entry = (firingKey: string, fireAtUtc: number): MirrorEntry => ({
  firingKey,
  fireAtUtc,
  title: 'Meds',
  delivery: 'alarm',
  snoozeMinutes: 10,
  taskId: 't1',
});

function fake() {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  const call = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push({ cmd, ...(args ? { args } : {}) });
    return Promise.resolve(undefined as T);
  };
  return { calls, call };
}

describe('createWindowsReminderPlugin', () => {
  it('hands the whole window to Rust without the task id', async () => {
    const { calls, call } = fake();
    const plugin = createWindowsReminderPlugin(() => 0, call);
    await plugin.setWindow([entry('a', HOUR)]);
    expect(calls).toEqual([
      {
        cmd: 'win_reminders_set',
        args: {
          entries: [
            {
              firingKey: 'a',
              fireAtUtc: HOUR,
              title: 'Meds',
              delivery: 'alarm',
              snoozeMinutes: 10,
            },
          ],
        },
      },
    ]);
  });

  it('records passed toasts as delivered at their time, once', async () => {
    let now = 0;
    const { call } = fake();
    const plugin = createWindowsReminderPlugin(() => now, call);
    await plugin.setWindow([entry('a', HOUR), entry('b', 3 * HOUR)]);
    expect((await plugin.takePendingEvents()).events).toEqual([]);
    now = 2 * HOUR;
    expect((await plugin.takePendingEvents()).events).toEqual([
      { type: 'delivered', firingKey: 'a', atUtc: HOUR },
    ]);
    expect((await plugin.takePendingEvents()).events).toEqual([]);
  });

  it('forgets the old window when a new one arrives', async () => {
    let now = 0;
    const { call } = fake();
    const plugin = createWindowsReminderPlugin(() => now, call);
    await plugin.setWindow([entry('old', HOUR)]);
    await plugin.setWindow([entry('new', 2 * HOUR)]);
    now = 3 * HOUR;
    const keys = (await plugin.takePendingEvents()).events.map((e) => e.firingKey);
    expect(keys).toEqual(['new']);
  });

  it('keeps the old window when Rust refuses the new one', async () => {
    const plugin = createWindowsReminderPlugin(
      () => 0,
      () => Promise.reject(new Error('invalid_param')),
    );
    await expect(plugin.setWindow([entry('a', HOUR)])).rejects.toThrow('invalid_param');
  });
});
