import { invoke } from '@tauri-apps/api/core';
import { firingKey, type PlannedFiring } from '@azu/core';
import type { FiringEvent } from '@azu/storage-sqlite';
import type { DeviceApi, DeviceInfo, NotificationsApi } from '@azu/ui';

/** One JSON-mirror entry (DESIGN.md §8.1.1): everything Kotlin needs to post without Rust. */
export interface MirrorEntry {
  readonly firingKey: string;
  readonly fireAtUtc: number;
  readonly title: string;
  readonly delivery: 'notification' | 'alarm';
  readonly snoozeMinutes: number;
  readonly taskId: string;
}

/** Events the plugin queued (delivered, snoozed, dismissed, missed); see FiringEvent. */
export type PendingEvent = FiringEvent;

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
  firingKey: firingKey(f.reminderId, f.occurrenceKey),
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

/** The screens' view of reminder permissions on Android (§8.1.1). */
export const androidNotifications: NotificationsApi = {
  status: async () => {
    const s = await native.status();
    return {
      notificationsEnabled: s.notificationsEnabled,
      exactAlarms: s.canScheduleExactAlarms,
      fullScreen: s.canUseFullScreenIntent,
    };
  },
  requestPermission: async () => (await native.requestNotificationPermission()).granted,
  openExactAlarmSettings: async () => {
    await native.openExactAlarmSettings();
  },
  openNotificationSettings: async () => {
    await native.openNotificationSettings();
  },
  openFullScreenSettings: async () => {
    await native.openFullScreenSettings();
  },
};

/** Maker, share sheet and the app's settings page on Android (§8.1.1, §11.1). */
export const androidDevice: DeviceApi = {
  info: () => invoke<DeviceInfo>('plugin:azu-native|device_info'),
  share: async (text) => {
    await invoke('plugin:azu-native|share_text', { text });
  },
  openAppSettings: async () => {
    await invoke('plugin:azu-native|open_app_settings');
  },
};
