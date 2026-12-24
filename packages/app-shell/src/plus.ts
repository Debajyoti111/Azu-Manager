import {
  limitsOf,
  PLUS_LIMITS,
  plusState,
  recordPlus,
  type PlusOwned,
  type PlusRecord,
} from '@azu/core';
import type {
  AccountResult,
  PlusApi,
  PlusBought,
  PlusOffer,
  PlusPlan,
  PlusView,
  ValueResult,
} from '@azu/ui';

/** The store on the device (Google Play). Every call rejects with `{ code, message }`. */
export interface PlusStore {
  offers(): Promise<readonly PlusOffer[]>;
  /** What this person has now; `owned` is null for nothing. Rejects when the store can't say. */
  owned(): Promise<{ readonly owned: PlusOwned | null; readonly pending: boolean }>;
  buy(plan: PlusPlan): Promise<PlusBought>;
  manage(): Promise<void>;
  redeem(code: string): Promise<void>;
}

export type Plus = PlusApi & {
  /** Asks the store, quietly: at start and on return to the app. */
  refresh(): Promise<void>;
};

interface Prefs {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

const RECORD = 'azu.plus';
const TRYING = 'azu.plus.try';
const TRY_RECORD = 'azu.plus.try.record';
const DAY_MS = 86_400_000;

/** Stored text is untrusted: anything unexpected counts as nothing. */
function parseRecord(raw: string | null): PlusRecord | null {
  try {
    const v = JSON.parse(raw ?? 'null') as {
      owned?: { lifetime?: unknown; subscription?: { renews?: unknown } | null };
      confirmedUtc?: unknown;
      endedUtc?: unknown;
    } | null;
    if (!v?.owned || !Number.isSafeInteger(v.confirmedUtc)) return null;
    if (v.endedUtc !== null && !Number.isSafeInteger(v.endedUtc)) return null;
    const { lifetime, subscription } = v.owned;
    return {
      owned: {
        lifetime: lifetime === true,
        subscription: subscription ? { renews: subscription.renews === true } : null,
      },
      confirmedUtc: v.confirmedUtc as number,
      endedUtc: v.endedUtc as number | null,
    };
  } catch {
    return null;
  }
}

function failure(e: unknown): Extract<AccountResult, { ok: false }> {
  const x = e as { code?: unknown; message?: unknown } | null;
  const code = typeof x?.code === 'string' ? x.code : 'internal';
  const message =
    code === 'offline' || x?.message === 'timeout'
      ? 'Google Play could not be reached. Check your connection and try again.'
      : code === 'unavailable'
        ? 'Google Play cannot take payments on this device. Check that you are signed in to the Play Store.'
        : 'Google Play could not do that. Try again in a moment.';
  return { ok: false, code, message };
}

/** Example prices for trying Plus out; a real sale shows the store's own. */
const EXAMPLE_OFFERS: readonly PlusOffer[] = [
  { plan: 'monthly', price: '$2.99', micros: 2_990_000, currency: 'USD', renews: true },
  { plan: 'quarterly', price: '$5.99', micros: 5_990_000, currency: 'USD', renews: true },
  { plan: 'lifetime', price: '$19.99', micros: 19_990_000, currency: 'USD', renews: false },
];

/**
 * Questline Plus. With `selling` it follows the store. Without, everything is open and people
 * can try the paid version out: purchases are then pretended and kept apart from real ones.
 */
export function createPlus(deps: {
  readonly store: PlusStore;
  readonly selling: boolean;
  readonly prefs: Prefs;
  readonly nowUtc: () => number;
}): Plus {
  const { store, prefs, nowUtc } = deps;
  const pretend = !deps.selling;
  const key = pretend ? TRY_RECORD : RECORD;
  const trying = () => prefs.get(TRYING) === '1';
  const listeners = new Set<() => void>();
  let pending = false;

  const look = (): PlusView => {
    const state = plusState(parseRecord(prefs.get(key)), nowUtc());
    const selling = deps.selling || trying();
    return { selling, state, limits: selling ? limitsOf(state) : PLUS_LIMITS, pending, pretend };
  };
  let shown = look();
  /** The same object until something changed, as React's store hook needs. */
  const view = (): PlusView => {
    const next = look();
    if (JSON.stringify(next) !== JSON.stringify(shown)) shown = next;
    return shown;
  };
  const changed = () => {
    for (const l of listeners) l();
  };
  const keep = (record: PlusRecord | null) => {
    prefs.set(key, JSON.stringify(record));
    changed();
  };
  const hold = (owned: PlusOwned | null) => {
    keep(recordPlus(parseRecord(prefs.get(key)), owned, nowUtc()));
  };

  async function ask(): Promise<boolean> {
    if (pretend) {
      changed();
      return view().state.kind === 'plus';
    }
    const answer = await store.owned();
    pending = answer.pending;
    hold(answer.owned);
    return answer.owned !== null;
  }

  async function pretendToBuy(plan: PlusPlan): Promise<PlusBought> {
    await new Promise((done) => setTimeout(done, 900));
    const { state } = view();
    const had = state.kind === 'plus' ? state : null;
    hold({
      lifetime: plan === 'lifetime' || had?.lifetime === true,
      subscription: plan === 'lifetime' ? (had?.subscription ?? null) : { renews: true },
    });
    return 'bought';
  }

  const attempt = async <T>(f: () => Promise<T>): Promise<ValueResult<T>> => {
    try {
      return { ok: true, value: await f() };
    } catch (e) {
      return failure(e);
    }
  };
  const act = async (f: () => Promise<void>): Promise<AccountResult> => {
    const r = await attempt(f);
    return r.ok ? { ok: true } : r;
  };

  return {
    view,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    offers: () => attempt(() => (pretend ? Promise.resolve(EXAMPLE_OFFERS) : store.offers())),
    buy: (plan) =>
      attempt(async () => {
        if (pretend) return pretendToBuy(plan);
        const outcome = await store.buy(plan);
        // Only the store's own list of purchases turns Plus on.
        // Paid is paid: a failed look here is made up for by the next refresh.
        if (outcome !== 'cancelled') await ask().catch(() => false);
        return outcome;
      }),
    restore: () => attempt(ask),
    manage: () =>
      act(async () => {
        if (!pretend) await store.manage();
      }),
    redeem: (code) =>
      act(async () => {
        if (pretend) await pretendToBuy('lifetime');
        else await store.redeem(code);
      }),
    async refresh() {
      // Out of reach changes nothing: the record still says what was last confirmed.
      await ask().catch(() => {
        changed();
      });
    },
    ...(pretend
      ? {
          tryOut: {
            get on() {
              return trying();
            },
            set(on: boolean) {
              prefs.set(TRYING, on ? '1' : '0');
              changed();
            },
            become(who: 'free' | 'ended' | 'lapsed') {
              const now = nowUtc();
              keep(
                who === 'free'
                  ? null
                  : {
                      owned: { lifetime: false, subscription: { renews: false } },
                      confirmedUtc: now,
                      endedUtc: who === 'ended' ? now : now - 8 * DAY_MS,
                    },
              );
            },
          },
        }
      : {}),
  };
}
