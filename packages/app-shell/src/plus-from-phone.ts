import {
  FREE_WINDOWS_LIMITS,
  PLUS_LIMITS,
  plusState,
  recordPlus,
  type PlusRecord,
} from '@azu/core';
import type { PlusView, ValueResult } from '@azu/ui';
import { linkFailure, type PlusAccount, type PlusReceipts } from './plus-account.js';
import { isGenuine, testEnds } from './plus-receipt.js';
import type { Plus } from './plus.js';

interface PcRecord extends PlusRecord {
  /** Set for a pretend purchase, which ends by itself. */
  readonly testUntilUtc: number | null;
}

const RECORD = 'azu.plus.pc';
const CHECKED = 'azu.plus.pc.checked';
/** The app looks for a refund, or for Plus bought since, at most this often. */
const LOOK_EVERY_MS = 6 * 3_600_000;

/** Stored text is untrusted: anything unexpected counts as nothing. */
function parseRecord(raw: string | null): PcRecord | null {
  const time = (v: unknown): v is number | null => v === null || Number.isSafeInteger(v);
  try {
    const v = JSON.parse(raw ?? 'null') as Record<string, unknown> | null;
    const ended = v?.['endedUtc'];
    const until = v?.['testUntilUtc'];
    return time(ended) && time(until) ? { endedUtc: ended, testUntilUtc: until } : null;
  } catch {
    return null;
  }
}

/**
 * Questline Plus on Windows. Nothing is sold here: Plus is on when the Google account that the
 * person signs in with holds the receipt their phone left there. The last answer counts offline.
 */
export function createPlusFromPhone(deps: {
  readonly account: PlusAccount;
  /** The app's public licence key from Play Console; without it no real receipt is accepted. */
  readonly licenseKey: string;
  /** Betas also take a pretend purchase, for a day. */
  readonly tests: boolean;
  readonly prefs: { get(key: string): string | null; set(key: string, value: string): void };
  readonly nowUtc: () => number;
}): Plus {
  const { account, prefs, nowUtc } = deps;
  const listeners = new Set<() => void>();
  let link: PlusView['link'] = null;

  const record = () => {
    const r = parseRecord(prefs.get(RECORD));
    if (r?.testUntilUtc == null) return r;
    return deps.tests && nowUtc() < r.testUntilUtc ? r : null;
  };
  const look = (): PlusView => {
    const kept = record();
    const state = plusState(kept, nowUtc());
    const testUntilUtc = kept?.testUntilUtc ?? null;
    return {
      selling: true,
      state,
      limits: state.kind === 'free' ? FREE_WINDOWS_LIMITS : PLUS_LIMITS,
      pending: false,
      pretend: testUntilUtc !== null,
      fromPhone: true,
      link,
      testUntilUtc,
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
    const real = found.play !== null && (await isGenuine(found.play, deps.licenseKey));
    const until = !real && deps.tests && found.test !== null ? testEnds(found.test, now) : null;
    const owned = real || (until !== null && now < until);
    const before = record();
    const next = recordPlus(before, owned, now);
    const testUntilUtc = owned ? until : (before?.testUntilUtc ?? null);
    prefs.set(RECORD, JSON.stringify(next && { ...next, testUntilUtc }));
    prefs.set(CHECKED, String(now));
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
      try {
        await lookUpAccount();
        const since = nowUtc() - Number(prefs.get(CHECKED) ?? 0);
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
        prefs.set(RECORD, 'null');
        prefs.set(CHECKED, '0');
        link = { account: null };
        changed();
        return { ok: true };
      },
      cancel: () => {
        void account.cancel();
      },
    },
  };
}
