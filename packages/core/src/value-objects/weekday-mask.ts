import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { Weekday } from './civil-date.js';

declare const maskBrand: unique symbol;
/** Bit 0 = Sunday .. bit 6 = Saturday; never empty (1..127). */
export type WeekdayMask = number & { readonly [maskBrand]: true };

export const ALL_DAYS = 127 as WeekdayMask;

export function weekdayMask(value: number): Result<WeekdayMask, ValidationError> {
  if (!Number.isInteger(value) || value < 1 || value > 127)
    return err(validation('weekdays', 'choose at least one weekday'));
  return ok(value as WeekdayMask);
}

export function weekdayMaskFromDays(days: Iterable<Weekday>): Result<WeekdayMask, ValidationError> {
  let v = 0;
  for (const d of days) v |= 1 << d;
  return weekdayMask(v);
}

export const maskIncludes = (mask: WeekdayMask, day: Weekday): boolean => (mask & (1 << day)) !== 0;

export function maskDays(mask: WeekdayMask): Weekday[] {
  const out: Weekday[] = [];
  for (let d = 0; d < 7; d++) if (mask & (1 << d)) out.push(d as Weekday);
  return out;
}
