import { firingKey, type ClockPort, type PlannedFiring } from '@azu/core';
import {
  applyFiringEvents,
  buildReminderWindow,
  type FiringEvent,
  type SqliteExecutor,
} from '@azu/storage-sqlite';

/** One reminder as a platform plugin takes it (Kotlin mirror, Windows toast, web timer, §8.1). */
export interface MirrorEntry {
  readonly firingKey: string;
  readonly fireAtUtc: number;
  readonly title: string;
  readonly delivery: 'notification' | 'alarm';
  readonly snoozeMinutes: number;
  readonly taskId: string;
}

export const toMirrorEntry = (f: PlannedFiring): MirrorEntry => ({
  firingKey: firingKey(f.reminderId, f.occurrenceKey),
  fireAtUtc: f.fireAtUtc,
  title: f.title,
  delivery: f.delivery,
  snoozeMinutes: f.snoozeMinutes,
  taskId: f.taskId,
});

/** The two plugin commands the sync needs; injected so tests run without a device. */
export interface ReminderPlugin {
  setWindow(entries: readonly MirrorEntry[]): Promise<unknown>;
  takePendingEvents(): Promise<{ events: FiringEvent[] }>;
}

export interface ReminderSyncDeps {
  readonly db: SqliteExecutor;
  readonly clock: ClockPort;
  readonly plugin: ReminderPlugin;
  readonly hideContent?: () => boolean;
  readonly onError?: (e: unknown) => void;
}

const IPC_TIMEOUT_MS = 10_000;

function withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${what} timed out`));
    }, IPC_TIMEOUT_MS);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/**
 * Keeps the plugin's alarm window true (§8.1.1, "one writer for the mirror"): apply the
 * plugin's pending events first, so snoozes and deliveries are known, then rebuild the
 * window and hand it over. Requests made while a rebuild runs coalesce into one more run,
 * so a burst of writes costs at most two rebuilds and the last one always sees every write.
 */
export function createReminderSync(deps: ReminderSyncDeps): { request: () => Promise<void> } {
  let running: Promise<void> | null = null;
  let again = false;
  // A call, so the loop re-reads the flag request() sets while a rebuild awaits.
  const runAgain = (): boolean => again;

  const once = async (): Promise<void> => {
    const { events } = await withTimeout(deps.plugin.takePendingEvents(), 'takePendingEvents');
    const now = deps.clock.nowUtcMs();
    if (events.length > 0) await applyFiringEvents(deps.db, events, now);
    const window = await buildReminderWindow(deps.db, {
      nowUtc: now,
      zone: deps.clock.currentTimezone(),
      hideContent: deps.hideContent?.() ?? false,
    });
    await withTimeout(deps.plugin.setWindow(window.map(toMirrorEntry)), 'setWindow');
  };

  const loop = async (): Promise<void> => {
    do {
      again = false;
      try {
        await once();
      } catch (e) {
        // The next write, resume or hourly tick retries; the plugin keeps the last window.
        deps.onError?.(e);
      }
    } while (runAgain());
    running = null;
  };

  return {
    request() {
      if (running) {
        again = true;
        return running;
      }
      running = loop();
      return running;
    },
  };
}
