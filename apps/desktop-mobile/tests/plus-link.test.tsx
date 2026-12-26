// @vitest-environment jsdom
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { parseCivilDate, PLUS_LIMITS, unwrap } from '@azu/core';
import {
  createPlus,
  createPlusFromPhone,
  memoryPrefs,
  type CloudWire,
  type Plus,
  type PlusAccount,
  type PlusStore,
} from '@azu/app-shell';
import { AzuApp } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.parse('2026-12-09T09:00:00Z');

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const licenseKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

function receipt(over: Record<string, unknown> = {}, key = keys.privateKey): string {
  const data = JSON.stringify({
    packageName: 'com.azublaze.questline',
    productId: 'questline_plus_lifetime',
    purchaseState: 0,
    purchaseToken: 'token',
    ...over,
  });
  return JSON.stringify({
    data,
    signature: sign('sha1', Buffer.from(data), key).toString('base64'),
  });
}

type Box = { play: string | null; test: string | null };

/** Google accounts by address, as every device sees them. */
function google() {
  const boxes = new Map<string, Box>();
  const box = (who: string): Box => {
    const b = boxes.get(who) ?? { play: null, test: null };
    boxes.set(who, b);
    return b;
  };
  const net = { down: false };
  const device = (picks: string) => {
    const state = { picks, signedIn: null as string | null, reads: 0 };
    const reach = () => {
      if (net.down) throw Object.assign(new Error('x'), { code: 'offline' });
      if (state.signedIn === null) throw Object.assign(new Error('x'), { code: 'unauthorized' });
      return box(state.signedIn);
    };
    const put = (test: boolean, text: string | null) => {
      reach()[test ? 'test' : 'play'] = text;
    };
    const account: PlusAccount = {
      status: () => Promise.resolve({ available: true, account: state.signedIn }),
      connect: async (test, text) => {
        const before = state.signedIn;
        state.signedIn = state.picks;
        if (text !== null) put(test, text);
        if (text !== null && before !== null && before !== state.picks)
          box(before)[test ? 'test' : 'play'] = null;
        return Promise.resolve({ ...reach() });
      },
      // eslint-disable-next-line @typescript-eslint/require-await -- a thrown error must reject
      read: async () => {
        state.reads++;
        return { ...reach() };
      },
      // eslint-disable-next-line @typescript-eslint/require-await -- as above
      write: async (test, text) => {
        put(test, text);
      },
      forget: () => Promise.resolve(void (state.signedIn = null)),
      cancel: () => Promise.resolve(),
    };
    return { account, state };
  };
  return { box, net, device };
}

/** `website`: the free Windows app, which has no licence key. */
function world({ website = false, picks = 'me@example.com' } = {}) {
  const clock = { now: START };
  const g = google();
  const nowUtc = () => clock.now;
  const pcDevice = g.device(picks);
  const pc = createPlusFromPhone({
    account: pcDevice.account,
    licenseKey: website ? '' : licenseKey,
    prefs: memoryPrefs(),
    nowUtc,
  });
  const phone = (selling: boolean, store: Partial<PlusStore> = {}) => {
    const device = g.device('me@example.com');
    const has = { receipt: null as string | null };
    const plus = createPlus({
      store: {
        price: () => Promise.resolve({ full: '$9.99', levelReward: null }),
        owned: () =>
          Promise.resolve({
            owned: has.receipt !== null,
            pending: false,
            ...(has.receipt === null ? {} : { receipt: has.receipt }),
          }),
        buy: () => Promise.resolve('bought'),
        redeem: () => Promise.resolve(),
        ...store,
      },
      selling,
      account: device.account,
      prefs: memoryPrefs(),
      nowUtc,
    });
    return { plus, has, device };
  };
  return { clock, g, pc, pcDevice, phone };
}

const linkOf = (plus: Plus) => {
  if (!plus.link) throw new Error('no link');
  return plus.link;
};
const kind = (plus: Plus) => plus.view().state.kind;

