import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import {
  addDays,
  civilDateFromParts,
  civilDateParts,
  weekdayOf,
  type CivilDate,
  type Weekday,
} from '../value-objects/civil-date.js';
import { wallTimeFromMinutes, type WallTime } from '../value-objects/wall-time.js';
import { maskDays, weekdayMaskFromDays } from '../value-objects/weekday-mask.js';
import type { TaskSchedule } from '../entities/task.js';

/** How the phone's locale writes numeric dates; read by packages/ui from Intl (§2). */
export type DateOrder = 'DMY' | 'MDY' | 'YMD';

export interface QuickAddContext {
  readonly today: CivilDate;
  readonly dateOrder: DateOrder;
  /** The day a time without a date belongs to, when another day than today is on screen. */
  readonly day?: CivilDate;
}

export interface QuickAddResult {
  readonly title: string;
  readonly schedule: TaskSchedule;
  /** "#home" names a project; the UI matches it to an existing one (§13.1). */
  readonly projectTag?: string;
  /** "!alarm" or "!remind": add a reminder at the start time. */
  readonly reminder?: 'alarm' | 'notification';
}

const WEEKDAYS: Record<string, Weekday> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};
const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function toTime(minutes: number | null): WallTime | null {
  if (minutes === null) return null;
  const r = wallTimeFromMinutes(minutes);
  return r.ok ? r.value : null;
}

const norm = (w: string): string => w.toLowerCase().replace(/^[(]+|[,.;!?)]+$/g, '');

function to24h(hour: number, minute: number, meridiem: string | undefined): number | null {
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const h = (hour % 12) + (meridiem === 'pm' ? 12 : 0);
    return h * 60 + minute;
  }
  if (hour > 23) return null;
  return hour * 60 + minute;
}

const TIME_RE = /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)?$/;
const RANGE_RE = /^(\d{1,2})(?::(\d{2}))?(am|pm)?[-–](\d{1,2})(?::(\d{2}))?(am|pm)?$/;

/** A single time token. Bare numbers ("3") are not times: only "7am", "7:30", "19:30". */
function parseTime(
  token: string,
  nextToken: string | undefined,
): { minutes: number; used: number } | null {
  const m = TIME_RE.exec(token);
  if (!m) return null;
  let meridiem = m[3]?.replace(/^a$/, 'am').replace(/^p$/, 'pm');
  let used = 1;
  if (!meridiem && (nextToken === 'am' || nextToken === 'pm')) {
    meridiem = nextToken;
    used = 2;
  }
  if (!meridiem && m[2] === undefined) return null;
  const minutes = to24h(Number(m[1]), Number(m[2] ?? '0'), meridiem);
  return minutes === null ? null : { minutes, used };
}

function parseRange(token: string): { start: number; end: number } | null {
  const m = RANGE_RE.exec(token);
  if (!m) return null;
  const endMer = m[6];
  // "7-8am" means 7am-8am; "11-1pm" means 11am-1pm.
  let startMer = m[3] ?? endMer;
  if (!m[3] && endMer === 'pm' && Number(m[1]) > Number(m[4]) && Number(m[1]) !== 12)
    startMer = 'am';
  if (!startMer && m[2] === undefined && m[5] === undefined) return null;
  const start = to24h(Number(m[1]), Number(m[2] ?? '0'), startMer);
  const end = to24h(Number(m[4]), Number(m[5] ?? '0'), endMer);
  if (start === null || end === null || start >= end) return null;
  return { start, end };
}

/** Year-less dates land on their next occurrence, today included. */
function nextDate(month: number, day: number, ctx: QuickAddContext): CivilDate | null {
  const { year } = civilDateParts(ctx.today);
  for (const y of [year, year + 1]) {
    const r = civilDateFromParts(y, month, day);
    if (r.ok && r.value >= ctx.today) return r.value;
  }
  return null;
}

