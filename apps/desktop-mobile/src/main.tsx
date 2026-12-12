import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ensureDeviceState } from '@azu/storage-sqlite';
import { AzuApp } from '@azu/ui';
import '@azu/ui/azu.css';
import {
  createAzuApi,
  cryptoIds,
  defaultDayStartsAt,
  localeDateOrder,
  systemClock,
  type PrefsPort,
} from '@azu/app-shell';
import { tauriExecutor } from './adapters/tauri-executor.js';
import { androidDevice, androidNotifications, native } from './adapters/native.js';
import { createWindowsReminderPlugin, windowsNotifications } from './adapters/windows-reminders.js';
import { autoBackupIfDue, tauriBackups } from './adapters/backups.js';
import { createReminderSync } from './app/reminder-sync.js';

/** A UI flag only (first-run done); user data and secrets never go in localStorage. */
const webviewPrefs: PrefsPort = {
  get: (k) => localStorage.getItem(k),
  set: (k, v) => {
    localStorage.setItem(k, v);
  },
};

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('missing #root');
const root = createRoot(rootEl);

async function start(): Promise<void> {
  // The M0 test screen ships only in builds made with VITE_AZU_SPIKE=1.
  if (import.meta.env.VITE_AZU_SPIKE === '1') {
    const { SpikeScreen } = await import('./spike/SpikeScreen.js');
    root.render(
      <StrictMode>
        <SpikeScreen />
      </StrictMode>,
    );
    return;
  }
  const db = tauriExecutor();
  await ensureDeviceState(db, cryptoIds, systemClock);
  const android = /Android/i.test(navigator.userAgent);
  const plugin = android ? native : createWindowsReminderPlugin(() => systemClock.nowUtcMs());
  const reminders = createReminderSync({
    db,
    clock: systemClock,
    plugin,
    onError: (e) => {
      console.error('reminder window rebuild failed', e);
    },
  });
  const sync = () => {
    void reminders.request();
  };
  const api = createAzuApi({
    db,
    clock: systemClock,
    ids: cryptoIds,
    dateOrder: localeDateOrder(),
    dayStartsAt: defaultDayStartsAt,
    onRemindersMayChange: sync,
    prefs: webviewPrefs,
    backups: tauriBackups,
    notifications: android ? androidNotifications : windowsNotifications,
    ...(android ? { device: androidDevice } : {}),
  });
  autoBackupIfDue(Date.now()).catch((e: unknown) => {
    // A revoked folder permission lands here; Settings shows "last backup" going stale.
    console.error('automatic backup failed', e);
  });
  // Every start rebuilds the window (heals any missed re-arm), as does every return to the
  // app (applies snoozes made from the notification) and an hourly tick (rolls the 7 days).
  sync();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync();
  });
  setInterval(sync, 60 * 60 * 1000);
  root.render(
    <StrictMode>
      <AzuApp api={api} appVersion={__APP_VERSION__} />
    </StrictMode>,
  );
}

start().catch((e: unknown) => {
  // The database refused to open (read-only after a failed migration, §5): say so plainly.
  root.render(
    <main className="azu-content" role="alert">
      <h1>Azu could not open your data</h1>
      <p>{e instanceof Error ? e.message : String(e)}</p>
      <p>Your data has not been changed. Please update the app or contact support.</p>
    </main>,
  );
});
