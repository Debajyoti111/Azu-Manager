import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { CivilDate } from './civil-date.js';

/** Both ends inclusive; start <= end. */
export interface DateRange {
  readonly start: CivilDate;
  readonly end: CivilDate;
}

export function dateRange(start: CivilDate, end: CivilDate): Result<DateRange, ValidationError> {
  if (start > end) return err(validation('dateRange', 'start must not be after end'));
  return ok({ start, end });
}

export const rangeContainsDate = (r: DateRange, d: CivilDate): boolean =>
  r.start <= d && d <= r.end;

/**
 * Whether `inner` fits inside a parent range whose end may be open (an ongoing project).
 * DESIGN.md §6.1: with no parent end, only the start bound applies.
 */
export function rangeWithin(
  inner: DateRange,
  parent: { readonly start: CivilDate; readonly end: CivilDate | null },
): boolean {
  return parent.start <= inner.start && (parent.end === null || inner.end <= parent.end);
}
