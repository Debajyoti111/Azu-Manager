// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createTips, memoryPrefs } from '@azu/app-shell';
import { AzuApp, type AzuApi, type Tip, type TipWay } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-09T09:00:00Z');
const PAGE: TipWay = { kind: 'page' };
const ON_SALE: readonly Tip[] = [
  { id: 'questline_tip_1', price: '₹89.00' },
  { id: 'questline_tip_5', price: '₹449.00' },
];
/** The app was first opened two days ago. */
const EARLIER = { 'azu.tip': JSON.stringify({ since: NOW - 2 * DAY, last: null, tipped: false }) };

function shop(sale: readonly Tip[], outcome: 'given' | 'pending' | 'cancelled' = 'given') {
  const calls: string[] = [];
  const way: TipWay = {
    kind: 'store',
    list: () => {
      calls.push('list');
      return Promise.resolve({ ok: true, value: sale });
    },
    give: (id) => {
      calls.push(id);
      return Promise.resolve({ ok: true, value: outcome });
    },
  };
  return { way, calls };
}

describe('the tip reminder', () => {
  const phone = () => {
    const prefs = memoryPrefs();
    let now = NOW;
    return {
      /** Opens the app `days` after the first time. */
      open: (days: number, way: TipWay = PAGE) => {
        now = NOW + days * DAY;
        return createTips(way, prefs, () => now);
      },
    };
  };

  it('waits a day, then comes at most once a month', () => {
    const { open } = phone();
    expect(open(0).reminder()).toBe(false);
    expect(open(0.9).reminder()).toBe(false);
    const shown = open(1.2);
    expect(shown.reminder()).toBe(true);
    // Still there after a look at another tab, gone once closed.
    expect(shown.reminder()).toBe(true);
    shown.dismissReminder();
    expect(shown.reminder()).toBe(false);
    expect(open(2).reminder()).toBe(false);
    expect(open(30).reminder()).toBe(false);
    expect(open(31.5).reminder()).toBe(true);
    // Left alone instead of closed, it does not come back the next day either.
    expect(open(32.5).reminder()).toBe(false);
  });

  it('never comes back after a tip', async () => {
    const said = phone();
    said.open(0);
    const page = said.open(2);
    expect(page.reminder()).toBe(true);
    page.tipped();
    expect(page.reminder()).toBe(false);
    expect(said.open(400).reminder()).toBe(false);

    for (const outcome of ['given', 'pending'] as const) {
      const paid = phone();
      const { way } = paid.open(0, shop(ON_SALE, outcome).way);
      if (way.kind === 'store') await way.give('questline_tip_1');
      expect(paid.open(400).reminder()).toBe(false);
    }
    const left = phone();
    const { way } = left.open(0, shop(ON_SALE, 'cancelled').way);
    if (way.kind === 'store') await way.give('questline_tip_1');
    expect(left.open(2).reminder()).toBe(true);
  });

  it('outlives a clock that was wrong and a record that is broken', () => {
    let now = NOW + 900 * DAY;
    const prefs = memoryPrefs();
    createTips(PAGE, prefs, () => now);
    now = NOW;
    expect(createTips(PAGE, prefs, () => now).reminder()).toBe(false);
    const broken = memoryPrefs({ 'azu.tip': '{"since":"soon"' });
    expect(createTips(PAGE, broken, () => now).reminder()).toBe(false);
  });
});

async function show(tips: TipWay, prefs: Record<string, string> = {}) {
  const { api } = await testApi(NOW, { tips, prefs });
  const links: string[] = [];
  const shown: AzuApi = {
    ...api,
    openLink: (url) => {
      links.push(url);
      return Promise.resolve({ ok: true });
    },
  };
  render(<AzuApp api={shown} appVersion="test" />);
  await screen.findByRole('heading', { name: /Wed 9 Dec/ });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { api, links };
}

const reminder = () => screen.queryByRole('region', { name: 'Leave a tip' });

describe('leaving a tip', () => {
  it('is one tap from Today, and opens the website in a downloaded app', async () => {
    const { links } = await show(PAGE);
    expect(reminder()).toBeNull();
    const [button] = screen.getAllByRole('button', { name: 'Leave a tip' });
    if (!button) throw new Error('no tip button');
    fireEvent.click(button);
    const sheet = within(await screen.findByRole('dialog', { name: 'Enjoying Questline?' }));
    expect(sheet.getByText(/feeding my AI tokens/)).toBeTruthy();
    fireEvent.click(sheet.getByRole('button', { name: 'Leave a tip' }));
    expect(links).toEqual(['https://questline.azublazestudios.com/#tip']);
  });

  it('sells the tips of Google Play at its own prices, with no way out of it', async () => {
    const { way, calls } = shop(ON_SALE);
    const { links } = await show(way);
    const [button] = screen.getAllByRole('button', { name: 'Leave a tip' });
    if (!button) throw new Error('no tip button');
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'Tip ₹449.00' }));
    expect(await screen.findByText('Thank you! The tokens are fed.')).toBeTruthy();
    // Every place that shows a tip shares one question to the store.
    expect(calls).toEqual(['list', 'questline_tip_5']);
    expect(links).toEqual([]);
  });

  it('is not offered while Google Play has no tips on sale', async () => {
    await show(shop([]).way, EARLIER);
    expect(screen.queryByRole('button', { name: 'Leave a tip' })).toBeNull();
    expect(reminder()).toBeNull();
  });

  it('is asked for on Today, where "I already did" ends it', async () => {
    const { api } = await show(PAGE, EARLIER);
    const card = reminder();
    if (!card) throw new Error('no reminder');
    fireEvent.click(within(card).getByRole('button', { name: 'I already did' }));
    expect(reminder()).toBeNull();
    expect(api.tips?.reminder()).toBe(false);
  });

  it('opens legal pages without links to the tip box in the Google Play version', async () => {
    for (const [way, url] of [
      [shop(ON_SALE).way, 'https://questline.azublazestudios.com/privacy.html?from=play'],
      [PAGE, 'https://questline.azublazestudios.com/privacy.html'],
    ] as const) {
      const { links } = await show(way);
      const [menu] = screen.getAllByRole('button', { name: /profiles and settings/i });
      if (!menu) throw new Error('no menu');
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
      fireEvent.click(await screen.findByRole('button', { name: /privacy/i }));
      expect(links).toEqual([url]);
      cleanup();
    }
  });
});
