import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import { toEpochDay, type CivilDate } from './civil-date.js';
import { wallTimeMinutes, type WallTime } from './wall-time.js';

declare const tzBrand: unique symbol;
export type IanaTimezone = string & { readonly [tzBrand]: true };

// Intl is part of ECMAScript (not a platform API) and ships the IANA database, so core can
// resolve zone offsets itself and the DST rules in §6.2 stay testable in Node.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

export function parseIanaTimezone(text: string): Result<IanaTimezone, ValidationError> {
  if (text.length === 0 || text.length > 64)
    return err(validation('timezone', 'invalid time zone'));
  try {
    formatterFor(text);
    return ok(text as IanaTimezone);
  } catch {
    return err(validation('timezone', `unknown time zone: ${text}`));
  }
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** Local wall-clock fields of an instant in a zone. */
export function utcToLocal(
  utcMs: number,
  zone: IanaTimezone,
): { date: CivilDate; minutes: number } {
  const parts = formatterFor(zone).formatToParts(new Date(utcMs));
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 'NaN');
  const y = get('year');
  const mo = get('month');
  const d = get('day');
  const date =
    `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` as CivilDate;
  return { date, minutes: get('hour') * 60 + get('minute') };
}

/** Zone offset (local - UTC) in minutes at an instant. */
export function offsetMinutes(utcMs: number, zone: IanaTimezone): number {
  const floored = Math.floor(utcMs / MINUTE) * MINUTE;
  const local = utcToLocal(floored, zone);
  const asUtc = toEpochDay(local.date) * DAY + local.minutes * MINUTE;
  return Math.round((asUtc - floored) / MINUTE);
}

/**
 * Resolves a civil date + wall time in a zone to one instant (DESIGN.md §6.2):
 * - overlap (fall back, the time happens twice): the earlier instant;
 * - gap (spring forward, the time does not exist): the first valid instant after the gap.
 */
export function localToUtc(date: CivilDate, time: WallTime, zone: IanaTimezone): number {
  const localAsUtc = toEpochDay(date) * DAY + wallTimeMinutes(time) * MINUTE;
  const offsets = new Set([
    offsetMinutes(localAsUtc - DAY, zone),
    offsetMinutes(localAsUtc, zone),
    offsetMinutes(localAsUtc + DAY, zone),
  ]);
  const valid: number[] = [];
  for (const o of offsets) {
    const candidate = localAsUtc - o * MINUTE;
    if (offsetMinutes(candidate, zone) === o) valid.push(candidate);
  }
  if (valid.length > 0) return Math.min(...valid);

  // Gap: the transition lies between the instants given by the offsets on either side.
  const candidates = [...offsets].map((o) => localAsUtc - o * MINUTE);
  let lo = Math.min(...candidates);
  let hi = Math.max(...candidates);
  const before = offsetMinutes(lo, zone);
  while (hi - lo > MINUTE) {
    const mid = Math.floor((lo + hi) / 2 / MINUTE) * MINUTE;
    if (offsetMinutes(mid, zone) === before) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Helper for tests and callers holding a civil date: midnight UTC of that date, in ms. */
export const epochMsOfDate = (d: CivilDate): number => toEpochDay(d) * DAY;
