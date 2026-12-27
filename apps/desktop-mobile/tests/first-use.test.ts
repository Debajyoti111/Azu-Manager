import { expect, it, vi } from 'vitest';
import { parseWallTime, unwrap } from '@azu/core';
import { SeededIds } from '@azu/core/testing';
import { createAzuApi, memoryPrefs } from '@azu/app-shell';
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
