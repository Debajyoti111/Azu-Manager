import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ensureDeviceState, normalizeSql } from '@azu/storage-sqlite';
import {
  AccountGate,
  AzuApp,
  applyTheme,
  dropOldSteps,
  parseAvatar,
  type AvatarPref,
} from '@azu/ui';
import '@azu/ui/ui.css';
import {
  browserAccounts,
  createAzuApi,
  createReminderSync,
  cryptoIds,
  defaultDayStartsAt,
  localeDateOrder,
  savedTheme,
  systemClock,
  type PrefsPort,
} from '@azu/app-shell';
import { workerExecutor, workerSend } from './db/executor.js';
import type { MigrationFile } from './db/protocol.js';
import { webBackups } from './backups.js';
import { webOutside } from './outside.js';
import { createWebReminderPlugin, webNotifications } from './reminders.js';

// The schema's single source (DESIGN.md §5), bundled as text.
const MIGRATION_SQL = import.meta.glob<string>(
  '../../../packages/storage-sqlite/src/migrations/*.sql',
  { query: '?raw', import: 'default', eager: true },
);

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function migrationFiles(): Promise<MigrationFile[]> {
  return Promise.all(
    Object.entries(MIGRATION_SQL).map(async ([path, raw]) => {
      const sql = normalizeSql(raw);
      return { file: path.slice(path.lastIndexOf('/') + 1), sql, sha256: await sha256Hex(sql) };
    }),
  );
}

/** UI preferences and the account list (names, pictures); tasks and secrets never go here. */
const prefs: PrefsPort = {
  get: (k) => localStorage.getItem(k),
  set: (k, v) => {
    localStorage.setItem(k, v);
  },
};

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('missing #root');
const root = createRoot(rootEl);

function message(title: string, body: string): void {
  root.render(
    <main className="azu-app">
      <div className="azu-content">
        <h1>{title}</h1>
        <p>{body}</p>
      </div>
    </main>,
  );
}

const PICK_FLAG = 'azu.pick-account';

const accounts = browserAccounts(prefs, {
  // Before accounts, a finished first run means the one database file already has data.
  hasEarlierData: prefs.get('azu.onboarded') === '1',
  restart: (id) => {
    sessionStorage.setItem(PICK_FLAG, id ?? '1');
    window.location.reload();
  },
});

function earlierAvatar(): AvatarPref {
  try {
    return parseAvatar(JSON.parse(prefs.get('azu.avatar') ?? 'null'));
  } catch {
    return { kind: 'none' };
  }
}

async function start(): Promise<void> {
  applyTheme(savedTheme(prefs));
  await dropOldSteps();
  const state = await accounts.state();
  // A switch restarts here with the flag set: the list ("1") or the chosen account's id.
  const flag = sessionStorage.getItem(PICK_FLAG);
  sessionStorage.removeItem(PICK_FLAG);
  const target = state.accounts.find((a) => a.id === (flag ?? state.lastUsed));
  if (target && (await accounts.open(target.id, null)).ok) {
    await boot();
    return;
  }
  root.render(
    <StrictMode>
      <AccountGate
        accounts={accounts}
        initialAvatar={earlierAvatar()}
        onOpen={() => {
          boot().catch((e: unknown) => {
            message('Questline could not start', e instanceof Error ? e.message : String(e));
          });
        }}
      />
    </StrictMode>,
  );
}

/** Opens the chosen account's database in a worker and shows the app. */
async function boot(): Promise<void> {
  const account = accounts.current();
  if (!account) throw new Error('No account is open.');
  const worker = new Worker(new URL('./db/worker.ts', import.meta.url), { type: 'module' });
  const send = workerSend(worker);
  const drop = accounts.pendingDrops();
  const opened = await send({
    id: 0,
    kind: 'open',
    file: account.file,
    migrations: await migrationFiles(),
    nowUtc: Date.now(),
    drop,
  });
  if (!opened.ok) throw new Error(opened.message);
  accounts.dropsDone(drop);
  const db = workerExecutor(send);
  await ensureDeviceState(db, cryptoIds, systemClock);
  const reminders = createReminderSync({
    db,
    clock: systemClock,
    plugin: createWebReminderPlugin(() => systemClock.nowUtcMs()),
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
    prefs,
    outside: webOutside,
    account: { profile: account.profile, accounts },
    backups: webBackups(db, prefs, __APP_VERSION__),
    notifications: webNotifications,
    tips: { kind: 'page' },
    onRemindersMayChange: sync,
  });
  // Timers cover 24 hours; a rebuild at start, on return and hourly keeps an open tab armed.
  sync();
  setInterval(sync, 60 * 60 * 1000);
  root.render(
    <StrictMode>
      <AzuApp api={api} appVersion={__APP_VERSION__} />
    </StrictMode>,
  );
}

/**
 * The database file can have only one owner, so a second tab waits for the first to close.
 * The lock is held for the life of the tab (the callback's promise never settles).
 */
function run(): void {
  if (!('locks' in navigator)) {
    message('Browser not supported', 'Questline needs a current Chrome, Edge, Firefox or Safari.');
    return;
  }
  void navigator.locks.request('azu-db', { ifAvailable: true }, (lock) => {
    if (!lock) {
      message('Questline is open in another tab', 'Close the other tab, then reload this one.');
      return undefined;
    }
    start().catch((e: unknown) => {
      message('Questline could not start', e instanceof Error ? e.message : String(e));
    });
    return new Promise<never>(() => undefined);
  });
}

run();

// Installable and usable offline in production builds only; dev keeps Vite's live reload.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((e: unknown) => {
    console.error('service worker registration failed', e);
  });
}
