// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FREE_LIMITS, parseCivilDate, unwrap, xpForLevel } from '@azu/core';
import {
  browserAccounts,
  createPlus,
  limitProfiles,
  memoryPrefs,
  plusToCome,
  runSyncSession,
  type AgentNative,
  type LanWire,
  type Plus,
  type PlusStore,
} from '@azu/app-shell';
import { AccountGate, AzuApp, type AccountsApi, type PlusBought } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-09T09:00:00Z');
function shop(over: Partial<PlusStore> = {}) {
  const has = { owned: false, pending: false, down: false };
  const calls: string[] = [];
  const store: PlusStore = {
    price: () => Promise.resolve({ full: '10,99 €', levelReward: '7,69 €' }),
    owned: () =>
      has.down
        ? Promise.reject(Object.assign(new Error('x'), { code: 'offline' }))
        : Promise.resolve({ owned: has.owned, pending: has.pending }),
    buy: (levelReward) => {
      calls.push(levelReward ? 'buy with the level reward' : 'buy');
      has.owned = true;
      return Promise.resolve<PlusBought>('bought');
    },
    redeem: (code) => Promise.resolve(void calls.push(`code:${code}`)),
    ...over,
  };
  return { store, has, calls };
}

/** Two ends of a Wi-Fi channel that only merges. */
function channel(): readonly [LanWire, LanWire] {
  const queues: [string[], string[]] = [[], []];
  const waiting: [((m: string) => void) | null, ((m: string) => void) | null] = [null, null];
  const end = (me: 0 | 1): LanWire => {
    const other = me === 0 ? 1 : 0;
    return {
      approve: () => Promise.resolve(),
      send(m) {
        const waiter = waiting[other];
        waiting[other] = null;
        if (waiter) waiter(m);
        else queues[other].push(m);
        return Promise.resolve();
      },
      recv() {
        const m = queues[me].shift();
        return m === undefined
          ? new Promise((resolve) => (waiting[me] = resolve))
          : Promise.resolve(m);
      },
      sendCopy: () => Promise.reject(new Error('no copy in a merge')),
      receiveCopy: () => Promise.reject(new Error('no copy in a merge')),
    };
  };
  return [end(0), end(1)];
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

  it('stops the third project and the second diary, then opens up when bought', async () => {
    const { store } = shop();
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => NOW });
    const { api } = await testApi(NOW, { plus });
    const made = [];
    for (let i = 0; i < 2; i++)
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
    expect(await api.projects()).toHaveLength(3);

    expect(await plus.buy(false)).toEqual({ ok: true, value: 'bought' });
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

    await plus.buy(false);
    expect((await add(1)).ok).toBe(true);
    expect(await api.xpHistory()).toHaveLength(371);
    expect((await api.updateProfile({ style: 'minimal' })).ok).toBe(true);
  });

  it('keeps the style of someone whose Plus ended', async () => {
    const { store, has } = shop();
    let now = NOW;
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => now });
    await plus.buy(false);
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
    await make().buy(false);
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
    await plus.buy(false);
    expect(plus.view()).toMatchObject({ state: { kind: 'free' }, pending: true });
  });

  it('keeps pretended purchases out of the app that sells Plus', async () => {
    const { store } = shop();
    const prefs = memoryPrefs();
    const beta = createPlus({ store, selling: false, prefs, nowUtc: () => NOW });
    beta.tryOut?.set(true);
    expect(beta.view().limits.projects).toBe(2);
    await beta.buy(false);
    expect(beta.view()).toMatchObject({ state: { kind: 'plus' }, pretend: true });
    const real = createPlus({ store, selling: true, prefs, nowUtc: () => NOW });
    expect(real.view().state.kind).toBe('free');
    expect(real.tryOut).toBeUndefined();
  });

  it('goes from the full project list to the Plus screen, sells, and lets the person go on', async () => {
    const { store, calls } = shop();
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => NOW });
    const { api } = await testApi(NOW, { plus });
    for (let i = 0; i < 2; i++) unwrap(await api.createProject(project(`P${String(i)}`)));
    render(<AzuApp api={api} appVersion="test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add project' }));
    expect(await screen.findByText('Both your projects are in use')).toBeTruthy();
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
    expect(await plus.price()).toEqual({
      ok: true,
      value: { full: '$9.99', levelReward: '$6.99' },
    });
    expect(await plus.buy(false)).toEqual({ ok: true, value: 'bought' });
    expect(plus.view().state).toEqual({ kind: 'plus' });
  });

  const seller = async (level: number, more = 0) => {
    const { store, has, calls } = shop();
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => NOW });
    const { api, raw, db } = await testApi(NOW, { plus });
    // Earned before the daily cap began, so one row stands for all of it.
    raw
      .prepare(
        `INSERT INTO xp_awards (source_key, event_type, award_date, xp, awarded_at_utc, hlc)
         VALUES ('task:x', 'task', '2026-12-01', ?, 0, '0')`,
      )
      .run(xpForLevel(level) + more);
    return { plus, api, db, has, calls };
  };

  it('has room for one more project and diary at level 10', async () => {
    const { api } = await seller(10);
    for (let i = 0; i < 3; i++) unwrap(await api.createProject(project(`P${String(i)}`)));
    expect((await api.createProject(project('P3'))).ok).toBe(false);
    for (const title of ['Days', 'Dreams']) unwrap(await api.saveNote({ title, kind: 'diary' }));
    expect((await api.saveNote({ title: 'Trips', kind: 'diary' })).ok).toBe(false);
  });

  it('takes in everything a device without limits sends over Wi-Fi', async () => {
    const pc = await testApi(NOW, { seed: 2 });
    const phone = await seller(1);
    for (let i = 0; i < 6; i++) unwrap(await pc.api.createProject(project(`PC ${String(i)}`)));
    for (const title of ['Days', 'Dreams', 'Trips'])
      unwrap(await pc.api.saveNote({ title, kind: 'diary' }));
    const own = unwrap(await phone.api.createProject(project('Phone')));

    const sync = async () => {
      const [a, b] = channel();
      const yes = () => Promise.resolve(true);
      await Promise.all([
        runSyncSession(a, phone.db, true, () => Promise.resolve('merge'), yes),
        runSyncSession(b, pc.db, false, () => Promise.reject(new Error('not asked')), yes),
      ]);
    };
    await sync();
    const projects = await phone.api.projects();
    expect(projects).toHaveLength(7);
    const diaries = (await phone.api.notes()).filter((n) => n.kind === 'diary');
    expect(diaries).toHaveLength(3);

    // Only adding stops. What arrived can be changed, and the change goes back.
    expect((await phone.api.createProject(project('One more'))).ok).toBe(false);
    expect((await phone.api.saveNote({ title: 'More', kind: 'diary' })).ok).toBe(false);
    const sent = projects.find((p) => p.project.id !== own.id);
    const diary = diaries[0];
    if (!sent || !diary) throw new Error('nothing arrived');
    unwrap(await phone.api.updateProject(sent.project.id, { title: 'Renamed' }));
    unwrap(await phone.api.saveNote({ title: 'Rewritten' }, diary.id));
    await sync();
    expect((await pc.api.projects()).map((p) => p.project.title)).toContain('Renamed');
    expect((await pc.api.notes()).map((n) => n.title)).toContain('Rewritten');
    expect(await pc.api.projects()).toHaveLength(7);
  });

  it('holds the free limits on Windows, but keeps what is there and syncs online', async () => {
    // Beta 15 had no limits on Windows.
    const { store } = shop();
    const beta15 = createPlus({ store, selling: false, prefs: memoryPrefs(), nowUtc: () => NOW });
    let app: Plus = beta15;
    const plus: Plus = { ...plusToCome(), view: () => app.view() };
    const { api } = await testApi(NOW, { plus });
    for (let i = 0; i < 6; i++) unwrap(await api.createProject(project(`P${String(i)}`)));
    for (const title of ['Days', 'Dreams']) unwrap(await api.saveNote({ title, kind: 'diary' }));
    const photo = { kind: 'image', dataUrl: 'data:image/png;base64,AAAA', frame: 'pulse' } as const;
    expect((await api.updateProfile({ avatar: photo, style: 'minimal' })).ok).toBe(true);

    app = plusToCome();
    expect(plus.view()).toMatchObject({ state: { kind: 'free' }, limits: { cloudSync: true } });
    const projects = await api.projects();
    expect(projects).toHaveLength(6);
    for (const p of projects)
      unwrap(await api.updateProject(p.project.id, { title: `${p.project.title} again` }));
    expect((await api.createProject(project('P6'))).ok).toBe(false);
    expect((await api.saveNote({ title: 'Trips', kind: 'diary' })).ok).toBe(false);
    expect((await api.updateProfile({ nickname: 'Neo' })).ok).toBe(true);
    expect(api.profile()).toMatchObject({ avatar: photo, style: 'minimal' });
    expect((await api.updateProfile({ avatar: { kind: 'preset', id: 'nova' } })).ok).toBe(false);
    expect(await plus.buy(false)).toMatchObject({ ok: false, code: 'not_on_sale' });
  });

  it('says on Windows that Plus is coming, and offers nothing to buy', async () => {
    const { api } = await testApi(NOW, { plus: plusToCome() });
    for (let i = 0; i < 2; i++) unwrap(await api.createProject(project(`P${String(i)}`)));
    render(<AzuApp api={api} appVersion="test" />);
    const soon = 'Plus benefits will be coming to Windows soon.';
    fireEvent.click(await screen.findByRole('button', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add project' }));
    expect(await screen.findByText('Both your projects are in use')).toBeTruthy();
    expect(screen.getByText(soon)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'See Questline Plus' })).toBeNull();
    cleanup();

    render(<AzuApp api={api} appVersion="test" />);
    const open = async (item: string) => {
      const [menu] = await screen.findAllByRole('button', { name: /profiles and settings/i });
      if (!menu) throw new Error('no menu');
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole('menuitem', { name: item }));
    };
    await open('Levels and rewards');
    expect(await screen.findByText('Rewards')).toBeTruthy();
    expect(screen.queryByText(/% off/)).toBeNull();
    cleanup();

    render(<AzuApp api={api} appVersion="test" />);
    await open('Settings');
    fireEvent.click(await screen.findByRole('button', { name: /^Questline Plus/ }));
    expect(await screen.findByText('Several profiles')).toBeTruthy();
    // On the Plus screen and on the profile's card behind it.
    expect(screen.getAllByText(soon)).toHaveLength(2);
    // Online sync is free there, so it is not listed as something Plus adds.
    expect(screen.queryByText('Online sync')).toBeNull();
    expect(screen.queryByRole('button', { name: /Get Plus|gift code|Restore/i })).toBeNull();
  });

  it('refuses assistants on Windows and keeps their connections', async () => {
    const native = {
      serve: vi.fn<AgentNative['serve']>(() => Promise.resolve()),
      revoke: vi.fn(),
      setEnabled: vi.fn(),
    } satisfies Partial<AgentNative>;
    const { api } = await testApi(NOW, {
      plus: plusToCome(),
      agents: native as unknown as AgentNative,
    });
    await vi.waitFor(() => {
      expect(native.serve).toHaveBeenCalled();
    });
    const run = native.serve.mock.calls[0]?.[0];
    expect(await run?.('create_project', { title: 'Garden' }, 'full')).toMatchObject({
      ok: false,
      code: 'plus_needed',
    });
    expect(await api.projects()).toHaveLength(0);
    expect(native.revoke).not.toHaveBeenCalled();
    expect(native.setEnabled).not.toHaveBeenCalled();
  });

  it('lets people wear what their level unlocked, and everything with Plus', async () => {
    const { api, plus } = await seller(8);
    const wear = async (avatar: Parameters<typeof api.updateProfile>[0]['avatar']) =>
      (await api.updateProfile({ ...(avatar ? { avatar } : {}) })).ok;
    const photo = { kind: 'image', dataUrl: 'data:image/png;base64,AAAA' } as const;
    expect(await wear({ kind: 'preset', id: 'bolt', frame: 'laurel' })).toBe(true);
    for (const locked of [
      { kind: 'preset', id: 'mika' },
      { kind: 'preset', id: 'nova' },
      { kind: 'preset', id: 'unheard-of' },
      { kind: 'preset', id: 'bolt', frame: 'thorns' },
      { kind: 'none', frame: 'aurora' },
      photo,
    ] as const)
      expect(await wear(locked)).toBe(false);
    expect(api.profile().avatar).toEqual({ kind: 'preset', id: 'bolt', frame: 'laurel' });
    await plus.buy(false);
    expect(await wear({ kind: 'preset', id: 'nova', frame: 'aurora' })).toBe(true);
    expect(await wear(photo)).toBe(true);
  });

  it('keeps the picture and frame of someone whose Plus ended until they change it', async () => {
    const { store, has } = shop();
    let now = NOW;
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => now });
    await plus.buy(false);
    const { api } = await testApi(NOW, { plus });
    const photo = { kind: 'image', dataUrl: 'data:image/png;base64,AAAA' } as const;
    await api.updateProfile({ avatar: { ...photo, frame: 'pulse' } });
    has.owned = false;
    await plus.refresh();
    now += 8 * DAY;
    // The frame may go while the photo stays, but neither comes back.
    expect((await api.updateProfile({ avatar: photo })).ok).toBe(true);
    expect((await api.updateProfile({ avatar: { ...photo, frame: 'pulse' } })).ok).toBe(false);
    expect((await api.updateProfile({ avatar: { kind: 'none' } })).ok).toBe(true);
    expect((await api.updateProfile({ avatar: photo })).ok).toBe(false);
  });

  it('sells at the lower price from level 30, and only there', async () => {
    const low = await seller(29);
    const { unmount } = render(<AzuApp api={low.api} appVersion="test" />);
    const open = async () => {
      const [menu] = await screen.findAllByRole('button', { name: /profiles and settings/i });
      if (!menu) throw new Error('no menu');
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Levels and rewards' }));
    };
    await open();
    expect(await screen.findByText('30% off Questline Plus')).toBeTruthy();
    unmount();

    const high = await seller(30);
    fireEvent.click(await openPlus(high.api));
    expect(await screen.findByText('Welcome to Plus')).toBeTruthy();
    expect(high.calls).toEqual(['buy with the level reward']);
  });

  async function openPlus(api: Awaited<ReturnType<typeof testApi>>['api']) {
    render(<AzuApp api={api} appVersion="test" />);
    const [menu] = await screen.findAllByRole('button', { name: /profiles and settings/i });
    if (!menu) throw new Error('no menu');
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Questline Plus/ }));
    return screen.findByRole('button', { name: 'Get Plus for 7,69 €' });
  }

  it('shows locked avatars with what unlocks them, and wears the open ones', async () => {
    const { api } = await seller(5);
    render(<AzuApp api={api} appVersion="test" />);
    const [menu] = await screen.findAllByRole('button', { name: /profiles and settings/i });
    if (!menu) throw new Error('no menu');
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Avatars and frames' }));
    // Three to start with, and those of levels 2 and 5.
    expect(await screen.findByText('Yours · 5 of 22')).toBeTruthy();
    expect(screen.getByText('Your own picture comes with Plus')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mika, unlocks at level 13' }));
    expect(screen.getByText(/Yours at level 13\./)).toBeTruthy();
    expect(api.profile().avatar).toEqual({ kind: 'none' });
    fireEvent.click(screen.getByRole('button', { name: 'Pip' }));
    await waitFor(() => {
      expect(api.profile().avatar).toEqual({ kind: 'preset', id: 'pip' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Frames' }));
    fireEvent.click(screen.getByRole('button', { name: 'Circuit' }));
    await waitFor(() => {
      expect(api.profile().avatar).toEqual({ kind: 'preset', id: 'pip', frame: 'circuit' });
    });
    expect(screen.getByRole('button', { name: 'Aurora, comes with Plus' })).toBeTruthy();
  });

  it('opens the unlock screen when a check-off reaches a level with something in it', async () => {
    const { api } = await seller(1, 5);
    unwrap(
      await api.createTask({
        title: 'Run',
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: unwrap(parseCivilDate('2026-12-09')),
          startTime: null,
          endTime: null,
        },
      }),
    );
    render(<AzuApp api={api} appVersion="test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Run done' }));
    // 25 XP is level 2, which has Pip.
    expect(await screen.findByRole('heading', { name: 'Pip' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Wear it now' }));
    await waitFor(() => {
      expect(api.profile().avatar).toEqual({ kind: 'preset', id: 'pip' });
    });
  });

  it('holds one profile until Plus, and keeps those that are there', async () => {
    const { store } = shop();
    const plus = createPlus({ store, selling: true, prefs: memoryPrefs(), nowUtc: () => NOW });
    const make = (accounts: AccountsApi, username: string) =>
      accounts.create({
        username,
        nickname: username,
        avatar: { kind: 'none' },
        style: 'neon',
        password: null,
      });
    const all = browserAccounts(memoryPrefs(), {
      hasEarlierData: false,
      restart: () => undefined,
    });
    const limited = limitProfiles(all, plus);
    expect((await make(limited, 'first')).ok).toBe(true);
    expect(await make(limited, 'second')).toMatchObject({ ok: false, code: 'plus_needed' });
    // As from a version without the limit.
    expect((await make(all, 'second')).ok).toBe(true);
    expect((await limited.state()).accounts).toHaveLength(2);
    render(<AccountGate accounts={limited} onOpen={() => undefined} />);
    expect(await screen.findByText(/The free version has one profile/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull();
    await plus.buy(false);
    expect((await make(limited, 'third')).ok).toBe(true);
  });
});
