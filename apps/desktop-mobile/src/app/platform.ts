import {
  parseWallTime,
  uuidV7,
  type ClockPort,
  type DateOrder,
  type IanaTimezone,
  type IdPort,
  type WallTime,
} from '@azu/core';

// Platform adapters for the core ports. "Now" and randomness are the app's, never core's.
export const systemClock: ClockPort = {
  nowUtcMs: () => Date.now(),
  currentTimezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone as IanaTimezone,
};

export const cryptoIds: IdPort = {
  newId: () => uuidV7(Date.now(), crypto.getRandomValues(new Uint8Array(10))),
  newDeviceId: () =>
    Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join(''),
};

/** The user's date order, read from how their locale writes 31 Dec (for "3/4" in quick-add). */
export function localeDateOrder(locale?: string): DateOrder {
  const parts = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .formatToParts(new Date(2026, 11, 31))
    .map((p) => p.type)
    .filter((t) => t === 'year' || t === 'month' || t === 'day');
  if (parts[0] === 'year') return 'YMD';
  return parts[0] === 'month' ? 'MDY' : 'DMY';
}

const MIDNIGHT = parseWallTime('00:00');
/** Settings arrive in M7; until then the day starts at midnight. */
export const defaultDayStartsAt = (): WallTime =>
  MIDNIGHT.ok ? MIDNIGHT.value : ('00:00' as WallTime);