describe('Plus from the phone to Windows', () => {
  it('turns on with the same Google account, and stays on offline', async () => {
    const { clock, g, pc, phone } = world();
    const { plus, has } = phone(true);
    expect(await linkOf(pc).connect()).toEqual({ ok: true, value: false });
    expect(kind(pc)).toBe('free');

    has.receipt = receipt();
    await plus.refresh();
    // Nothing leaves the phone until its owner chooses an account.
    expect(g.box('me@example.com').play).toBeNull();
    expect(await linkOf(plus).connect()).toEqual({ ok: true, value: true });
    expect(await linkOf(pc).again()).toEqual({ ok: true, value: true });
    expect(pc.view()).toMatchObject({
      state: { kind: 'plus' },
      limits: { agentAccess: true },
      link: { account: 'me@example.com' },
    });

    g.net.down = true;
    clock.now += 40 * DAY;
    await pc.refresh();
    expect(kind(pc)).toBe('plus');
    expect(await linkOf(pc).again()).toMatchObject({ ok: false, code: 'offline' });
    expect(kind(pc)).toBe('plus');
  });

  it('finds nothing in another Google account', async () => {
    const { pc, phone } = world({ picks: 'other@example.com' });
    const { plus, has } = phone(true);
    has.receipt = receipt();
    await plus.refresh();
    await linkOf(plus).connect();
    expect(await linkOf(pc).connect()).toEqual({ ok: true, value: false });
    expect(kind(pc)).toBe('free');
  });

  it('takes only what Google signed for Questline Plus', async () => {
    const { g, pc } = world();
    const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const good = JSON.parse(receipt()) as { data: string; signature: string };
    const bad = [
      receipt({}, stranger),
      receipt({ packageName: 'com.example.other' }),
      receipt({ productId: 'something_else' }),
      receipt({ purchaseState: 4 }),
      JSON.stringify({ ...good, data: good.data.replace('token', 'other') }),
      JSON.stringify({ data: good.data }),
      JSON.stringify({ test: true }),
      '{"data":1,"signature":"%%"}',
      'null',
      'nonsense',
    ];
    await linkOf(pc).connect();
    for (const text of bad) {
      g.box('me@example.com').play = text;
      expect(await linkOf(pc).again(), text).toEqual({ ok: true, value: false });
      expect(kind(pc), text).toBe('free');
    }
    g.box('me@example.com').play = JSON.stringify(good);
    expect(await linkOf(pc).again()).toEqual({ ok: true, value: true });
  });

  it('ends 7 days after a refund, and at once after signing out', async () => {
    const { clock, g, pc, pcDevice, phone } = world();
    const { plus, has } = phone(true);
    has.receipt = receipt();
    await plus.refresh();
    await linkOf(plus).connect();
    await linkOf(pc).connect();

    has.receipt = null;
    await plus.refresh();
    await waitFor(() => {
      expect(g.box('me@example.com').play).toBeNull();
    });
    // The PC looks a few times a day, not at every return to the app.
    await pc.refresh();
    expect(pcDevice.state.reads).toBe(0);
    clock.now += 6 * HOUR;
    await pc.refresh();
    expect(pc.view()).toMatchObject({
      state: { kind: 'grace' },
      limits: { agentAccess: true },
    });
    clock.now += 7 * DAY;
    expect(kind(pc)).toBe('free');

    has.receipt = receipt();
    await plus.refresh();
    await waitFor(() => {
      expect(g.box('me@example.com').play).not.toBeNull();
    });
    await linkOf(pc).again();
    expect(kind(pc)).toBe('plus');
    expect(await linkOf(pc).disconnect()).toEqual({ ok: true });
    expect(pc.view()).toMatchObject({ state: { kind: 'free' }, link: { account: null } });
    // Another PC with the same account keeps Plus.
    expect(g.box('me@example.com').play).not.toBeNull();
  });

  it('sends the receipt again later when the phone was offline', async () => {
    const { g, phone } = world();
    const { plus, has } = phone(true);
    has.receipt = receipt();
    await linkOf(plus).connect();
    g.net.down = true;
    has.receipt = null;
    await plus.refresh();
    expect(g.box('me@example.com').play).not.toBeNull();
    g.net.down = false;
    await plus.refresh();
    await waitFor(() => {
      expect(g.box('me@example.com').play).toBeNull();
    });
  });

  it('moves with the phone to another account, and leaves when stopped there', async () => {
    const { g, phone } = world();
    const { plus, has, device } = phone(true);
    has.receipt = receipt();
    await linkOf(plus).connect();
    device.state.picks = 'new@example.com';
    await linkOf(plus).connect();
    expect(g.box('me@example.com').play).toBeNull();
    expect(g.box('new@example.com').play).toBe(has.receipt);
    await linkOf(plus).disconnect();
    expect(g.box('new@example.com').play).toBeNull();
    expect(plus.view().link).toEqual({ account: null });
  });
});

