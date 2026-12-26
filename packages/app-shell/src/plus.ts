import {
  limitsOf,
  PLUS_LIMITS,
  plusState,
  recordPlus,
  TO_COME_LIMITS,
  type PlusRecord,
} from '@azu/core';
import {
  PLUS_TO_COME,
  type AccountResult,
  type AccountsApi,
  type PlusApi,
  type PlusBought,
  type PlusPrice,
  type PlusView,
  type ValueResult,
} from '@azu/ui';

/** The store on the device (Google Play). Every call rejects with `{ code, message }`. */
export interface PlusStore {
  /** The prices, ready to show in the person's currency. Rejects when Plus is not on sale. */
  price(): Promise<PlusPrice>;
  /** Whether this person has Plus now. Rejects when the store can't say. */
  owned(): Promise<{ readonly owned: boolean; readonly pending: boolean }>;
  /** With `levelReward`, at that price or not at all. */
  buy(levelReward: boolean): Promise<PlusBought>;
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

/**
 * Stored text is untrusted: anything unexpected counts as nothing. Up to beta 14 the record also
 * said which plan was bought; that is ignored, so a plan bought then counts as Plus for life.
 */
function parseRecord(raw: string | null): PlusRecord | null {
  try {
    const v = JSON.parse(raw ?? 'null') as { endedUtc?: unknown } | null;
    if (!v || (v.endedUtc !== null && !Number.isSafeInteger(v.endedUtc))) return null;
    return { endedUtc: v.endedUtc as number | null };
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
        : code === 'not_on_sale'
          ? 'Google Play is not selling Plus right now. Try again later.'
          : 'Google Play could not do that. Try again in a moment.';
  return { ok: false, code, message };
}

/** Shown when trying Plus out; a real sale shows the store's own price. */
const EXAMPLE_PRICE: PlusPrice = { full: '$9.99', levelReward: '$6.99' };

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
    return {
      selling,
      state,
      limits: selling ? limitsOf(state) : PLUS_LIMITS,
      pending,
      pretend,
      toCome: false,
    };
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
  const hold = (owned: boolean) => {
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
    return answer.owned;
  }

  async function pretendToBuy(): Promise<PlusBought> {
    await new Promise((done) => setTimeout(done, 900));
    hold(true);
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
    price: () => attempt(() => (pretend ? Promise.resolve(EXAMPLE_PRICE) : store.price())),
    buy: (levelReward) =>
      attempt(async () => {
        if (pretend) return pretendToBuy();
        const outcome = await store.buy(levelReward);
        // Only the store's own list of purchases turns Plus on.
        // Paid is paid: a failed look here is made up for by the next refresh.
        if (outcome !== 'cancelled') await ask().catch(() => false);
        return outcome;
      }),
    restore: () => attempt(ask),
    redeem: (code) =>
      act(async () => {
        if (pretend) await pretendToBuy();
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
              keep(who === 'free' ? null : { endedUtc: who === 'ended' ? now : now - 8 * DAY_MS });
            },
          },
        }
      : {}),
  };
}

/** An app with the free version's limits and no way to buy Plus yet. */
export function plusToCome(): Plus {
  const view: PlusView = {
    selling: true,
    state: { kind: 'free', lapsed: false },
    limits: TO_COME_LIMITS,
    pending: false,
    pretend: false,
    toCome: true,
  };
  const no = () =>
    Promise.resolve({ ok: false, code: 'not_on_sale', message: PLUS_TO_COME } as const);
  return {
    view: () => view,
    subscribe: () => () => undefined,
    price: no,
    buy: no,
    restore: no,
    redeem: no,
    refresh: () => Promise.resolve(),
  };
}

const ONE_PROFILE: Extract<AccountResult, { ok: false }> = {
  ok: false,
  code: 'plus_needed',
  message: 'The free version has one profile. Questline Plus has room for more.',
};

/**
 * Accounts that stop at what the plan holds. Profiles that are already there all stay and open,
 * however many they are.
 */
export function limitProfiles(accounts: AccountsApi, plus: Pick<Plus, 'view'>): AccountsApi {
  const limit = () => plus.view().limits.profiles;
  const full = async () => (await accounts.state()).accounts.length >= limit();
  const { lan } = accounts;
  return {
    ...accounts,
    profileLimit: limit,
    create: async (input) => ((await full()) ? ONE_PROFILE : accounts.create(input)),
    ...(lan
      ? {
          lan: {
            ...lan,
            receiveProfile: async (password) =>
              (await full()) ? ONE_PROFILE : lan.receiveProfile(password),
          },
        }
      : {}),
  };
}
