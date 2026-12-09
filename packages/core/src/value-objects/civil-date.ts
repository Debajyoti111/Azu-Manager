import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';

declare const civilDateBrand: unique symbol;
/** YYYY-MM-DD, always a real calendar date. Only created by the functions in this module. */
export type CivilDate = string & { readonly [civilDateBrand]: true };

/** 0 = Sunday .. 6 = Saturday, matching WeekdayMask bit order. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

const PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

const pad = (n: number, w: number): string => String(n).padStart(w, '0');

export function civilDateFromParts(
  year: number,
  month: number,
  day: number,
): Result<CivilDate, ValidationError> {
  if (!Number.isInteger(year) || year < 1 || year > 9999)
    return err(validation('date', 'year out of range'));
  if (!Number.isInteger(month) || month < 1 || month > 12)
    return err(validation('date', 'month out of range'));
  if (!Number.isInteger(day) || day < 1 || day > daysInMonth(year, month))
    return err(validation('date', 'day out of range'));
  return ok(`${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` as CivilDate);
}

export function parseCivilDate(text: string): Result<CivilDate, ValidationError> {
  const m = PATTERN.exec(text);
  if (!m) return err(validation('date', `not a YYYY-MM-DD date: ${text}`));
  return civilDateFromParts(Number(m[1]), Number(m[2]), Number(m[3]));
}

export function civilDateParts(d: CivilDate): { year: number; month: number; day: number } {
  return { year: Number(d.slice(0, 4)), month: Number(d.slice(5, 7)), day: Number(d.slice(8, 10)) };
}

// Days since 1970-01-01 (proleptic Gregorian). Integer arithmetic only, so no Date/timezone
// behaviour can leak in (H. Hinnant's days_from_civil).
export function toEpochDay(d: CivilDate): number {
  const { year, month, day } = civilDateParts(d);
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function fromEpochDay(n: number): CivilDate {
  const z = n + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` as CivilDate;
}

export const addDays = (d: CivilDate, days: number): CivilDate =>
  fromEpochDay(toEpochDay(d) + days);
export const diffDays = (a: CivilDate, b: CivilDate): number => toEpochDay(a) - toEpochDay(b);
export const weekdayOf = (d: CivilDate): Weekday =>
  ((((toEpochDay(d) + 4) % 7) + 7) % 7) as Weekday; // 1970-01-01 was a Thursday
export const compareDates = (a: CivilDate, b: CivilDate): number => (a < b ? -1 : a > b ? 1 : 0);
export const maxDate = (a: CivilDate, b: CivilDate): CivilDate => (a > b ? a : b);
export const minDate = (a: CivilDate, b: CivilDate): CivilDate => (a < b ? a : b);
