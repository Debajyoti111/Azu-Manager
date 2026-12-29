import { invoke } from '@tauri-apps/api/core';
import type { FiringEvent } from '@azu/storage-sqlite';
import type {
  DeviceApi,
  DeviceInfo,
  HandwritingApi,
  NotificationsApi,
  Tip,
  TipWay,
  ValueResult,
} from '@azu/ui';
import type { FirstUseKeeper, MirrorEntry, OutsidePort } from '@azu/app-shell';
import { openingName } from './opening.js';

export type { MirrorEntry } from '@azu/app-shell';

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
  setBarStyle: async (dark) => {
    await invoke('plugin:azu-native|set_bar_style', { dark, opening: openingName() });
  },
  openAppSettings: async () => {
    await invoke('plugin:azu-native|open_app_settings');
  },
};

/** Rejects when `work` takes longer; the plugin has no way to be cancelled. */
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('timeout'));
      }, ms);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
}

/** Android reads handwriting on the device; the first use downloads a model of about 20 MB. */
export const androidHandwriting: HandwritingApi = {
  prepare: async (language) => {
    await within(180_000, invoke('plugin:azu-native|prepare_handwriting', { language }));
  },
  read: async (lines, language) =>
    (
      await within(
        20_000,
        invoke<{ lines: string[] }>('plugin:azu-native|read_handwriting', { lines, language }),
      )
    ).lines,
};

const PLAY_MS = 20_000;

async function fromPlay<T>(call: Promise<T>): Promise<ValueResult<T>> {
  try {
    return { ok: true, value: await call };
  } catch (e) {
    const x = e as { code?: unknown; message?: unknown } | null;
    const code = x?.message === 'timeout' ? 'offline' : typeof x?.code === 'string' ? x.code : '';
    const message =
      code === 'offline'
        ? 'Google Play could not be reached. Check your connection and try again.'
        : code === 'unavailable'
          ? 'Google Play cannot take payments on this device. Check that you are signed in to the Play Store.'
          : 'Google Play could not do that. Try again in a moment.';
    return { ok: false, code, message };
  }
}

/** Tips through Google Play. `give` waits for a person, so it has no time limit. */
export const playTips: TipWay = {
  kind: 'store',
  list: () =>
    fromPlay(
      within(PLAY_MS, invoke<{ tips: Tip[] }>('plugin:azu-native|tip_list')).then((r) => r.tips),
    ),
  give: (id) =>
    fromPlay(
      invoke<{ outcome: 'given' | 'pending' | 'cancelled' }>('plugin:azu-native|tip_give', {
        id,
      }).then((r) => r.outcome),
    ),
};

/** Google's Block Store on the device, which can outlive the app. */
export const playFirstUse: FirstUseKeeper = {
  recall: async () =>
    (
      await within(
        PLAY_MS,
        // An empty answer has no `time` at all: Android's JSON drops nulls.
        invoke<{ time?: number }>('plugin:azu-native|recall_first_use'),
      )
    ).time ?? null,
  keep: async (time) => {
    await within(PLAY_MS, invoke('plugin:azu-native|keep_first_use', { time }));
  },
};

/** Links open in the system browser; Rust reads a stored file itself and shows the picker. */
export const nativeOutside: OutsidePort = {
  openLink: async (url) => {
    await invoke('open_link', { url });
  },
  saveFile: ({ id }) => invoke<boolean>('save_attachment', { id }),
};
