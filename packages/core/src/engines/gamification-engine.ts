import {
  addDays,
  compareDates,
  weekdayOf,
  type CivilDate,
  type Weekday,
} from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';

/** DESIGN.md §7.2. One table so the numbers can be retuned without touching the rules. */
export const XP = {
  onceTask: 20,
  perEffort: 10,
  effortMax: 80,
  occurrence: 15,
  subtask: 5,
  subtaskCapPerTask: 25,
  dailySweep: 30,
  dailySweepMinDue: 2,
  /**
   * What one day adds to the total at most, from `dailyCapFrom` on. A normal good day gets there:
   * two one-off tasks, two habits and the Daily Sweep.
   */
  dailyCap: 100,
  /** Days before this were earned under the older, softer cap, and keep what they earned. */
  dailyCapFrom: '2026-12-27' as CivilDate,
} as const;

export const MAX_STREAK_FREEZES = 2;
export const SKIPS_PER_WEEK = 2;

export const xpSourceKey = {
  task: (id: EntityId): string => `task:${id}`,
  occurrence: (taskId: EntityId, date: CivilDate): string => `occ:${taskId}:${date}`,
  subtask: (id: EntityId): string => `subtask:${id}`,
  sweep: (date: CivilDate): string => `sweep:${date}`,
};

export function onceTaskXp(effort: number | null): number {
  return effort === null ? XP.onceTask : Math.min(XP.perEffort * effort, XP.effortMax);
}

/**
 * Habit XP only for the day being lived (today, or yesterday before dayStartsAt).
 * Back-filling older days is recorded but earns nothing (stops backdating abuse).
 */
export function occurrenceXp(
  occurrenceDate: CivilDate,
  effectiveToday: CivilDate,
  calendarToday: CivilDate,
): number {
  return occurrenceDate === effectiveToday || occurrenceDate === calendarToday ? XP.occurrence : 0;
}

/** `alreadyAwarded`: live (non-revoked) subtask XP already earned on this task. */
export function subtaskXp(alreadyAwarded: number): number {
  return Math.max(0, Math.min(XP.subtask, XP.subtaskCapPerTask - alreadyAwarded));
}

/** Subtask XP is taken back if its task is deleted within 24 h of being created (anti-farming). */
export const revokesSubtaskXpOnDelete = (taskCreatedAtUtc: number, deletedAtUtc: number): boolean =>
  deletedAtUtc - taskCreatedAtUtc < 86_400_000;

/** All due habits done, and at least two were due ("skipped" counts as neither). */
export function dailySweepXp(dueHabits: number, doneHabits: number): number {
  return dueHabits >= XP.dailySweepMinDue && doneHabits >= dueHabits ? XP.dailySweep : 0;
}

/**
 * What a day counts for. The cap is applied when adding up, never when awarding: so two devices
 * that were offline on the same day cannot pass it, and undoing a task past it costs nothing.
 */
export const countedXp = (date: CivilDate, earned: number): number =>
  compareDates(date, XP.dailyCapFrom) >= 0 ? Math.min(earned, XP.dailyCap) : earned;

export const MAX_LEVEL = 70;

/**
 * The pace: 90 days at the daily cap to the highest level, or five months of two habits a day
 * (60 XP). The exponent keeps the first levels quick, and keeps every level at or below what it
 * cost on the curve before (level 10 at 700 XP, 30 at 4500), so nobody goes down a level.
 */
const DAYS_TO_MAX = 90;
const STEEPNESS = 1.5;

/** The total XP at which a level starts. Every level costs at least as much as the one before. */
export const xpForLevel = (level: number): number =>
  Math.round(XP.dailyCap * DAYS_TO_MAX * ((level - 1) / (MAX_LEVEL - 1)) ** STEEPNESS);

/** Levels are derived, never stored, so the curve can be retuned freely. */
export function levelFor(totalXp: number): number {
  let level = 1;
  while (level < MAX_LEVEL && totalXp >= xpForLevel(level + 1)) level++;
  return level;
}

/** Days at the daily cap from `totalXp` to `level`; 0 once it is reached. */
export const daysToLevel = (totalXp: number, level: number): number =>
  Math.max(0, Math.ceil((xpForLevel(level) - totalXp) / XP.dailyCap));

