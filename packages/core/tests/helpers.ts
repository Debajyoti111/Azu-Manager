import {
  newSyncMeta,
  parseCivilDate,
  parseIanaTimezone,
  parseWallTime,
  unwrap,
  weekdayMaskFromDays,
  type CivilDate,
  type EntityId,
  type Hlc,
  type IanaTimezone,
  type Task,
  type TaskSchedule,
  type WallTime,
  type Weekday,
  type WeekdayMask,
} from '../src/index.js';

export const d = (s: string): CivilDate => unwrap(parseCivilDate(s));
export const t = (s: string): WallTime => unwrap(parseWallTime(s));
export const tz = (s: string): IanaTimezone => unwrap(parseIanaTimezone(s));
export const mask = (...days: Weekday[]): WeekdayMask => unwrap(weekdayMaskFromDays(days));
export const HLC = '0000000000000-0000-dev' as Hlc;

let n = 0;
export const id = (): EntityId =>
  `0190a000-0000-7000-8000-${String(++n).padStart(12, '0')}` as EntityId;

export function task(schedule: TaskSchedule, extra: Partial<Task> = {}): Task {
  return {
    ...newSyncMeta(0, HLC),
    id: id(),
    title: 'task',
    description: '',
    projectId: null,
    schedule,
    pinnedTimezone: null,
    status: schedule.kind === 'recurring' ? 'active' : 'pending',
    completedAtUtc: null,
    effort: null,
    sortKey: '',
    ...extra,
  };
}

/** UTC instant of a wall-clock time written as an ISO string with an explicit offset. */
export const at = (iso: string): number => Date.parse(iso);