describe('Windows from the website', () => {
  it('has everything, asks for nothing and never signs in by itself', async () => {
    const { pc, pcDevice } = world({ website: true });
    pcDevice.state.signedIn = 'me@example.com';
    await pc.refresh();
    expect(pcDevice.state.reads).toBe(0);
    expect(pc.view()).toMatchObject({ selling: false, limits: PLUS_LIMITS });
    const { api } = await testApi(START, { plus: pc });
    for (let i = 0; i < 7; i++) {
      const dates = { start: unwrap(parseCivilDate('2026-12-09')), end: null };
      expect((await api.createProject({ title: `P${String(i)}`, dates })).ok).toBe(true);
    }
  });
});

describe('Online sync without Plus', () => {
  /** Only looks and signing out are allowed; every other call is written down. */
  function storage(state: 'disconnected' | 'ready') {
    const calls: string[] = [];
    const wire = new Proxy({} as CloudWire, {
      get: (_, name: string) => () => {
        if (name === 'status')
          return Promise.resolve({ state, account: 'me@example.com', deviceId: 'd1' });
        calls.push(name);
        return Promise.reject(new Error(name));
      },
    });
    return { wire, calls };
  }
  const supabase = { provider: 'supabase', url: 'https://x.supabase.co', key: 'k' } as never;
  const settings = async (api: Awaited<ReturnType<typeof testApi>>['api']) => {
    render(<AzuApp api={api} appVersion="test" />);
    const [menu] = await screen.findAllByRole('button', { name: /profiles and settings/i });
    if (!menu) throw new Error('no menu');
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
  };

  it.each(['Windows', 'Android', 'Windows preview', 'Android preview'])(
    'cannot be connected on %s, and Plus needs no sync',
    async (where) => {
      const { pc, phone, pcDevice } = world({ website: where === 'Windows preview' });
      const plus = where.startsWith('Windows') ? pc : phone(where === 'Android').plus;
      plus.tryOut?.set(true);
      await plus.refresh();
      const { wire, calls } = storage('disconnected');
      const { api } = await testApi(START, { plus, cloud: wire });
      const cloud = api.cloud;
      if (!cloud) throw new Error('no cloud');
      api.setDeveloperOptions(true);
      for (const refused of [
        await cloud.connect(),
        await cloud.connectProject(supabase, 'me@example.com', 'x', false),
        await cloud.sendCode(supabase, 'me@example.com'),
        await cloud.finish('merge'),
        await cloud.unlock('code'),
      ])
        expect(refused).toMatchObject({ ok: false, code: 'plus_needed' });
      expect((await cloud.syncNow()).ok).toBe(false);
      await settings(api);
      expect(await screen.findByText('Online sync comes with Plus')).toBeTruthy();
      expect(
        screen.getByText('Syncing with your own storage comes with Questline Plus.'),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Connect|Supabase|Firebase/ })).toBeNull();
      if (where.startsWith('Windows')) {
        await linkOf(pc).connect();
        expect(pcDevice.state.signedIn).toBe('me@example.com');
      }
      expect(calls).toEqual([]);
    },
  );

  it('pauses on Windows for someone already connected, and can be disconnected', async () => {
    const { pc } = world();
    const { wire, calls } = storage('ready');
    const { api } = await testApi(START, { plus: pc, cloud: wire });
    await settings(api);
    expect(await screen.findByText('Online sync is paused')).toBeTruthy();
    await api.cloud?.check();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }),
    );
    await waitFor(() => {
      expect(calls).toEqual(['disconnect']);
    });
  });
});

