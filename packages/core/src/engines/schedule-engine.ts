import { addDays, diffDays, weekdayOf, type CivilDate } from '../value-objects/civil-date.js';
import { rangeContainsDate } from '../value-objects/date-range.js';
import type { EntityId } from '../value-objects/entity-id.js';
import { localToUtc, utcToLocal, type IanaTimezone } from '../value-objects/timezone.js';
import { wallTimeMinutes, type WallTime } from '../value-objects/wall-time.js';
import { maskIncludes } from '../value-objects/weekday-mask.js';
import type { TaskOccurrence } from '../entities/occurrence.js';
import type { Reminder, ReminderDelivery } from '../entities/reminder.js';
import { recurringActiveOn, type Task } from '../entities/task.js';

const MINUTE = 60_000;
const DAY = 86_400_000;

/**
 * The civil date the user is living in (§6.2): before `dayStartsAt` it is still "yesterday",
 * so a habit finished at 01:00 counts for the day it belongs to. Stored dates never change.
 */
export function effectiveToday(
  nowUtcMs: number,
  zone: IanaTimezone,
  dayStartsAt: WallTime,
): CivilDate {
  const local = utcToLocal(nowUtcMs, zone);
  return local.minutes < wallTimeMinutes(dayStartsAt) ? addDays(local.date, -1) : local.date;
}

const isLive = (t: { deletedAtUtc: number | null }): boolean => t.deletedAtUtc === null;

/** Whether a habit is due on a date: active, on one of its weekdays, inside its active range. */
export function isRecurringDueOn(task: Task, date: CivilDate): boolean {
  const s = task.schedule;
  if (s.kind !== 'recurring' || task.status !== 'active' || !isLive(task)) return false;
  return maskIncludes(s.weekdays, weekdayOf(date)) && recurringActiveOn(s, date);
}

/** The last date a one-off task can be done on time; null for the inbox. */
export function onceDueDate(task: Task): CivilDate | null {
  switch (task.schedule.horizon) {
    case 'dated':
      return task.schedule.date;
    case 'long_term':
      return task.schedule.dateRange.end;
    default:
      return null;
  }
}

/** Overdue: a one-off task past its last day and still open. Completed or cancelled never is. */
export function isOverdue(task: Task, today: CivilDate): boolean {
  if (!isLive(task) || (task.status !== 'pending' && task.status !== 'in_progress')) return false;
  const due = onceDueDate(task);
  return due !== null && due < today;
}

export interface TodayItem {
  readonly task: Task;
  /** Habit state for today, or undefined if not yet checked. */
  readonly occurrence: TaskOccurrence | undefined;
  readonly startTime: WallTime | null;
}

export interface TodayView {
  readonly date: CivilDate;
  readonly overdue: readonly Task[];
  /** Timed items in time order. */
  readonly timed: readonly TodayItem[];
  readonly anytime: readonly TodayItem[];
  readonly done: readonly TodayItem[];
}

/**
 * Pure classification of Today (§7.1). Storage runs one indexed query for candidates;
 * this function decides the groups so the rule lives in one place.
 */