function parseNumericDate(token: string, ctx: QuickAddContext): CivilDate | null {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(token);
  if (iso) {
    const r = civilDateFromParts(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return r.ok ? r.value : null;
  }
  const m = /^(\d{1,4})[/.](\d{1,2})(?:[/.](\d{2,4}))?$/.exec(token);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (m[3] !== undefined) {
    const c = Number(m[3]);
    const fullYear = (y: number): number => (y < 100 ? 2000 + y : y);
    let y: number, mo: number, d: number;
    if ((m[1] ?? '').length === 4 || ctx.dateOrder === 'YMD') [y, mo, d] = [fullYear(a), b, c];
    else if (ctx.dateOrder === 'MDY') [y, mo, d] = [fullYear(c), a, b];
    else [y, mo, d] = [fullYear(c), b, a];
    const r = civilDateFromParts(y, mo, d);
    return r.ok ? r.value : null;
  }
  // Two parts: day-month in DMY locales, month-day in MDY and YMD locales.
  const [mo, d] = ctx.dateOrder === 'DMY' ? [b, a] : [a, b];
  return nextDate(mo, d, ctx);
}

function parseDayNumber(token: string): number | null {
  const m = /^(\d{1,2})(st|nd|rd|th)?$/.exec(token);
  return m ? Number(m[1]) : null;
}

/**
 * Parses phrases such as "gym mon wed fri 7am", "call the bank fri", "report 12/1 9:00-10:30".
 * Hand-written so core stays dependency-free (§2); the UI previews the result before saving.
 */
export function parseQuickAdd(
  text: string,
  ctx: QuickAddContext,
): Result<QuickAddResult, ValidationError> {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  const keep: string[] = [];
  const weekdays = new Set<Weekday>();
  let recurringHint = false;
  let date: CivilDate | null = null;
  let start: number | null = null;
  let end: number | null = null;
  let projectTag: string | undefined;
  let reminder: 'alarm' | 'notification' | undefined;

  for (let i = 0; i < words.length; i++) {
    const raw = words[i] ?? '';
    const w = norm(raw);
    const next = words[i + 1] !== undefined ? norm(words[i + 1] ?? '') : undefined;

    if (/^#[\p{L}\p{N}_-]{1,60}$/u.test(raw)) {
      projectTag = raw.slice(1).toLowerCase();
      continue;
    }
    if (w === '!alarm' || w === '!a') {
      reminder = 'alarm';
      continue;
    }
    if (w === '!remind' || w === '!r' || w === '!reminder') {
      reminder = 'notification';
      continue;
    }
    if ((w === 'at' || w === 'on') && next !== undefined) {
      // Only a connector when what follows is a time or a date/day; otherwise part of the title.
      const after = words[i + 2] !== undefined ? norm(words[i + 2] ?? '') : undefined;
      const isTimeOrDay =
        parseTime(next, after) !== null ||
        parseRange(next) !== null ||
        next in WEEKDAYS ||
        next === 'today' ||
        next === 'tomorrow' ||
        parseNumericDate(next, ctx) !== null;
      if (isTimeOrDay) continue;
    }
    // "tue and thu": the word between two days goes with them.
    const before = i > 0 ? norm(words[i - 1] ?? '') : '';
    if ((w === 'and' || w === '&') && next !== undefined && before in WEEKDAYS && next in WEEKDAYS)
      continue;
    if (w === 'every' && next !== undefined && (next in WEEKDAYS || next === 'day')) {
      recurringHint = true;
      if (next === 'day') {
        for (let d = 0; d < 7; d++) weekdays.add(d as Weekday);
        i++;
      }
      continue;
    }
    if (w === 'daily' || w === 'everyday') {
      recurringHint = true;
      for (let d = 0; d < 7; d++) weekdays.add(d as Weekday);
      continue;
    }
    if (w === 'weekdays') {
      recurringHint = true;
      for (const d of [1, 2, 3, 4, 5] as const) weekdays.add(d);
      continue;
    }
    if (w === 'weekends') {
      recurringHint = true;
      weekdays.add(0).add(6);
      continue;
    }
    const wd = WEEKDAYS[w];
    if (wd !== undefined) {
      weekdays.add(wd);
      continue;
    }
    if (w === 'today' || w === 'tonight') {
      date = ctx.today;
      continue;
    }
    if (w === 'tomorrow' || w === 'tmr' || w === 'tmrw') {
      date = addDays(ctx.today, 1);
      continue;
    }
    const range = parseRange(w);
    if (range) {
      start = range.start;
      end = range.end;
      continue;
    }
    const time = parseTime(w, next);
    if (time) {
      start = time.minutes;
      i += time.used - 1;
      continue;
    }
    const numeric = parseNumericDate(w, ctx);
    if (numeric) {
      date = numeric;
      continue;
    }
    // "12 jan" / "jan 12"
    const dayNum = parseDayNumber(w);
    if (dayNum !== null && next !== undefined && MONTHS[next] !== undefined) {
      const d = nextDate(MONTHS[next], dayNum, ctx);
      if (d) {
        date = d;
        i++;
        continue;
      }
    }
    const month = MONTHS[w];
    if (month !== undefined && next !== undefined) {
      const n = parseDayNumber(next);
      const d = n === null ? null : nextDate(month, n, ctx);
      if (d) {
        date = d;
        i++;
        continue;
      }
    }
    keep.push(raw);
  }

  const title = keep.join(' ').trim();
  if (title.length === 0) return err(validation('title', 'type what the task is'));
  if (title.length > 300) return err(validation('title', 'title must be at most 300 characters'));
  const startTime = toTime(start);
  const endTime = toTime(end);
  if (reminder && startTime === null)
    return err(validation('reminder', 'add a time for the reminder, e.g. 7am'));
  const extras = { ...(projectTag ? { projectTag } : {}), ...(reminder ? { reminder } : {}) };

  if (weekdays.size >= 2 || (recurringHint && weekdays.size >= 1)) {
    const mask = weekdayMaskFromDays(weekdays);
    if (!mask.ok) return mask;
    const schedule: TaskSchedule =
      startTime !== null
        ? {
            kind: 'recurring',
            horizon: 'intraday',
            weekdays: mask.value,
            startTime,
            endTime,
            activeDateRange: null,
          }
        : { kind: 'recurring', horizon: 'flexible', weekdays: mask.value, activeDateRange: null };
    return ok({ title, schedule, ...extras });
  }
  if (weekdays.size === 1 && date === null) {
    const target = [...weekdays][0] ?? 0;
    const ahead = (target - weekdayOf(ctx.today) + 7) % 7;
    date = addDays(ctx.today, ahead);
  }
  if (date === null && startTime !== null) date = ctx.day ?? ctx.today;
  if (date === null)
    return ok({ title, schedule: { kind: 'once', horizon: 'unscheduled' }, ...extras });
  return ok({
    title,
    schedule: { kind: 'once', horizon: 'dated', date, startTime, endTime },
    ...extras,
  });
}

/** Writes a date out in words ("Mon 12 Jan") so a misread numeric date is caught (§2). */
export function describeDate(d: CivilDate): string {
  const { month, day } = civilDateParts(d);
  return `${DAY_NAMES[weekdayOf(d)]} ${day} ${MONTH_NAMES[month - 1] ?? ''}`;
}

export function describeSchedule(s: TaskSchedule): string {
  const times = (a: WallTime | null, b: WallTime | null): string =>
    a ? (b ? ` ${a}–${b}` : ` ${a}`) : '';
  switch (s.horizon) {
    case 'intraday':
      return `Habit · ${maskDays(s.weekdays)
        .map((d) => DAY_NAMES[d])
        .join(' ')}${times(s.startTime, s.endTime)}`;
    case 'flexible':
      return `Habit · ${maskDays(s.weekdays)
        .map((d) => DAY_NAMES[d])
        .join(' ')} · any time`;
    case 'dated':
      return `${describeDate(s.date)}${times(s.startTime, s.endTime)}`;
    case 'long_term':
      return `${describeDate(s.dateRange.start)} → ${describeDate(s.dateRange.end)}`;
    case 'unscheduled':
      return 'Inbox · no date';
  }
}