export function levelProgress(totalXp: number): {
  level: number;
  xpIntoLevel: number;
  /** Null at the highest level. */
  xpForNextLevel: number | null;
} {
  const level = levelFor(totalXp);
  const start = xpForLevel(level);
  return {
    level,
    xpIntoLevel: totalXp - start,
    xpForNextLevel: level === MAX_LEVEL ? null : xpForLevel(level + 1) - start,
  };
}

// ---------------------------------------------------------------------------------------------
// Streaks (§7.2): forgiving by design.

export interface DaySummary {
  readonly date: CivilDate;
  /** Habit occurrences done + one-off tasks completed that day. */
  readonly completed: number;
  /** Habits due + dated tasks due + long-term tasks ending that day. Inbox tasks are never due. */
  readonly due: number;
  readonly habitsDue: number;
  readonly habitsDone: number;
  /** Due items the user marked skipped. */
  readonly skipped: number;
}

export interface StreakState {
  readonly current: number;
  readonly best: number;
  readonly freezesAvailable: number;
  readonly freezesUsed: number;
}

export interface StreakOptions {
  readonly strict?: boolean;
  /** First day of the week for the "2 skips per week" rule (device_state.first_day_of_week). */
  readonly weekStartsOn?: Weekday;
}

function dayCounts(s: DaySummary, strict: boolean): boolean {
  if (!strict) return s.completed > 0;
  if (s.habitsDue > 0) return s.habitsDone >= s.habitsDue;
  return s.completed > 0;
}

/**
 * Walks every day from the first summary to `today`. A day with nothing due never breaks the
 * streak, nor does a fully-skipped day (up to 2 a week); a missed day uses a freeze if one is
 * stored; today never breaks it while it is still in progress.
 */
export function computeStreak(
  summaries: readonly DaySummary[],
  today: CivilDate,
  options: StreakOptions = {},
): StreakState {
  const strict = options.strict ?? false;
  const weekStartsOn = options.weekStartsOn ?? 1;
  const byDate = new Map(summaries.map((s) => [s.date, s]));
  const sorted = [...byDate.keys()].sort(compareDates);
  let current = 0;
  let best = 0;
  let freezes = 0;
  let freezesUsed = 0;
  let skipsThisWeek = 0;
  const first = sorted[0];
  if (first === undefined) return { current, best, freezesAvailable: 0, freezesUsed: 0 };

  for (let d = first; d <= today; d = addDays(d, 1)) {
    if (weekdayOf(d) === weekStartsOn) skipsThisWeek = 0;
    const s = byDate.get(d);
    if (s && dayCounts(s, strict)) {
      current++;
      best = Math.max(best, current);
      if (current % 7 === 0) freezes = Math.min(MAX_STREAK_FREEZES, freezes + 1);
      continue;
    }
    if (d === today || !s || s.due === 0) continue;
    if (s.skipped > 0 && s.skipped >= s.due - s.completed && skipsThisWeek < SKIPS_PER_WEEK) {
      skipsThisWeek++;
      continue;
    }
    if (freezes > 0) {
      freezes--;
      freezesUsed++;
      continue;
    }
    current = 0;
  }
  return { current, best, freezesAvailable: freezes, freezesUsed };
}

/**
 * Habit strength: an exponential moving average of done/due over due days, 0..100.
 * It drops gently after a miss instead of resetting; skipped days are ignored.
 */
export const HABIT_STRENGTH_ALPHA = 2 / (14 + 1);

export function habitStrength(dueDays: readonly ('done' | 'skipped' | 'missed')[]): number {
  let s = 0;
  for (const day of dueDays) {
    if (day === 'skipped') continue;
    s += HABIT_STRENGTH_ALPHA * ((day === 'done' ? 1 : 0) - s);
  }
  return Math.round(s * 100);
}

// ---------------------------------------------------------------------------------------------
// Progress (§7.2, Phase 1: every task weighs 1).

export function taskProgress(
  liveSubtasks: number,
  doneSubtasks: number,
  completed: boolean,
): number {
  if (completed) return 1;
  return liveSubtasks > 0 ? doneSubtasks / liveSubtasks : 0;
}

export function meanProgress(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}
