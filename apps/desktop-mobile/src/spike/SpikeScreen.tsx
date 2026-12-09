import { useEffect, useState } from 'react';
import './spike.css';
import { invoke } from '@tauri-apps/api/core';
import {
  effectiveToday,
  parseWallTime,
  TaskService,
  type ClockPort,
  type IanaTimezone,
  type IdPort,
  type WallTime,
} from '@azu/core';
import { ensureDeviceState, loadToday, SqliteStore } from '@azu/storage-sqlite';
import { tauriExecutor } from '../adapters/tauri-executor.js';
import { native } from '../adapters/native.js';
import { uuidV7 } from '@azu/core';

// Platform adapters for the ports. Randomness and "now" are the app's, never core's.
const clock: ClockPort = {
  nowUtcMs: () => Date.now(),
  currentTimezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone as IanaTimezone,
};
const ids: IdPort = {
  newId: () => uuidV7(Date.now(), crypto.getRandomValues(new Uint8Array(10))),
  newDeviceId: () =>
    Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join(''),
};
const midnight = parseWallTime('00:00');
const dayStartsAt = (): WallTime => (midnight.ok ? midnight.value : ('00:00' as WallTime));

const firstPaintMs = Math.round(performance.now());

function useLog(): [string[], (line: string) => void] {
  const [lines, setLines] = useState<string[]>([]);
  return [
    lines,
    (line) => {
      setLines((l) => [`${new Date().toLocaleTimeString()} ${line}`, ...l].slice(0, 40));
    },
  ];
}

const show = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));

/**
 * M0 go/no-go spike (docs/PHASE1_PLAN.md): one button per item, each logging its result.
 * Throwaway UI; the real screens arrive in M4.
 */
export function SpikeScreen() {
  const [log, add] = useLog();
  const [text, setText] = useState('');
  const run = (label: string, f: () => Promise<unknown>) => () => {
    f().then(
      (r) => {
        add(`${label}: ok ${show(r ?? '')}`);
      },
      (e: unknown) => {
        add(`${label}: FAILED ${show(e)}`);
      },
    );
  };

  useEffect(() => {
    add(`first paint at ${firstPaintMs} ms after navigation start`);
    invoke('db_status').then(
      (s) => {
        add(`db status ${show(s)}`);
      },
      (e: unknown) => {
        add(`db status FAILED ${show(e)}`);
      },
    );
  }, []);

  const db = tauriExecutor();
  const store = new SqliteStore(db, clock);
  const tasks = new TaskService({ storage: store, clock, ids, dayStartsAt });

  const dbTransaction = async () => {
    await ensureDeviceState(db, ids, clock);
    // Two statements in one Rust-owned transaction across two IPC calls (§10.2).
    const count = await db.transaction(async (tx) => {
      await tx.exec('UPDATE user_stats SET updated_at_utc = ? WHERE id = 1', [Date.now()]);
      const rows = await tx.query('SELECT COUNT(*) AS n FROM tasks');
      return rows[0]?.['n'];
    });
    const created = await tasks.createTask({
      title: `Spike task ${String(count)}`,
      schedule: { kind: 'once', horizon: 'unscheduled' },
    });
    const today = effectiveToday(clock.nowUtcMs(), clock.currentTimezone(), dayStartsAt());
    const view = await loadToday(db, today);
    return { tasksBefore: count, created: created.ok, todayOverdue: view.overdue.length };
  };

  const scheduleIn = (minutes: number, delivery: 'alarm' | 'notification') => ({
    firingKey: `spike-${delivery}|${String(Date.now())}`,
    fireAtUtc: Date.now() + minutes * 60_000,
    title: `Spike ${delivery} (+${String(minutes)} min)`,
    delivery,
    snoozeMinutes: 1,
    taskId: 'spike',
  });

  return (
    <main>
      <h1>Azu M0 spike</h1>
      <section>
        <h2>1–2, 8. SQLite through Rust</h2>
        <button onClick={run('transaction', dbTransaction)}>Run two-statement transaction</button>
        <button onClick={run('denied ATTACH', () => db.exec("ATTACH DATABASE 'x.db' AS x"))}>
          Try ATTACH (must fail)
        </button>
      </section>
      <section>
        <h2>3–5. Reminders and alarms</h2>
        <button onClick={run('notification permission', native.requestNotificationPermission)}>
          Ask notification permission
        </button>
        <button onClick={run('alarms settings', native.openExactAlarmSettings)}>
          Open Alarms &amp; reminders
        </button>
        <button onClick={run('full-screen settings', native.openFullScreenSettings)}>
          Full-screen alarms setting
        </button>
        <button onClick={run('status', native.status)}>Status</button>
        <button
          onClick={run('window', () =>
            native.setWindow([scheduleIn(1, 'alarm'), scheduleIn(2, 'notification')]),
          )}
        >
          Alarm in 1 min + reminder in 2 min
        </button>
        <button
          onClick={run('new window keeps snooze', () =>
            native.setWindow([scheduleIn(5, 'notification')]),
          )}
        >
          Send a new window (snoozed alarm must still ring)
        </button>
        <button onClick={run('pending events', native.takePendingEvents)}>
          Read pending events
        </button>
      </section>
      <section>
        <h2>6. Edge-to-edge and keyboard</h2>
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
          placeholder="Focus me: the field must stay above the keyboard"
        />
      </section>
      <section>
        <h2>7. Files through the Kotlin plugin</h2>
        <button
          onClick={run('save document', () =>
            invoke('spike_save_document', { content: `Azu spike ${new Date().toISOString()}` }),
          )}
        >
          Save a document
        </button>
        <button onClick={run('open document', () => invoke('spike_open_document'))}>
          Open a document
        </button>
        <button onClick={run('pick folder', () => invoke('spike_pick_folder'))}>
          Pick backup folder
        </button>
        <button
          onClick={run('write to folder', () =>
            invoke('spike_write_to_folder', { content: `Azu folder ${new Date().toISOString()}` }),
          )}
        >
          Write into folder
        </button>
      </section>
      <section>
        <h2>Log</h2>
        <pre>{log.join('\n')}</pre>
      </section>
      <div className="inset-probe" aria-hidden="true" />
    </main>
  );
}
