import { invoke } from '@tauri-apps/api/core';
import type { NotificationsApi } from '@azu/ui';
import type { FiringEvent } from '@azu/storage-sqlite';
import type { MirrorEntry } from './native.js';
import type { ReminderPlugin } from '../app/reminder-sync.js';

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * Windows reminders (§8.1, Phase 2): Rust hands the window to Windows as scheduled toasts,
 * which appear even when Azu is closed. Windows does not report back when a toast shows, so
 * a toast whose time has passed is recorded as delivered at its scheduled time; without
 * this every Windows reminder would look missed in the tester report.
 */
export function createWindowsReminderPlugin(
  nowMs: () => number = () => Date.now(),
  call: Invoke = invoke,
): ReminderPlugin {
  let scheduled: MirrorEntry[] = [];

  return {
    async setWindow(entries) {
      await call('win_reminders_set', {
        entries: entries.map((e) => ({
          firingKey: e.firingKey,
          fireAtUtc: e.fireAtUtc,
          title: e.title,
          delivery: e.delivery,
          snoozeMinutes: e.snoozeMinutes,
        })),
      });
      scheduled = [...entries];
    },
    takePendingEvents() {
      const now = nowMs();
      const events: FiringEvent[] = scheduled
        .filter((e) => e.fireAtUtc <= now)
        .map((e) => ({ type: 'delivered', firingKey: e.firingKey, atUtc: e.fireAtUtc }));
      scheduled = scheduled.filter((e) => e.fireAtUtc > now);
      return Promise.resolve({ events });
    },
  };
}

const openSettings = () =>
  invoke<undefined>('win_open_notification_settings').then(() => undefined);

/** What Windows allows for Azu's toasts. Exact timing and full screen are always on. */
export const windowsNotifications: NotificationsApi = {
  status: async () => {
    const enabled = await invoke<boolean>('win_reminders_enabled').catch(() => false);
    return { notificationsEnabled: enabled, exactAlarms: true, fullScreen: true };
  },
  requestPermission: () => invoke<boolean>('win_reminders_enabled').catch(() => false),
  openExactAlarmSettings: openSettings,
  openNotificationSettings: openSettings,
  openFullScreenSettings: openSettings,
};
