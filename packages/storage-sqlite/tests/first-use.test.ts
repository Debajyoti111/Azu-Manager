import { describe, expect, it } from 'vitest';
import { parseCivilDate, unwrap } from '@azu/core';
import {
  allChanges,
  applyCloudBatches,
  applyRemoteChanges,
  changelogTop,
  cloudPendingCount,
  EARLIEST_FIRST_USE,
  exportBackup,
  hasContent,
  keepFirstUse,
  loadStats,
  nextCloudBatch,
  parseCloudPayload,
  restoreBackup,
  stageCloudOutbox,
  startCloudSync,
  syncCounts,
} from '../src/index.js';
import { freshStore, migrationTarget, T0 } from './support.js';

const DAY = 86_400_000;

/** A device whose first use is `days` after T0, when every test database is made. */
async function device(seed: number, days: number) {
  const env = await freshStore(seed);
  env.raw.prepare('UPDATE schema_migrations SET applied_at_utc = ?').run(T0 + days * DAY);
  env.clock.set(T0 + 20 * DAY);
  const keep = (known: number | null = null) => keepFirstUse(env.db, env.clock, known);
  const rows = () =>
    (
      env.raw
        .prepare("SELECT awarded_at_utc AS t FROM xp_awards WHERE event_type = 'first_use'")
        .all() as { t: number }[]
    ).map((r) => r.t);
  return { ...env, target: migrationTarget(env.raw), keep, rows };
}

describe('first use', () => {
  it('starts with a new install and does not move on later starts', async () => {
    const a = await device(1, 20);
    expect(await a.keep()).toBe(T0 + 20 * DAY);
    a.clock.advance(100 * DAY);
    expect(await a.keep()).toBe(T0 + 20 * DAY);
    expect(a.rows()).toHaveLength(1);
  });

  it('takes the earliest time an existing profile shows', async () => {
    const a = await device(1, 5);
    a.raw
      .prepare(
        `INSERT INTO notes (id, title, created_at_utc, updated_at_utc, deleted_at_utc, hlc)
         VALUES ('n', 'Old', ?, 1, 1, '0')`,
      )
      .run(T0 + 2 * DAY);
    expect(await a.keep()).toBe(T0 + 2 * DAY);
  });

  it('ignores times from before Questline existed', async () => {
    const a = await device(1, 3);
    a.raw.prepare('UPDATE schema_migrations SET applied_at_utc = 5 WHERE version = 1').run();
    expect(await a.keep(EARLIEST_FIRST_USE - 1)).toBe(T0 + 3 * DAY);
    expect(await a.keep(NaN)).toBe(T0 + 3 * DAY);
  });

  it('counts for nothing a person sees', async () => {
    const a = await device(1, 0);
    await a.keep();
    const today = unwrap(parseCivilDate('2026-12-09'));
    expect(await loadStats(a.db, today)).toMatchObject({ totalXp: 0, xpToday: 0, level: 1 });
    expect(await syncCounts(a.db)).toMatchObject({ newestChangeUtc: null });
    expect(await changelogTop(a.db)).toBe(0);
    const other = await device(2, 1);
    expect(await applyRemoteChanges(other.db, await allChanges(a.db))).toBe(0);
  });

  it.each([
    [1, 4],
    [4, 1],
  ])('keeps the earliest after a merge both ways (days %i and %i)', async (x, y) => {
    const a = await device(1, x);
    const b = await device(2, y);
    await a.keep();
    await b.keep();
    const fromA = await allChanges(a.db);
    await applyRemoteChanges(a.db, await allChanges(b.db));
    await applyRemoteChanges(b.db, fromA);
    expect(await a.keep()).toBe(T0 + DAY);
    expect(await b.keep()).toBe(T0 + DAY);
  });

  it('comes back with a backup, and an older backup does not lose it', async () => {
    const a = await device(1, 1);
    const old = exportBackup(a.target, '0.1.0', T0);
    await a.keep();
    const b = await device(2, 9);
    await b.keep();
    restoreBackup(b.target, exportBackup(a.target, '0.1.0', T0), T0);
    expect(await b.keep(T0 + 9 * DAY)).toBe(T0 + DAY);
    // The other way round the device itself remembers, whatever the restored data says.
    const c = await device(3, 9);
    restoreBackup(c.target, old, T0);
    expect(await c.keep(T0 + 2 * DAY)).toBe(T0 + 2 * DAY);
  });

  it('goes through cloud sync, unseen, also when a device takes the online copy', async () => {
    const a = await device(1, 6);
    const b = await device(2, 2);
    await a.keep();
    await b.keep();
    const upload = async (env: typeof a, deviceId: string) => {
      await stageCloudOutbox(env.db, 1);
      const batch = await nextCloudBatch(env.db);
      if (!batch) throw new Error('nothing to upload');
      await env.db.exec('DELETE FROM cloud_outbox');
      return [{ deviceId, seq: batch.seq, changes: parseCloudPayload(batch.payload) }];
    };
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    expect(await cloudPendingCount(a.db)).toBe(0);
    const online = await upload(a, 'a');
    // Nothing a person made is in it, so it must not replace a device that has something.
    expect(hasContent(online)).toBe(false);
    await expect(startCloudSync(b.db, 'b', 'use_cloud', online, 1)).rejects.toThrow(/empty/);
    a.raw
      .prepare(
        `INSERT INTO notes (id, title, created_at_utc, updated_at_utc, hlc)
         VALUES ('n', 'Mine', ?, 1, '0')`,
      )
      .run(T0 + 7 * DAY);
    const full = [{ deviceId: 'a', seq: 2, changes: await allChanges(a.db) }];
    await startCloudSync(b.db, 'b', 'use_cloud', full, 1);
    expect(b.rows()).toEqual([T0 + 6 * DAY]);
    // The next start writes b's own earlier time again, and that is uploaded.
    expect(await b.keep(T0 + 2 * DAY)).toBe(T0 + 2 * DAY);
    expect(await cloudPendingCount(b.db)).toBe(0);
    await applyCloudBatches(a.db, await upload(b, 'b'));
    expect(await a.keep()).toBe(T0 + 2 * DAY);
  });
});
