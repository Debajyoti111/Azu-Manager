import { expect, it, vi } from 'vitest';
import { parseWallTime, unwrap } from '@azu/core';
import { SeededIds } from '@azu/core/testing';
import { createAzuApi, memoryPrefs, type FirstUseKeeper } from '@azu/app-shell';
import { testApi } from './support.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-20T09:00:00Z');

it('records the first use at start, the same for every profile on the device', async () => {
  const prefs = memoryPrefs();
  const start = async (nowUtc: number, seed: number) => {
    const { db, clock, raw } = await testApi(nowUtc, { seed });
    createAzuApi({
      db,
      clock,
      ids: new SeededIds(seed, clock),
      dateOrder: 'DMY',
      dayStartsAt: () => unwrap(parseWallTime('00:00')),
      prefs,
    });
    return () =>
      raw.prepare('SELECT min(awarded_at_utc) AS t FROM xp_awards WHERE xp = 0').get()?.['t'];
  };
  const first = await start(NOW, 1);
  await vi.waitFor(() => {
    expect(prefs.get('azu.firstUse')).toBe(String(NOW));
  });
  const second = await start(NOW + 30 * DAY, 2);
  await vi.waitFor(() => {
    expect(second()).toBe(NOW);
  });
  expect(first()).toBe(NOW);
  expect(prefs.get('azu.firstUse')).toBe(String(NOW));
});

/** The app just installed on `nowUtc`, with `firstUse` as what outlived an earlier install. */
async function reinstalled(nowUtc: number, firstUse: FirstUseKeeper) {
  const { db, clock, raw } = await testApi(nowUtc, { seed: 7 });
  const prefs = memoryPrefs();
  createAzuApi({
    db,
    clock,
    ids: new SeededIds(7, clock),
    dateOrder: 'DMY',
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
    prefs,
    firstUse,
  });
  return {
    prefs,
    recorded: () =>
      raw.prepare('SELECT min(awarded_at_utc) AS t FROM xp_awards WHERE xp = 0').get()?.['t'],
  };
}

it('takes back an earlier first use that outlived the app', async () => {
  const keep = vi.fn(() => Promise.resolve());
  const app = await reinstalled(NOW + 30 * DAY, { recall: () => Promise.resolve(NOW), keep });
  await vi.waitFor(() => {
    expect(keep).toHaveBeenCalledWith(NOW);
  });
  expect(app.recorded()).toBe(NOW);
  expect(app.prefs.get('azu.firstUse')).toBe(String(NOW));
});

it('keeps the first use when nothing was kept, or only a later one', async () => {
  for (const kept of [null, NOW + DAY]) {
    const keep = vi.fn(() => Promise.resolve());
    await reinstalled(NOW, { recall: () => Promise.resolve(kept), keep });
    await vi.waitFor(() => {
      expect(keep).toHaveBeenCalledWith(NOW);
    });
  }
});

it('never writes over what may be kept when it cannot be read', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const keep = vi.fn(() => Promise.resolve());
  const app = await reinstalled(NOW, { recall: () => Promise.reject(new Error('timeout')), keep });
  await vi.waitFor(() => {
    expect(error).toHaveBeenCalled();
  });
  expect(keep).not.toHaveBeenCalled();
  expect(app.recorded()).toBe(NOW);
  error.mockRestore();
});