describe('A pretend purchase', () => {
  async function pretend(website: boolean) {
    const w = world({ website });
    const { plus } = w.phone(false);
    plus.tryOut?.set(true);
    await plus.refresh();
    expect(await linkOf(plus).connect()).toEqual({ ok: true, value: false });
    await plus.buy(false);
    expect(await linkOf(plus).connect()).toEqual({ ok: true, value: true });
    expect(w.g.box('me@example.com').play).toBeNull();
    return { ...w, plus };
  }

  it('takes Plus to the Experimental build for Windows while it previews the paid version', async () => {
    const { clock, g, pc, plus } = await pretend(true);
    pc.tryOut?.set(true);
    expect(pc.view()).toMatchObject({ state: { kind: 'free' }, limits: { agentAccess: false } });
    expect(await linkOf(pc).connect()).toEqual({ ok: true, value: true });
    expect(pc.view()).toMatchObject({
      state: { kind: 'plus' },
      pretend: true,
      limits: { agentAccess: true },
    });
    pc.tryOut?.become('ended');
    await pc.refresh();
    expect(kind(pc)).toBe('grace');

    // Refunded on the phone, so gone from the account.
    await linkOf(pc).again();
    expect(kind(pc)).toBe('plus');
    plus.tryOut?.become('ended');
    await waitFor(() => {
      expect(g.box('me@example.com').test).toBeNull();
    });
    clock.now += 6 * HOUR;
    await pc.refresh();
    expect(kind(pc)).toBe('grace');
  });

  it('is worth nothing in a store version, also after the Experimental build was used', async () => {
    const { pc, pcDevice, g } = await pretend(false);
    expect(await linkOf(pc).connect()).toEqual({ ok: true, value: false });
    expect(kind(pc)).toBe('free');
    expect(pc.tryOut).toBeUndefined();

    const prefs = memoryPrefs();
    const windows = (key: string) =>
      createPlusFromPhone({
        account: pcDevice.account,
        licenseKey: key,
        prefs,
        nowUtc: () => START,
      });
    const free = windows('');
    free.tryOut?.set(true);
    await linkOf(free).connect();
    expect(kind(free)).toBe('plus');
    // What beta 17 kept after a pretend purchase.
    prefs.set('azu.plus.pc', JSON.stringify({ endedUtc: null, testUntilUtc: START + DAY }));
    g.net.down = true;
    const store = windows(licenseKey);
    await store.refresh();
    expect(store.view()).toMatchObject({ selling: true, state: { kind: 'free' } });
  });

  it('never turns Plus on in the app that sells it', async () => {
    const { g, phone } = await pretend(true);
    const { plus } = phone(true);
    await linkOf(plus).connect();
    await plus.refresh();
    expect(g.box('me@example.com').test).not.toBeNull();
    expect(kind(plus)).toBe('free');
  });

  it('leaves the account when the preview is turned off', async () => {
    const { g, plus } = await pretend(true);
    plus.tryOut?.set(false);
    await waitFor(() => {
      expect(g.box('me@example.com').test).toBeNull();
    });
  });

  it('goes from the phone screen to the Windows screen', async () => {
    const { g, pc, phone } = world({ website: true });
    const { plus } = phone(false);
    plus.tryOut?.set(true);
    await plus.refresh();
    const show = async (which: Plus) => {
      const { api } = await testApi(START, { plus: which });
      render(<AzuApp api={api} appVersion="test" />);
      const [menu] = await screen.findAllByRole('button', { name: /profiles and settings/i });
      if (!menu) throw new Error('no menu');
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
    };

    await show(plus);
    expect(screen.queryByRole('region', { name: 'Use Plus on Windows' })).toBeNull();
    await plus.buy(false);
    const send = within(await screen.findByRole('region', { name: 'Use Plus on Windows' }));
    expect(
      send.getByText(/^Test only: this pretend purchase works in the Experimental build/),
    ).toBeTruthy();
    fireEvent.click(send.getByRole('button', { name: 'Choose Google account' }));
    expect(await send.findByText(/sign in with me@example.com/)).toBeTruthy();
    expect(g.box('me@example.com').test).not.toBeNull();
    cleanup();

    await pc.refresh();
    await show(pc);
    expect(screen.queryByRole('region', { name: 'Already have Plus?' })).toBeNull();
    fireEvent.click(await screen.findByRole('switch', { name: /Preview the paid version/ }));
    const ask = within(await screen.findByRole('region', { name: 'Already have Plus?' }));
    fireEvent.click(ask.getByRole('button', { name: 'Sign in with Google' }));
    expect(await ask.findByText(/^Test only: this is a pretend purchase/)).toBeTruthy();
    expect(screen.getByText('On for a test, with a pretend purchase')).toBeTruthy();
    fireEvent.click(ask.getByRole('button', { name: 'Sign out' }));
    expect(await ask.findByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
    expect(kind(pc)).toBe('free');
  });
});
