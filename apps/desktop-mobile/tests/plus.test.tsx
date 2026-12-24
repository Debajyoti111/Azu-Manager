// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FREE_LIMITS, parseCivilDate, unwrap, type PlusOwned } from '@azu/core';
import { browserAccounts, createPlus, memoryPrefs, type PlusStore } from '@azu/app-shell';
import { AccountGate, AzuApp, type PlusBought, type PlusOffer } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-09T09:00:00Z');
const euros: PlusOffer[] = [
  { plan: 'monthly', price: '3,49 €', micros: 3_490_000, currency: 'EUR', renews: true },
  { plan: 'quarterly', price: '6,99 €', micros: 6_990_000, currency: 'EUR', renews: true },
  { plan: 'lifetime', price: '22,99 €', micros: 22_990_000, currency: 'EUR', renews: false },
];

function shop(over: Partial<PlusStore> = {}) {
  const has: { owned: PlusOwned | null; pending: boolean; down: boolean } = {
    owned: null,
    pending: false,
    down: false,
  };
  const calls: string[] = [];
  const store: PlusStore = {
    offers: () => Promise.resolve(euros),
    owned: () =>
      has.down
        ? Promise.reject(Object.assign(new Error('x'), { code: 'offline' }))
        : Promise.resolve({ owned: has.owned, pending: has.pending }),
    buy: (plan) => {
      calls.push(plan);
      has.owned = {
        lifetime: plan === 'lifetime',
        subscription: plan === 'lifetime' ? null : { renews: true },
      };
      return Promise.resolve<PlusBought>('bought');
    },
    manage: () => Promise.resolve(void calls.push('manage')),
    redeem: (code) => Promise.resolve(void calls.push(`code:${code}`)),
    ...over,
  };
  return { store, has, calls };
}

const project = (title: string) => ({
  title,
  dates: { start: unwrap(parseCivilDate('2026-12-09')), end: null },
});

