import type { NotificationsApi } from '@azu/ui';
import type { FiringEvent } from '@azu/storage-sqlite';
import type { MirrorEntry, ReminderPlugin } from '@azu/app-shell';

const MAX_TIMER_MS = 24 * 60 * 60 * 1000;

/**
 * Web reminders (§8.1): honest about the limit. Timers run only while a Questline tab is open,
 * so the browser shows a reminder only then; the app says so in Settings. Timers are armed
 * for the next 24 hours and the app re-syncs the window every hour.
 */
export function createWebReminderPlugin(nowMs: () => number = () => Date.now()): ReminderPlugin {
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

export const webNotifications: NotificationsApi = {
  limitation:
    'In the browser, reminders appear only while a Questline tab is open. For reminders that always arrive, use the Android or Windows app.',
  status: () => {
    const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
    return Promise.resolve({
      notificationsEnabled: granted,
      exactAlarms: granted,
      fullScreen: granted,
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
