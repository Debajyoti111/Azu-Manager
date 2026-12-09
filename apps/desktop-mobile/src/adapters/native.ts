import { invoke } from '@tauri-apps/api/core';
import type { PlannedFiring } from '@azu/core';

/** One JSON-mirror entry (DESIGN.md §8.1.1): everything Kotlin needs to post without Rust. */
export interface MirrorEntry {
  readonly firingKey: string;
  readonly fireAtUtc: number;
  readonly title: string;
  readonly delivery: 'notification' | 'alarm';
  readonly snoozeMinutes: number;
  readonly taskId: string;
}

export interface PendingEvent {
  readonly type: 'delivered' | 'snoozed' | 'dismissed' | 'missed';
  readonly firingKey: string;
  readonly atUtc: number;
  readonly untilUtc?: number;
}

export interface NotificationStatus {
  readonly notificationsEnabled: boolean;
  readonly canScheduleExactAlarms: boolean;
  readonly canUseFullScreenIntent: boolean;
  readonly alarmChannelImportance: number;
  readonly reminderChannelImportance: number;
  readonly manufacturer: string;
  readonly sdkInt: number;
}

export const toMirrorEntry = (f: PlannedFiring): MirrorEntry => ({
  firingKey: `${f.reminderId}|${f.occurrenceKey}`,
  fireAtUtc: f.fireAtUtc,
  title: f.title,
  delivery: f.delivery,
  snoozeMinutes: f.snoozeMinutes,
  taskId: f.taskId,
});

/** The Kotlin plugin is the only writer of the mirror; the app hands it the window. */
export const native = {
  setWindow: (entries: readonly MirrorEntry[]) =>
    invoke('plugin:azu-native|set_window', { entries }),
  takePendingEvents: () =>
    invoke<{ events: PendingEvent[] }>('plugin:azu-native|take_pending_events'),
  status: () => invoke<NotificationStatus>('plugin:azu-native|notification_status'),
  requestNotificationPermission: () =>
    invoke<{ granted: boolean }>('plugin:azu-native|request_notification_permission'),
  openExactAlarmSettings: () => invoke('plugin:azu-native|open_exact_alarm_settings'),
  openNotificationSettings: () => invoke('plugin:azu-native|open_notification_settings'),
  openFullScreenSettings: () => invoke('plugin:azu-native|open_full_screen_settings'),
};
