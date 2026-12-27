import type { Tip, TipsApi, TipWay, ValueResult } from '@azu/ui';
import type { PrefsPort } from './create-api.js';

/** For the whole device, not one profile: it is about the person who might tip. */
const KEY = 'azu.tip';
const DAY_MS = 24 * 60 * 60 * 1000;
/** The first reminder waits a whole day; after that they are about a month apart. */
const FIRST_MS = DAY_MS;
const AGAIN_MS = 30 * DAY_MS;

interface Asked {
  /** When this device first opened a version with tips. */
  readonly since: number;
  /** When the reminder last showed. */
  readonly last: number | null;
  readonly tipped: boolean;
}

/** Null when nothing usable is stored: the wait then starts again, which only asks later. */
function parse(raw: string | null, now: number): Asked | null {
  try {
    const x = JSON.parse(raw ?? 'null') as Partial<Record<keyof Asked, unknown>> | null;
    if (typeof x?.since !== 'number') return null;
    // A device clock that was ahead once must not hold the reminder back until that date.
    const past = (t: number) => Math.min(t, now);
    return {
      since: past(x.since),
      last: typeof x.last === 'number' ? past(x.last) : null,
      tipped: x.tipped === true,
    };
  } catch {
    return null;
  }
}

/** `way` plus the memory of when to ask. Opening the app the first time starts the wait. */
export function createTips(way: TipWay, prefs: PrefsPort, nowUtc: () => number): TipsApi {
  const save = (a: Asked) => {
    prefs.set(KEY, JSON.stringify(a));
    return a;
  };
  const load = (): Asked => {
    const now = nowUtc();
    return parse(prefs.get(KEY), now) ?? save({ since: now, last: null, tipped: false });
  };
  load();
  // Stays up while the app is open, so that changing tabs does not use up the month's one card.
  let showing = false;
  const tipped = () => {
    showing = false;
    save({ ...load(), tipped: true });
  };
  return {
    way: way.kind === 'page' ? way : remembered(way, tipped),
    reminder() {
      if (showing) return true;
      const a = load();
      const now = nowUtc();
      if (a.tipped || now - a.since < FIRST_MS) return false;
      if (a.last !== null && now - a.last < AGAIN_MS) return false;
      save({ ...a, last: now });
      showing = true;
      return true;
    },
    dismissReminder() {
      showing = false;
    },
    tipped,
  };
}

/** The store, asked for its tips only until it has some, and with every tip noted. */
function remembered(
  store: Extract<TipWay, { kind: 'store' }>,
  tipped: () => void,
): Extract<TipWay, { kind: 'store' }> {
  let sale: Promise<ValueResult<readonly Tip[]>> | null = null;
  return {
    kind: 'store',
    list() {
      sale ??= store.list().then((r) => {
        if (!r.ok || r.value.length === 0) sale = null;
        return r;
      });
      return sale;
    },
    async give(id) {
      const r = await store.give(id);
      if (r.ok && r.value !== 'cancelled') tipped();
      return r;
    },
  };
}
