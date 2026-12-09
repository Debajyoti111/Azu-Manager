import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';

declare const wallTimeBrand: unique symbol;
/** HH:mm, 24-hour, 00:00..23:59. */
export type WallTime = string & { readonly [wallTimeBrand]: true };

export function wallTimeFromMinutes(minutes: number): Result<WallTime, ValidationError> {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes >= 24 * 60)
    return err(validation('time', 'time out of range'));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return ok(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` as WallTime);
}

export function parseWallTime(text: string): Result<WallTime, ValidationError> {
  const m = /^(\d{2}):(\d{2})$/.exec(text);
  if (!m) return err(validation('time', `not an HH:mm time: ${text}`));
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return err(validation('time', `not a valid time: ${text}`));
  return ok(text as WallTime);
}

export const wallTimeMinutes = (t: WallTime): number =>
  Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