export function buildToday(
  tasks: readonly Task[],
  occurrencesToday: ReadonlyMap<EntityId, TaskOccurrence>,
  today: CivilDate,
): TodayView {
  const overdue: Task[] = [];
  const timed: TodayItem[] = [];
  const anytime: TodayItem[] = [];
  const done: TodayItem[] = [];

  for (const task of tasks) {
    if (!isLive(task)) continue;
    const s = task.schedule;
    if (s.kind === 'recurring') {
      if (!isRecurringDueOn(task, today)) continue;
      const occ = occurrencesToday.get(task.id);
      const live = occ && isLive(occ) ? occ : undefined;
      const item: TodayItem = {
        task,
        occurrence: live,
        startTime: s.horizon === 'intraday' ? s.startTime : null,
      };
      if (live) done.push(item);
      else if (item.startTime) timed.push(item);
      else anytime.push(item);
      continue;
    }
    if (task.status === 'cancelled') continue;
    if (isOverdue(task, today)) {
      overdue.push(task);
      continue;
    }
    let onToday = false;
    let startTime: WallTime | null = null;
    if (s.horizon === 'dated' && s.date === today) {
      onToday = true;
      startTime = s.startTime;
    } else if (s.horizon === 'long_term' && rangeContainsDate(s.dateRange, today)) {
      onToday = true;
      startTime =
        s.dateRange.start === today ? s.startTime : s.dateRange.end === today ? s.dueTime : null;
    }
    if (!onToday) continue;
    const item: TodayItem = { task, occurrence: undefined, startTime };
    if (task.status === 'completed') done.push(item);
    else if (startTime) timed.push(item);
    else anytime.push(item);
  }

  const byTime = (a: TodayItem, b: TodayItem): number =>
    (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
    a.task.title.localeCompare(b.task.title);
  timed.sort(byTime);
  anytime.sort(
    (a, b) =>
      a.task.sortKey.localeCompare(b.task.sortKey) || a.task.title.localeCompare(b.task.title),
  );
  overdue.sort((a, b) => (onceDueDate(a) ?? '').localeCompare(onceDueDate(b) ?? ''));
  return { date: today, overdue, timed, anytime, done };
}

// ---------------------------------------------------------------------------------------------
// Reminder window (§8.1): expand reminders into concrete firings for the next N days.

export interface PlannedFiring {
  readonly reminderId: EntityId;
  /** Civil, so a time-zone change re-resolves fireAtUtc but never creates a second firing. */
  readonly occurrenceKey: string;
  readonly fireAtUtc: number;
  readonly taskId: EntityId;
  readonly title: string;
  readonly delivery: ReminderDelivery;
  readonly snoozeMinutes: number;
}

export interface WindowInput {
  readonly reminders: readonly Reminder[];
  readonly tasks: ReadonlyMap<EntityId, Task>;
  /** Keys `${taskId}:${date}` of habit days already done or skipped: those never ring (§8.1.1). */
  readonly closedOccurrences: ReadonlySet<string>;
  /** `${reminderId}|${occurrenceKey}` already fired, dismissed or snoozed (owned by the mirror). */
  readonly excludedFirings?: ReadonlySet<string>;
  readonly fromUtcMs: number;
  readonly zone: IanaTimezone;
  readonly days?: number;
  readonly maxEntries?: number;
  /** Lock-screen privacy (§10.5): show "Reminder" instead of the task title. */
  readonly hideContent?: boolean;
}

export const occurrenceKey = (taskId: EntityId, date: CivilDate, time: WallTime): string =>
  `${taskId}:${date}:${time}`;

/** One firing's id across the app, the JSON mirror and reminder_firings (§8.1.1). */
export const firingKey = (reminderId: EntityId, occKey: string): string =>
  `${reminderId}|${occKey}`;

export function parseFiringKey(
  key: string,
): { reminderId: EntityId; occurrenceKey: string } | null {
  const bar = key.indexOf('|');
  if (bar <= 0 || bar === key.length - 1) return null;
  return { reminderId: key.slice(0, bar) as EntityId, occurrenceKey: key.slice(bar + 1) };
}

export function expandReminderWindow(input: WindowInput): PlannedFiring[] {
  const days = input.days ?? 7;
  const max = input.maxEntries ?? 100;
  const endUtc = input.fromUtcMs + days * DAY;
  const firstDate = addDays(utcToLocal(input.fromUtcMs, input.zone).date, -1);
  const out: PlannedFiring[] = [];

  for (const r of input.reminders) {
    if (!r.enabled || r.deletedAtUtc !== null) continue;
    const task = input.tasks.get(r.targetId);
    if (!task || task.deletedAtUtc !== null) continue;
    const s = task.schedule;
    const open =
      s.kind === 'recurring'
        ? task.status === 'active'
        : task.status === 'pending' || task.status === 'in_progress';
    if (!open) continue;

    // Each candidate is a civil occurrence (date + nominal time) and the instant it fires.
    const candidates: { date: CivilDate; time: WallTime; fireAt: number }[] = [];
    const push = (date: CivilDate, time: WallTime, offsetMin = 0): void => {
      candidates.push({
        date,
        time,
        fireAt: localToUtc(date, time, input.zone) - offsetMin * MINUTE,
      });
    };
    const t = r.trigger;
    const lookAheadDays =
      days + 1 + (t.mode === 'minutes_before' ? Math.ceil(t.offsetMinutes / 1440) : 0);

    if (s.kind === 'recurring') {
      const time =
        t.mode === 'custom_time' ? t.customTime : s.horizon === 'intraday' ? s.startTime : null;
      if (time === null || t.mode === 'at_due') continue;
      for (let i = 0; i <= lookAheadDays; i++) {
        const date = addDays(firstDate, i);
        if (!isRecurringDueOn(task, date) || input.closedOccurrences.has(`${task.id}:${date}`))
          continue;
        push(date, time, t.mode === 'minutes_before' ? t.offsetMinutes : 0);
      }
    } else if (s.horizon === 'dated') {
      if (t.mode === 'custom_time') push(t.customDate ?? s.date, t.customTime);
      else if ((t.mode === 'at_start' || t.mode === 'minutes_before') && s.startTime)
        push(s.date, s.startTime, t.mode === 'minutes_before' ? t.offsetMinutes : 0);
    } else if (s.horizon === 'long_term') {
      if (t.mode === 'custom_time') push(t.customDate ?? s.dateRange.start, t.customTime);
      else if (t.mode === 'at_due' && s.dueTime) push(s.dateRange.end, s.dueTime);
      else if ((t.mode === 'at_start' || t.mode === 'minutes_before') && s.startTime)
        push(s.dateRange.start, s.startTime, t.mode === 'minutes_before' ? t.offsetMinutes : 0);
    }

    for (const c of candidates) {
      if (c.fireAt < input.fromUtcMs || c.fireAt >= endUtc) continue;
      if (diffDays(c.date, firstDate) < 0) continue;
      const key = occurrenceKey(task.id, c.date, c.time);
      if (input.excludedFirings?.has(`${r.id}|${key}`)) continue;
      out.push({
        reminderId: r.id,
        occurrenceKey: key,
        fireAtUtc: c.fireAt,
        taskId: task.id,
        title: input.hideContent ? 'Reminder' : task.title,
        delivery: r.delivery,
        snoozeMinutes: r.snoozeMinutes,
      });
    }
  }

  out.sort((a, b) => a.fireAtUtc - b.fireAtUtc || a.reminderId.localeCompare(b.reminderId));
  return out.slice(0, max);
}
