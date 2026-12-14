import {
  addDays,
  expandReminderWindow,
  firingKey,
  parseFiringKey,
  utcToLocal,
  type EntityId,
  type IanaTimezone,
  type PlannedFiring,
  type Task,
} from '@azu/core';
import type { SqliteExecutor, SqlRunner } from '../driver.js';
import { rowToReminder, rowToTask } from './rows.js';

/** What the Kotlin plugin reports back through its pending-events file (§8.1.1). */
export interface FiringEvent {
  readonly type: 'delivered' | 'snoozed' | 'dismissed' | 'missed';
  readonly firingKey: string;
  readonly atUtc: number;
  readonly untilUtc?: number;
}

const STATE_FOR = {
  delivered: 'fired',
  snoozed: 'snoozed',
  dismissed: 'dismissed',
  missed: 'missed',
} as const;

/**
 * Applies the plugin's events to reminder_firings, in order, in one transaction. Events are
 * idempotent: replaying a file that was read but not cleared changes nothing further.
 * Malformed events are dropped (the file is written by our own plugin, but a torn write or a
 * downgrade must not block reminders).
 */
export async function applyFiringEvents(
  db: SqliteExecutor,
  events: readonly FiringEvent[],
  nowUtc: number,
): Promise<number> {
  let applied = 0;
  await db.transaction(async (tx) => {
    for (const e of events) {
      const key = parseFiringKey(e.firingKey);
      if (!key || !(e.type in STATE_FOR) || !Number.isFinite(e.atUtc)) continue;
      const state = STATE_FOR[e.type];
      const fireAt =
        e.type === 'snoozed' && Number.isFinite(e.untilUtc) ? Number(e.untilUtc) : e.atUtc;
      await tx.exec(
        `INSERT INTO reminder_firings
           (reminder_id, occurrence_key, state, fire_at_utc, delivered_at_utc, updated_at_utc)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (reminder_id, occurrence_key) DO UPDATE SET
           state = excluded.state,
           fire_at_utc = CASE WHEN excluded.state = 'snoozed' THEN excluded.fire_at_utc ELSE fire_at_utc END,
           delivered_at_utc = coalesce(excluded.delivered_at_utc, delivered_at_utc),
           updated_at_utc = excluded.updated_at_utc`,
        [
          key.reminderId,
          key.occurrenceKey,
          state,
          fireAt,
          e.type === 'delivered' ? e.atUtc : null,
          nowUtc,
        ],
      );
      applied++;
    }
  });
  return applied;
}

export interface WindowOptions {
  readonly nowUtc: number;
  readonly zone: IanaTimezone;
  readonly hideContent?: boolean;
  readonly days?: number;
  readonly maxEntries?: number;
}

async function liveReminderTargets(db: SqlRunner) {
  const reminders = (
    await db.query(
      `SELECT * FROM reminders WHERE target_type = 'task' AND enabled = 1 AND deleted_at_utc IS NULL`,
    )
  ).map(rowToReminder);
  const tasks = new Map<EntityId, Task>(
    (
      await db.query(
        `SELECT * FROM tasks WHERE deleted_at_utc IS NULL AND id IN (
           SELECT target_id FROM reminders
           WHERE target_type = 'task' AND enabled = 1 AND deleted_at_utc IS NULL)`,
      )
    ).map((r) => {
      const t = rowToTask(r);
      return [t.id, t];
    }),
  );
  return { reminders, tasks };
}

const isOpen = (t: Task): boolean =>
  t.schedule.kind === 'recurring'
    ? t.status === 'active'
    : t.status === 'pending' || t.status === 'in_progress';

/**
 * The rolling window the plugin should hold (§8.1): planned firings that have not fired,
 * plus snoozed ones still ahead, with reminder_firings brought in step. Done, skipped,
 * deleted and completed targets drop out here, which is how "done things never ring".
 */
export async function buildReminderWindow(
  db: SqliteExecutor,
  opts: WindowOptions,
): Promise<PlannedFiring[]> {
  const { reminders, tasks } = await liveReminderTargets(db);
  const localToday = utcToLocal(opts.nowUtc, opts.zone).date;
  const days = opts.days ?? 7;
  const occ = await db.query(
    `SELECT task_id, occurrence_date FROM task_occurrences
     WHERE deleted_at_utc IS NULL AND occurrence_date BETWEEN ? AND ?`,
    [addDays(localToday, -1), addDays(localToday, days + 2)],
  );
  const closed = new Set(occ.map((r) => `${String(r['task_id'])}:${String(r['occurrence_date'])}`));
  const firings = await db.query(
    `SELECT reminder_id, occurrence_key, state, fire_at_utc FROM reminder_firings
     WHERE state <> 'scheduled'`,
  );
  const excluded = new Set(
    firings.map((f) => firingKey(f['reminder_id'] as EntityId, String(f['occurrence_key']))),
  );

  const planned = expandReminderWindow({
    reminders,
    tasks,
    closedOccurrences: closed,
    excludedFirings: excluded,
    fromUtcMs: opts.nowUtc,
    zone: opts.zone,
    days,
    maxEntries: opts.maxEntries ?? 100,
    hideContent: opts.hideContent ?? false,
  });

  const byId = new Map(reminders.map((r) => [r.id, r]));
  const snoozed: PlannedFiring[] = [];
  for (const f of firings) {
    if (f['state'] !== 'snoozed' || Number(f['fire_at_utc']) <= opts.nowUtc) continue;
    const reminder = byId.get(f['reminder_id'] as EntityId);
    const task = reminder ? tasks.get(reminder.targetId) : undefined;
    if (!reminder || !task || !isOpen(task)) continue;
    const occKey = String(f['occurrence_key']);
    // A habit day checked off after the snooze must not ring either.
    const date = occKey.split(':')[1];
    if (task.schedule.kind === 'recurring' && closed.has(`${task.id}:${date ?? ''}`)) continue;
    snoozed.push({
      reminderId: reminder.id,
      occurrenceKey: occKey,
      fireAtUtc: Number(f['fire_at_utc']),
      taskId: task.id,
      title: opts.hideContent ? 'Reminder' : task.title,
      delivery: reminder.delivery,
      snoozeMinutes: reminder.snoozeMinutes,
    });
  }
  const window = [...planned, ...snoozed]
    .sort((a, b) => a.fireAtUtc - b.fireAtUtc || a.reminderId.localeCompare(b.reminderId))
    .slice(0, opts.maxEntries ?? 100);

  await db.transaction(async (tx) => {
    // Scheduled rows are a cache of the last window; replace them wholesale.
    await tx.exec(`DELETE FROM reminder_firings WHERE state = 'scheduled'`);
    for (const p of window) {
      if (excluded.has(firingKey(p.reminderId, p.occurrenceKey))) continue;
      await tx.exec(
        `INSERT INTO reminder_firings (reminder_id, occurrence_key, state, fire_at_utc, updated_at_utc)
         VALUES (?, ?, 'scheduled', ?, ?)`,
        [p.reminderId, p.occurrenceKey, p.fireAtUtc, opts.nowUtc],
      );
    }
  });
  return window;
}
