// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FREE_LIMITS, parseCivilDate, unwrap } from '@azu/core';
import { browserAccounts, createPlus, memoryPrefs, type PlusStore } from '@azu/app-shell';
import { AccountGate, AzuApp, type PlusBought } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-09T09:00:00Z');
function shop(over: Partial<PlusStore> = {}) {
  const has = { owned: false, pending: false, down: false };
  const calls: string[] = [];
  const store: PlusStore = {
    price: () => Promise.resolve('10,99 €'),
    owned: () =>
      has.down
        ? Promise.reject(Object.assign(new Error('x'), { code: 'offline' }))
        : Promise.resolve({ owned: has.owned, pending: has.pending }),
    buy: () => {
      calls.push('buy');
      has.owned = true;
      return Promise.resolve<PlusBought>('bought');
    },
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

    expect(await plus.buy()).toEqual({ ok: true, value: 'bought' });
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

    await plus.buy();
    expect((await add(1)).ok).toBe(true);
    expect(await api.xpHistory()).toHaveLength(371);
    expect((await api.updateProfile({ style: 'minimal' })).ok).toBe(true);
  });

  it('keeps the style of someone whose Plus ended', async () => {
    const { store, has } = shop();
    let now = NOW;
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => now });
    await plus.buy();
    const { api } = await testApi(NOW, { plus });
    await api.updateProfile({ style: 'minimal' });
    has.owned = false;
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

  it('remembers Plus while Google Play is out of reach, and ends it 7 days after a refund', async () => {
    const { store, has } = shop();
    const prefs = memoryPrefs();
    let now = NOW;
    const make = () => createPlus({ store, selling: true, prefs, nowUtc: () => now });
    await make().buy();
    has.down = true;
    now += 5 * DAY;
    const later = make();
    await later.refresh();
    expect(later.view().state.kind).toBe('plus');
    expect(await later.restore()).toMatchObject({ ok: false, code: 'offline' });

    has.down = false;
    has.owned = false;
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
      prefs: memoryPrefs({ 'azu.plus': '{"owned":{"lifetime":true},"endedUtc":"soon"}' }),
      nowUtc: () => NOW,
    });
    expect(plus.view().state.kind).toBe('free');
    await plus.buy();
    expect(plus.view()).toMatchObject({ state: { kind: 'free' }, pending: true });
  });

  it('keeps pretended purchases out of the app that sells Plus', async () => {
    const { store } = shop();
    const prefs = memoryPrefs();
    const beta = createPlus({ store, selling: false, prefs, nowUtc: () => NOW });
    beta.tryOut?.set(true);
    expect(beta.view().limits.projects).toBe(5);
    await beta.buy();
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
    // The store's own price, and that it is paid once, before the button is pressed.
    const buy = await screen.findByRole('button', { name: 'Get Plus for 10,99 €' });
    expect(screen.getByText('One payment. No subscription.')).toBeTruthy();
    fireEvent.click(buy);
    expect(await screen.findByText('Welcome to Plus')).toBeTruthy();
    expect(calls).toEqual(['buy']);
    // Nothing left to sell, and the sheet below now makes a project.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Get Plus/ })).toBeNull();
    });
    expect(screen.getByText('Create project')).toBeTruthy();
  });

  it.each([
    ['a running plan', { renews: true }, null, 'plus'],
    ['a plan that ended long ago', { renews: false }, NOW - 8 * DAY, 'free'],
  ])('reads what beta 14 stored for %s', async (_, subscription, endedUtc, kind) => {
    const record = JSON.stringify({
      owned: { lifetime: false, subscription },
      confirmedUtc: NOW - 60 * DAY,
      endedUtc,
    });
    const prefs = memoryPrefs({ 'azu.plus.try': '1', 'azu.plus.try.record': record });
    const { store } = shop();
    const plus = createPlus({ store, selling: false, prefs, nowUtc: () => NOW });
    await plus.refresh();
    expect(plus.view().state.kind).toBe(kind);
    expect(await plus.price()).toEqual({ ok: true, value: '$9.99' });
    expect(await plus.buy()).toEqual({ ok: true, value: 'bought' });
    expect(plus.view().state).toEqual({ kind: 'plus' });
  });
});
