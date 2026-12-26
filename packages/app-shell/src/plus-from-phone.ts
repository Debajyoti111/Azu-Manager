import { FREE_WINDOWS_LIMITS, PLUS_LIMITS, plusState, recordPlus } from '@azu/core';
import type { PlusView, ValueResult } from '@azu/ui';
import { linkFailure, type PlusAccount, type PlusReceipts } from './plus-account.js';
import { isGenuine, isTest } from './plus-receipt.js';
import { DAY_MS, parseRecord, TRY_RECORD, TRYING, type Plus } from './plus.js';

/** Beta 17 kept pretend purchases under `azu.plus.pc`; those must not count as real ones. */
const RECORD = 'azu.plus.store';
const CHECKED = 'azu.plus.store.checked';
const TRY_CHECKED = 'azu.plus.try.checked';
/** The app looks for a refund, or for Plus bought since, at most this often. */
const LOOK_EVERY_MS = 6 * 3_600_000;

/**
 * Questline Plus on Windows. Nothing is sold here: Plus is on when the Google account that the
 * person signs in with holds the receipt their phone left there. The last answer counts offline.
 *
 * That is for a build with the licence key (a store version). The free app from the website has no
 * key and no limits; people can try the paid version out there, with a pretend purchase.
 */
export function createPlusFromPhone(deps: {
  readonly account: PlusAccount;
  /** The app's public licence key from Play Console, or '' in the free app. */
  readonly licenseKey: string;
  readonly prefs: { get(key: string): string | null; set(key: string, value: string): void };
  readonly nowUtc: () => number;
}): Plus {
  const { account, prefs, nowUtc } = deps;
  const listeners = new Set<() => void>();
  let link: PlusView['link'] = null;

  const pretend = deps.licenseKey === '';
  const key = pretend ? TRY_RECORD : RECORD;
  const checked = pretend ? TRY_CHECKED : CHECKED;
  const trying = () => prefs.get(TRYING) === '1';
  const active = () => !pretend || trying();

  const record = () => parseRecord(prefs.get(key));
  const look = (): PlusView => {
    const state = plusState(record(), nowUtc());
    return {
      selling: active(),
      state,
      limits: active() && state.kind === 'free' ? FREE_WINDOWS_LIMITS : PLUS_LIMITS,
      pending: false,
      pretend,
      fromPhone: true,
      link,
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

  /** Keeps what the account's receipts are worth. True when that is Plus. */
  async function judge(found: PlusReceipts): Promise<boolean> {
    const now = nowUtc();
    const owned = pretend
      ? found.test !== null && isTest(found.test)
      : found.play !== null && (await isGenuine(found.play, deps.licenseKey));
    prefs.set(key, JSON.stringify(recordPlus(record(), owned, now)));
    prefs.set(checked, String(now));
    return owned;
  }

  async function lookUpAccount(): Promise<void> {
    if (link) return;
    const s = await account.status();
    if (s.available) link = { account: s.account };
  }

  const attempt = async (find: () => Promise<PlusReceipts>): Promise<ValueResult<boolean>> => {
    try {
      const owned = await judge(await find());
      link = { account: (await account.status()).account };
      return { ok: true, value: owned };
    } catch (e) {
      return linkFailure(e);
    } finally {
      changed();
    }
  };
  const again = () => attempt(() => account.read());

  const notHere = () =>
    Promise.resolve({
      ok: false,
      code: 'not_on_sale',
      message: 'Plus is sold in the Android app.',
    } as const);

  return {
    view,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    price: notHere,
    buy: notHere,
    redeem: notHere,
    restore: again,
    async refresh() {
      if (!active()) return;
      try {
        await lookUpAccount();
        const since = nowUtc() - Number(prefs.get(checked) ?? 0);
        // A clock set back must not stop the checks.
        if (link?.account != null && (since < 0 || since >= LOOK_EVERY_MS))
          await judge(await account.read());
      } catch {
        // Out of reach changes nothing: the record still says what was last found.
      }
      changed();
    },
    link: {
      connect: () => attempt(() => account.connect(false, null)),
      again,
      async disconnect() {
        try {
          await account.forget();
        } catch (e) {
          return linkFailure(e);
        }
        // At once, without the days after a refund: the PC may be someone else's.
        prefs.set(key, 'null');
        prefs.set(checked, '0');
        link = { account: null };
        changed();
        return { ok: true };
      },
      cancel: () => {
        void account.cancel();
      },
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
              if (on) void lookUpAccount().then(changed, () => undefined);
            },
            become(who: 'free' | 'ended' | 'lapsed') {
              const now = nowUtc();
              const endedUtc = who === 'ended' ? now : now - 8 * DAY_MS;
              prefs.set(key, JSON.stringify(who === 'free' ? null : { endedUtc }));
              // So that the next look does not undo this at once.
              prefs.set(checked, String(now));
              changed();
            },
          },
        }
      : {}),
  };
}