describe('Questline Plus', () => {
  it('limits nothing in a build that does not sell it', async () => {
    const { store } = shop();
    const plus = createPlus({
      store: { ...store, owned: () => Promise.reject(new Error('the store was asked')) },
      selling: false,
      prefs: memoryPrefs(),
      nowUtc: () => NOW,
    });
    await plus.refresh();
    const { api } = await testApi(NOW, { plus });
    for (let i = 0; i < 7; i++)
      expect((await api.createProject(project(`P${String(i)}`))).ok).toBe(true);
    expect(plus.view().selling).toBe(false);
  });

  it('stops the sixth project and the second diary, then opens up when bought', async () => {
    const { store } = shop();
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => NOW });
    const { api } = await testApi(NOW, { plus });
    const made = [];
    for (let i = 0; i < 5; i++)
      made.push(unwrap(await api.createProject(project(`P${String(i)}`))));
    expect(await api.createProject(project('P5'))).toMatchObject({
      ok: false,
      error: { kind: 'plus_needed', what: 'projects' },
    });
    const diary = unwrap(await api.saveNote({ title: 'Days', kind: 'diary' }));
    expect((await api.saveNote({ title: 'Dreams', kind: 'diary' })).ok).toBe(false);
    // Writing in the diary, plain notes and restoring are never refused.
    expect((await api.saveNote({ title: 'My days' }, diary.id)).ok).toBe(true);
    expect((await api.saveNote({ title: 'A note' })).ok).toBe(true);
    const first = made[0];
    if (!first) throw new Error('no project');
    await api.remove({ type: 'project', id: first.id });
    unwrap(await api.createProject(project('P5')));
    expect((await api.restore({ type: 'project', id: first.id })).ok).toBe(true);
    expect(await api.projects()).toHaveLength(6);

    expect(await plus.buy('monthly')).toEqual({ ok: true, value: 'bought' });
    expect((await api.createProject(project('P7'))).ok).toBe(true);
    expect((await api.saveNote({ title: 'Dreams', kind: 'diary' })).ok).toBe(true);
  });

  it('holds 20 MB of files, 14 weeks of activity and one style until Plus', async () => {
    const { store } = shop();
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => NOW });
    const { api } = await testApi(NOW, { plus });
    const p = unwrap(await api.createProject(project('P')));
    const add = (mb: number) =>
      api.addFile(
        { projectId: p.id, role: 'file' },
        { name: 'a.bin', mime: 'application/zip', bytes: new Uint8Array(mb * 1024 * 1024) },
      );
    unwrap(await add(10));
    unwrap(await add(10));
    expect(await add(1)).toMatchObject({
      ok: false,
      error: { kind: 'plus_needed', what: 'fileBytes', limit: FREE_LIMITS.fileBytes },
    });
    // Too big for anyone: Plus is not offered.
    expect(await add(11)).toMatchObject({ ok: false, error: { kind: 'validation' } });
    expect(await api.xpHistory()).toHaveLength(98);
    expect(await api.updateProfile({ style: 'minimal' })).toMatchObject({ code: 'plus_needed' });
    expect(api.profile().style).toBe('neon');

    await plus.buy('monthly');
    expect((await add(1)).ok).toBe(true);
    expect(await api.xpHistory()).toHaveLength(371);
    expect((await api.updateProfile({ style: 'minimal' })).ok).toBe(true);
  });

  it('keeps the style of someone whose Plus ended', async () => {
    const { store, has } = shop();
    let now = NOW;
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => now });
    await plus.buy('monthly');
    const { api } = await testApi(NOW, { plus });
    await api.updateProfile({ style: 'minimal' });
    has.owned = null;
    await plus.refresh();
    now += 8 * DAY;
    expect(plus.view().state.kind).toBe('free');
    expect((await api.updateProfile({ style: 'minimal', nickname: 'Neo' })).ok).toBe(true);
    expect((await api.updateProfile({ style: 'neon' })).ok).toBe(true);
    expect((await api.updateProfile({ style: 'minimal' })).ok).toBe(false);
  });

  it('asks for a style in set-up only when both can be picked', async () => {
    const accounts = browserAccounts(memoryPrefs(), {
      hasEarlierData: false,
      restart: () => undefined,
    });
    const open = () => undefined;
    const { unmount } = render(<AccountGate accounts={accounts} onOpen={open} />);
    expect(await screen.findByText('Pick a style')).toBeTruthy();
    unmount();
    render(<AccountGate accounts={accounts} allStyles={false} onOpen={open} />);
    expect(await screen.findByText('Who are you?')).toBeTruthy();
    expect(screen.queryByText('Pick a style')).toBeNull();
  });

  it('remembers Plus while Google Play is out of reach, and ends it after 7 days', async () => {
    const { store, has } = shop();
    const prefs = memoryPrefs();
    let now = NOW;
    const make = () => createPlus({ store, selling: true, prefs, nowUtc: () => now });
    await make().buy('monthly');
    has.down = true;
    now += 5 * DAY;
    const later = make();
    await later.refresh();
    expect(later.view().state.kind).toBe('plus');
    expect(await later.restore()).toMatchObject({ ok: false, code: 'offline' });

    has.down = false;
    has.owned = null;
    await later.refresh();
    expect(later.view()).toMatchObject({ state: { kind: 'grace' }, limits: { cloudSync: true } });
    now += 7 * DAY;
    expect(later.view()).toMatchObject({ state: { kind: 'free' }, limits: { cloudSync: false } });
  });

  it('does not turn on for a payment that is still pending or a broken record', async () => {
    const { store, has } = shop({ buy: () => Promise.resolve('pending') });
    has.pending = true;
    const plus = createPlus({
      store,
      selling: true,
      prefs: memoryPrefs({ 'azu.plus': '{"owned":{"lifetime":true},"confirmedUtc":"soon"}' }),
      nowUtc: () => NOW,
    });
    expect(plus.view().state.kind).toBe('free');
    await plus.buy('lifetime');
    expect(plus.view()).toMatchObject({ state: { kind: 'free' }, pending: true });
  });

  it('keeps pretended purchases out of the app that sells Plus', async () => {
    const { store } = shop();
    const prefs = memoryPrefs();
    const beta = createPlus({ store, selling: false, prefs, nowUtc: () => NOW });
    beta.tryOut?.set(true);
    expect(beta.view().limits.projects).toBe(5);
    await beta.buy('lifetime');
    expect(beta.view()).toMatchObject({ state: { kind: 'plus' }, pretend: true });
    const real = createPlus({ store, selling: true, prefs, nowUtc: () => NOW });
    expect(real.view().state.kind).toBe('free');
    expect(real.tryOut).toBeUndefined();
  });

  it('goes from the full project list to the Plus screen, sells, and lets the person go on', async () => {
    const { store, calls } = shop();
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => NOW });
    const { api } = await testApi(NOW, { plus });
    for (let i = 0; i < 5; i++) unwrap(await api.createProject(project(`P${String(i)}`)));
    render(<AzuApp api={api} appVersion="test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add project' }));
    expect(await screen.findByText('All 5 free projects are in use')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See Questline Plus' }));
    // The store's own prices, and what is paid when, before the button is pressed.
    expect(await screen.findByRole('button', { name: 'Get Plus for 6,99 €' })).toBeTruthy();
    expect(screen.getByText('Save 33%')).toBeTruthy();
    expect(screen.getByText(/6,99 € every 3 months until you cancel/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Lifetime/ }));
    expect(screen.getByText('One payment. No subscription.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Get Plus for 22,99 €' }));
    expect(await screen.findByText('Welcome to Plus')).toBeTruthy();
    expect(calls).toEqual(['lifetime']);
    // Nothing left to sell, and the sheet below now makes a project.
    await waitFor(() => {
      expect(screen.queryByRole('radio')).toBeNull();
    });
    expect(screen.getByText('Create project')).toBeTruthy();
  });

  it('tells a lifetime owner about a plan that still renews', async () => {
    const { store, has, calls } = shop();
    has.owned = { lifetime: true, subscription: { renews: true } };
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => NOW });
    await plus.refresh();
    const { api } = await testApi(NOW, { plus });
    render(<AzuApp api={api} appVersion="test" />);
    fireEvent.click(
      await screen
        .findByRole('button', { name: /Profile: / })
        .catch(() => screen.getByRole('button', { name: /profiles and settings/ })),
    );
    const settings = screen.queryAllByRole('menuitem', { name: /setting/i })[0];
    if (settings) fireEvent.click(settings);
    fireEvent.click(await screen.findByRole('button', { name: /Questline Plus/ }));
    expect(await screen.findByText(/Your earlier plan still renews/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Manage in Google Play' }));
    expect(calls).toEqual(['manage']);
  });
});
