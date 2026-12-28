// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ATTACHMENT, parseCivilDate, unwrap, xpForLevel } from '@azu/core';
import { AzuApp, type AvatarPref } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const NOW = Date.parse('2026-12-09T09:00:00Z');
const PHOTO: AvatarPref = { kind: 'image', dataUrl: 'data:image/png;base64,AAAA' };
const NOVA: AvatarPref = { kind: 'preset', id: 'nova', frame: 'flames' };

async function atLevel(level: number, over: Parameters<typeof testApi>[1] = {}) {
  const env = await testApi(NOW, over);
  // Earned before the daily cap began, so one row stands for all of it.
  if (level > 1)
    env.raw
      .prepare(
        `INSERT INTO xp_awards (source_key, event_type, award_date, xp, awarded_at_utc, hlc)
         VALUES ('task:x', 'task', '2026-12-01', ?, 0, '0')`,
      )
      .run(xpForLevel(level));
  return env.api;
}

async function openMenu(item: string) {
  const [menu] = await screen.findAllByRole('button', { name: /profiles and settings/i });
  if (!menu) throw new Error('no menu');
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

describe('everything is free', () => {
  it('has no limit on projects, diaries, styles or history at level 1', async () => {
    const api = await atLevel(1);
    const start = unwrap(parseCivilDate('2026-12-09'));
    for (let i = 0; i < 12; i++)
      unwrap(await api.createProject({ title: `P${String(i)}`, dates: { start, end: null } }));
    for (let i = 0; i < 6; i++)
      unwrap(await api.saveNote({ title: `D${String(i)}`, kind: 'diary' }));
    expect(await api.updateProfile({ style: 'minimal' })).toEqual({ ok: true });
    expect(await api.xpHistory()).toHaveLength(371);
  });

  it('stores the same amount of files for everyone', async () => {
    const api = await atLevel(1);
    const start = unwrap(parseCivilDate('2026-12-09'));
    const p = unwrap(await api.createProject({ title: 'P', dates: { start, end: null } }));
    const add = () =>
      api.addFile(
        { projectId: p.id, role: 'file' },
        { name: 'a.bin', mime: 'application/zip', bytes: new Uint8Array(ATTACHMENT.maxFile) },
      );
    const whole = Math.floor(ATTACHMENT.maxTotal / ATTACHMENT.maxFile);
    for (let i = 0; i < whole; i++) unwrap(await add());
    expect(await add()).toMatchObject({ ok: false, error: { kind: 'validation' } });
  });

  it('is not held back by what an earlier version stored about Plus', async () => {
    const api = await atLevel(1, {
      prefs: { 'azu.plus': '{"owned":{"lifetime":false},"endedUtc":1}', 'azu.plus.try': '1' },
    });
    expect(await api.updateProfile({ avatar: PHOTO, style: 'minimal' })).toEqual({ ok: true });
    render(<AzuApp api={api} appVersion="test" />);
    await openMenu('Settings');
    await screen.findByRole('region', { name: 'Connect AI assistants' });
    expect(screen.queryByText(/Plus/)).toBeNull();
  });
});

describe('avatars and frames', () => {
  it('unlock by level, animated ones too', async () => {
    const low = await atLevel(15);
    expect(await low.updateProfile({ avatar: { kind: 'preset', id: 'mika' } })).toEqual({
      ok: true,
    });
    for (const avatar of [
      { kind: 'preset', id: 'kit' },
      { kind: 'preset', id: 'nova' },
      { kind: 'preset', id: 'mika', frame: 'flames' },
    ] as const)
      expect(await low.updateProfile({ avatar })).toMatchObject({ ok: false, code: 'locked' });
    const top = await atLevel(70);
    expect(
      await top.updateProfile({ avatar: { kind: 'preset', id: 'seraph', frame: 'flames' } }),
    ).toEqual({ ok: true });
  });

  it('stay with someone who already wore them, also after taking them off', async () => {
    const api = await atLevel(3, { avatar: NOVA });
    expect(api.profile().avatar).toEqual(NOVA);
    expect(await api.updateProfile({ avatar: { ...NOVA, frame: 'circuit' } })).toMatchObject({
      ok: false,
    });
    expect(await api.updateProfile({ avatar: { kind: 'none' } })).toEqual({ ok: true });
    expect(await api.updateProfile({ avatar: NOVA })).toEqual({ ok: true });
    expect(await api.updateProfile({ avatar: { kind: 'preset', id: 'seraph' } })).toMatchObject({
      ok: false,
    });
  });

  it('show what is yours and which level brings the rest', async () => {
    const api = await atLevel(12);
    render(<AzuApp api={api} appVersion="test" />);
    await openMenu('Profile and activity');
    fireEvent.click(await screen.findByRole('button', { name: 'Avatars and frames' }));
    expect(await screen.findByText('Yours · 6 of 22')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mika, unlocks at level 15' }));
    expect(screen.getByText('Yours at level 15. You are at 12.')).toBeTruthy();
    expect(api.profile().avatar).toEqual({ kind: 'none' });
  });
});
