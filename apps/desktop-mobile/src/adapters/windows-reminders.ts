import type { NotificationsApi } from '@azu/ui';
import type { FiringEvent } from '@azu/storage-sqlite';
import type { MirrorEntry } from './native.js';
import type { ReminderPlugin } from '../app/reminder-sync.js';

const MAX_TIMER_MS = 24 * 60 * 60 * 1000;

/**
 * Windows desktop reminder adapter: schedules in-process timers for upcoming reminders within
 * 24 hours and fires WebView2 OS notifications when permitted, recording deliveries for the
 * shared ReminderSync loop.
 */
export function createWindowsReminderPlugin(
  nowMs: () => number = () => Date.now(),
): ReminderPlugin {
  let timers: ReturnType<typeof setTimeout>[] = [];
  let pending: FiringEvent[] = [];

  const clearTimers = () => {
    for (const id of timers) clearTimeout(id);
    timers = [];
  };

  const notify = (entry: MirrorEntry) => {
    const atUtc = nowMs();
    pending.push({ type: 'delivered', firingKey: entry.firingKey, atUtc });
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(entry.delivery === 'alarm' ? `Alarm: ${entry.title}` : entry.title, {
        tag: entry.firingKey,
        requireInteraction: entry.delivery === 'alarm',
      });
    }
  };

  return {
    setWindow(entries) {
      clearTimers();
      const now = nowMs();
      for (const entry of entries) {
        const delay = entry.fireAtUtc - now;
        if (delay >= 0 && delay <= MAX_TIMER_MS) {
          timers.push(
            setTimeout(() => {
              notify(entry);
            }, delay),
          );
        }
      }
      return Promise.resolve();
    },
    takePendingEvents() {
      const events = pending;
      pending = [];
      return Promise.resolve({ events });
    },
  };
}

export const windowsNotifications: NotificationsApi = {
  status: () => {
    const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
    return Promise.resolve({
      notificationsEnabled: granted,
      exactAlarms: granted,
      fullScreen: false,
    });
  },
  requestPermission: async () => {
    if (typeof Notification === 'undefined') return false;
    return (await Notification.requestPermission()) === 'granted';
  },
  openExactAlarmSettings: () => Promise.resolve(),
  openNotificationSettings: () => Promise.resolve(),
  openFullScreenSettings: () => Promise.resolve(),
};
