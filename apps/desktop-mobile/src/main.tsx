import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ensureDeviceState } from '@azu/storage-sqlite';
import { AccountGate, AzuApp, applyTheme, parseAvatar, type AvatarPref } from '@azu/ui';
import '@azu/ui/azu.css';
import './opening.css';
import {
  createAzuApi,
  createPlus,
  createPlusFromPhone,
  createReminderSync,
  cryptoIds,
  defaultDayStartsAt,
  limitProfiles,
  localeDateOrder,
  savedTheme,
  systemClock,
  type Plus,
  type PrefsPort,
} from '@azu/app-shell';
import { tauriExecutor } from './adapters/tauri-executor.js';
import {
  androidDevice,
  androidHandwriting,
  androidNotifications,
  native,
  nativeOutside,
  playStore,
} from './adapters/native.js';
import { createWindowsReminderPlugin, windowsNotifications } from './adapters/windows-reminders.js';
import { autoBackupIfDue, tauriBackups } from './adapters/backups.js';
import { invoke } from '@tauri-apps/api/core';
import { PICK_FLAG, tauriAccounts } from './adapters/accounts.js';
import { tauriCloud } from './adapters/cloud.js';
import { tauriPlusAccount } from './adapters/plus-account.js';
import { tauriLanSync } from './adapters/lan-sync.js';
import { tauriAgents } from './adapters/agents.js';

/** UI preferences only (first run, theme, picture); tasks and secrets never go in localStorage. */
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
  applyTheme(savedTheme(webviewPrefs));
  const state = await tauriAccounts.state();
  // A switch restarts here with the flag set: the list ("1") or the chosen account's id.
  const flag = sessionStorage.getItem(PICK_FLAG);
  sessionStorage.removeItem(PICK_FLAG);
  const pick = flag !== null;
  // A fresh start always asks which profile to open; set-up runs only when there is none.
  if (!pick && state.current !== null) await invoke('account_close');
  if (!pick || state.current === null) {
    const target = pick ? state.accounts.find((a) => a.id === flag) : undefined;
    const reopened =
      target && !target.hasPassword && (await tauriAccounts.open(target.id, null)).ok;
    if (!reopened) {
      root.render(
        <StrictMode>
          <AccountGate
            accounts={accounts}
            initialAvatar={earlierAvatar()}
            {...(target ? { startWith: target.id } : {})}
            intro={!pick}
            allStyles={plus?.view().limits.allStyles ?? true}
            allLooks={plus?.view().limits.allLooks ?? true}
            onOpen={() => {
              boot(false).catch(failed);
            }}
          />
        </StrictMode>,
      );
      return;
    }
  }
  await boot(!pick);
}

const android = /Android/i.test(navigator.userAgent);
/**
 * One for the whole app: Plus belongs to the person's Google account, not to a profile. It is
 * bought on the phone; Windows finds it in the Google account the person signs in with. The
 * downloads from the website have no Plus at all: everything is open there.
 */
const plus: Plus | undefined = !(__PLAY_LICENSE_KEY__ || __EXPERIMENTAL__)
  ? undefined
  : android
    ? createPlus({
        store: playStore,
        selling: __PLAY_LICENSE_KEY__ !== '',
        account: tauriPlusAccount,
        prefs: webviewPrefs,
        nowUtc: () => systemClock.nowUtcMs(),
      })
    : createPlusFromPhone({
        account: tauriPlusAccount,
        licenseKey: __PLAY_LICENSE_KEY__,
        prefs: webviewPrefs,
        nowUtc: () => systemClock.nowUtcMs(),
      });

const accounts = plus ? limitProfiles(tauriAccounts, plus) : tauriAccounts;

/** The picture from before accounts existed (kept in local storage then). */
function earlierAvatar(): AvatarPref {
  try {
    return parseAvatar(JSON.parse(webviewPrefs.get('azu.avatar') ?? 'null'));
  } catch {
    return { kind: 'none' };
  }
}

/** Loads the open account's data and shows the app. */
async function boot(intro: boolean): Promise<void> {
  const state = await tauriAccounts.state();
  const profile = state.accounts.find((a) => a.id === state.current);
  if (!profile) throw new Error('No account is open.');
  const db = tauriExecutor();
  await ensureDeviceState(db, cryptoIds, systemClock);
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
  if (plus) void plus.refresh();
  // Betas 17 and older could sign in to try Plus out. Nothing here could sign out again.
  else void tauriPlusAccount.forget().catch(() => undefined);
  const api = createAzuApi({
    db,
    clock: systemClock,
    ids: cryptoIds,
    dateOrder: localeDateOrder(),
    dayStartsAt: defaultDayStartsAt,
    onRemindersMayChange: sync,
    prefs: webviewPrefs,
    outside: nativeOutside,
    account: { profile, accounts },
    backups: tauriBackups,
    lanSync: tauriLanSync(android),
    cloud: tauriCloud,
    notifications: android ? androidNotifications : windowsNotifications,
    ...(android ? { device: androidDevice, handwriting: androidHandwriting } : {}),
    ...(plus ? { plus } : {}),
    ...(/Windows/.test(navigator.userAgent) ? { agents: tauriAgents } : {}),
  });
  autoBackupIfDue(Date.now()).catch((e: unknown) => {
    // A revoked folder permission lands here; Settings shows "last backup" going stale.
    console.error('automatic backup failed', e);
  });
  // Every start rebuilds the window (heals any missed re-arm), as does every return to the
  // app (applies snoozes made from the notification) and an hourly tick (rolls the 7 days).
  sync();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    sync();
    // A gift code or a cancelled plan is dealt with in Google Play, outside the app.
    void plus?.refresh();
    // Coming back to the app counts as opening it: look for other devices' changes.
    void api.cloud?.check();
  });
  setInterval(sync, 60 * 60 * 1000);
  root.render(
    <StrictMode>
      <AzuApp
        api={api}
        appVersion={__EXPERIMENTAL__ ? `${__APP_VERSION__} (Experimental build)` : __APP_VERSION__}
        intro={intro}
      />
    </StrictMode>,
  );
}

function failed(e: unknown): void {
  // The database refused to open (read-only after a failed migration, §5): say so plainly.
  root.render(
    <main className="azu-content" role="alert">
      <h1>Questline could not open your data</h1>
      <p>{e instanceof Error ? e.message : String(e)}</p>
      <p>Your data has not been changed. Please update the app or report it as a GitHub issue.</p>
    </main>,
  );
}

start().catch(failed);
