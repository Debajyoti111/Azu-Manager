import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { CivilDate } from '../value-objects/civil-date.js';
import { rangeContainsDate, rangeWithin, type DateRange } from '../value-objects/date-range.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { IanaTimezone } from '../value-objects/timezone.js';
import type { WallTime } from '../value-objects/wall-time.js';
import type { WeekdayMask } from '../value-objects/weekday-mask.js';
import type { ProjectDates } from './project.js';
import type { SyncMeta } from './sync-meta.js';

/** DESIGN.md §4.2. Ownership (projectId) and recurrence are separate questions. */
export type TaskSchedule =
  | {
      readonly kind: 'recurring';
      readonly horizon: 'intraday';
      readonly weekdays: WeekdayMask;
      readonly startTime: WallTime;
      readonly endTime: WallTime | null;
      readonly activeDateRange: DateRange | null;
    }
  | {
      readonly kind: 'recurring';
      readonly horizon: 'flexible';
      readonly weekdays: WeekdayMask;
      readonly activeDateRange: DateRange | null;
    }
  | {
      readonly kind: 'once';
      readonly horizon: 'dated';
      readonly date: CivilDate;
      readonly startTime: WallTime | null;
      readonly endTime: WallTime | null;
    }
  | {
      readonly kind: 'once';
      readonly horizon: 'long_term';
      readonly dateRange: DateRange;
      readonly startTime: WallTime | null;
      readonly endTime: WallTime | null;
      readonly dueTime: WallTime | null;
    }
  | { readonly kind: 'once'; readonly horizon: 'unscheduled' };

export type RecurringSchedule = Extract<TaskSchedule, { kind: 'recurring' }>;
export type OnceSchedule = Extract<TaskSchedule, { kind: 'once' }>;

export type OnceStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export type RecurringStatus = 'active' | 'paused' | 'ended';

export interface Task extends SyncMeta {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  readonly projectId: EntityId | null;
  /** Only with a projectId, and only a milestone of that project (the database enforces it). */
  readonly milestoneId?: EntityId | null;
  readonly schedule: TaskSchedule;
  readonly pinnedTimezone: IanaTimezone | null;
  /** Matches schedule.kind: one-off tasks use OnceStatus, habits RecurringStatus. */
  readonly status: OnceStatus | RecurringStatus;
  readonly completedAtUtc: number | null;
  readonly effort: 1 | 2 | 3 | 5 | 8 | null;
  readonly sortKey: string;
}

export const isRecurring = (s: TaskSchedule): s is RecurringSchedule => s.kind === 'recurring';

export function validateSchedule(s: TaskSchedule): Result<TaskSchedule, ValidationError> {
  switch (s.horizon) {
    case 'intraday':
      if (s.endTime !== null && s.startTime >= s.endTime)
        return err(validation('endTime', 'end time must be after start time'));
      return ok(s);
    case 'flexible':
      return ok(s);
    case 'dated':
      if (s.endTime !== null && s.startTime === null)
        return err(validation('endTime', 'an end time needs a start time'));
      if (s.startTime !== null && s.endTime !== null && s.startTime >= s.endTime)
        return err(validation('endTime', 'end time must be after start time'));
      return ok(s);
    case 'long_term':
      if (s.endTime !== null && s.startTime === null)
        return err(validation('endTime', 'an end time needs a start time'));
      if (s.startTime !== null && s.endTime !== null && s.startTime >= s.endTime)
        return err(validation('endTime', 'end time must be after start time'));
      return ok(s);
    case 'unscheduled':
      return ok(s);
  }
}

export function validateTitle(title: string): Result<string, ValidationError> {
  const t = title.trim();
  if (t.length < 1 || t.length > 300)
    return err(validation('title', 'title must be 1 to 300 characters'));
  return ok(t);
}

export function defaultStatus(s: TaskSchedule): OnceStatus | RecurringStatus {
  return s.kind === 'recurring' ? 'active' : 'pending';
}

/**
 * Hierarchical containment against the owning project (§6.1). For a recurring task without
 * an active range inside a project with an end date, the range is copied from the project
 * at creation time, so a later shrink never silently changes which past days were due.
 */
export function fitScheduleToProject(
  s: TaskSchedule,
  project: ProjectDates,
): Result<TaskSchedule, ValidationError> {
  switch (s.horizon) {
    case 'dated': {
      const inside = project.start <= s.date && (project.end === null || s.date <= project.end);
      return inside ? ok(s) : err(validation('date', "the date is outside the project's dates"));
    }
    case 'long_term':
      return rangeWithin(s.dateRange, project)
        ? ok(s)
        : err(validation('dateRange', "the dates are outside the project's dates"));
    case 'intraday':
    case 'flexible':
      if (s.activeDateRange === null) {
        if (project.end === null) return ok(s);
        return ok({ ...s, activeDateRange: { start: project.start, end: project.end } });
      }
      return rangeWithin(s.activeDateRange, project)
        ? ok(s)
        : err(validation('activeDateRange', "the active dates are outside the project's dates"));
    case 'unscheduled':
      return ok(s);
  }
}

/** True when a recurring schedule is in its active range on `date` (weekday checked separately). */
export const recurringActiveOn = (s: RecurringSchedule, date: CivilDate): boolean =>
  s.activeDateRange === null || rangeContainsDate(s.activeDateRange, date);
