import { describe, expect, it } from 'vitest';
import { parseCivilDate, parseWallTime, TaskService, unwrap } from '@azu/core';
import {
  applyCloudBatches,
  cloudBatchSent,
  cloudCursors,
  cloudDeviceId,
  cloudPendingCount,
  nextCloudBatch,
  parseCloudPayload,
  requestCloudFullUpload,
  stageCloudOutbox,
  startCloudSync,
  type CloudBatch,
} from '../src/index.js';
import { freshStore } from './support.js';

async function device(seed: number) {
  const env = await freshStore(seed);
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
  });
  const titles = () =>
    env.raw
      .prepare('SELECT title FROM tasks WHERE deleted_at_utc IS NULL ORDER BY title')
      .all()
      .map((r) => r['title']);
  const add = async (title: string) =>
    unwrap(
      await service.createTask({
        title,
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: unwrap(parseCivilDate('2026-12-10')),
          startTime: null,
          endTime: null,
        },
      }),
    );
  /** Stages and "uploads" everything, returning the batches as another device would pull them. */
  const upload = async (deviceId: string, maxBytes?: number): Promise<CloudBatch[]> => {
    await stageCloudOutbox(env.db, 1, maxBytes);
    const out: CloudBatch[] = [];
    for (let b = await nextCloudBatch(env.db); b; b = await nextCloudBatch(env.db)) {
      out.push({ deviceId, seq: b.seq, changes: parseCloudPayload(b.payload) });
      await cloudBatchSent(env.db, b.seq);
    }
    return out;
  };
  return { ...env, service, titles, add, upload };
}

describe('cloud outbox', () => {
  it('uploads every row after a merge connect, then only what changed', async () => {
    const a = await device(1);
    await a.add('Before connect');
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    const first = await a.upload('a');
    expect(first.flatMap((b) => b.changes).filter((c) => c.entityType === 'task')).toHaveLength(1);
    expect(await a.upload('a')).toEqual([]);
    await a.add('After connect');
    const second = await a.upload('a');
    const tasks = second.flatMap((b) => b.changes).filter((c) => c.entityType === 'task');
    expect(tasks.map((c) => c.row['title'])).toEqual(['After connect']);
  });

  it('fixes a batch and its number before upload, so a retry sends the same thing', async () => {
    const a = await device(1);
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    await a.add('One');
    await stageCloudOutbox(a.db, 1);
    const tried = await nextCloudBatch(a.db);
    // The upload failed or its answer was lost; more work happens before the next try.
    await a.add('Two');
    await stageCloudOutbox(a.db, 2);
    expect(await nextCloudBatch(a.db)).toEqual(tried);
    await cloudBatchSent(a.db, tried?.seq ?? 0);
    expect((await nextCloudBatch(a.db))?.seq).toBe((tried?.seq ?? 0) + 1);
  });

  it('cuts large uploads into numbered batches, parents first', async () => {
    const a = await device(1);
    for (let i = 0; i < 12; i++) await a.add(`Task ${String(i)}`);
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    const batches = await a.upload('a', 1500);
    expect(batches.length).toBeGreaterThan(2);
    expect(batches.map((b) => b.seq)).toEqual(batches.map((_, i) => i + 1));
    const b = await device(2);
    await startCloudSync(b.db, 'b', 'merge', batches, 1);
    expect(b.titles()).toEqual(a.titles());
  });

  it('keeps edits to different fields of one task from two devices', async () => {
    const a = await device(1);
    const b = await device(2);
    const task = await a.add('Plan trip');
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    await startCloudSync(b.db, 'b', 'merge', await a.upload('a'), 1);
    await b.upload('b');
    a.clock.advance(1_000);
    unwrap(await a.service.updateTask(task.id, { title: 'Plan the trip' }));
    b.clock.advance(5_000);
    unwrap(await b.service.updateTask(task.id, { description: 'Book trains first' }));
    const fromA = await a.upload('a');
    const fromB = await b.upload('b');
    await applyCloudBatches(a.db, fromB);
    await applyCloudBatches(b.db, fromA);
    for (const d of [a, b])
      expect(
        d.raw.prepare('SELECT title, description FROM tasks WHERE id = ?').get(task.id),
      ).toMatchObject({ title: 'Plan the trip', description: 'Book trains first' });
  });

  it('sends everything again when another transport brought rows in', async () => {
    const a = await device(1);
    await a.add('One');
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    await a.upload('a');
    await requestCloudFullUpload(a.db);
    expect((await a.upload('a')).flatMap((b) => b.changes).length).toBeGreaterThan(0);
  });

  it('counts what is waiting to be uploaded, staged or not', async () => {
    const a = await device(1);
    expect(await cloudPendingCount(a.db)).toBe(0);
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    await a.upload('a');
    expect(await cloudPendingCount(a.db)).toBe(0);
    await a.add('One');
    const one = await cloudPendingCount(a.db);
    expect(one).toBeGreaterThan(0);
    await stageCloudOutbox(a.db, 1);
    expect(await cloudPendingCount(a.db)).toBe(one);
    await a.upload('a');
    expect(await cloudPendingCount(a.db)).toBe(0);
  });

  it('refuses to stage before the device is connected', async () => {
    const a = await device(1);
    await expect(stageCloudOutbox(a.db, 1)).rejects.toThrow(/not connected/);
  });
});

describe('cloud cursors', () => {
  it('advance with the batch that was applied', async () => {
    const a = await device(1);
    const b = await device(2);
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    await startCloudSync(b.db, 'b', 'merge', [], 1);
    await a.add('From A');
    const batches = await a.upload('a');
    await applyCloudBatches(b.db, batches);
    expect(b.titles()).toEqual(['From A']);
    expect(await cloudCursors(b.db)).toEqual({ a: batches.at(-1)?.seq });
  });

  it('do not move when applying fails, and no row of the pull stays', async () => {
    const a = await device(1);
    const b = await device(2);
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    await startCloudSync(b.db, 'b', 'merge', [], 1);
    await a.add('From A');
    const good = await a.upload('a');
    const bad: CloudBatch = {
      deviceId: 'c',
      seq: 1,
      changes: [{ entityType: 'nope', entityId: 'x', hlc: 'x', originDeviceId: 'c', row: {} }],
    };
    await expect(applyCloudBatches(b.db, [...good, bad])).rejects.toThrow();
    expect(b.titles()).toEqual([]);
    expect(await cloudCursors(b.db)).toEqual({});
  });
});

describe('connecting', () => {
  it('"use the cloud data" replaces local rows and uploads nothing', async () => {
    const a = await device(1);
    const b = await device(2);
    await a.add('Cloud task');
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    const batches = await a.upload('a');
    await b.add('Local only');
    await startCloudSync(b.db, 'b', 'use_cloud', batches, 1);
    expect(b.titles()).toEqual(['Cloud task']);
    expect(await b.upload('b')).toEqual([]);
    expect(await cloudDeviceId(b.db)).toBe('b');
  });

  it('never replaces local data with an empty cloud copy', async () => {
    const b = await device(2);
    await b.add('Local only');
    await expect(startCloudSync(b.db, 'b', 'use_cloud', [], 1)).rejects.toThrow(/empty/);
    expect(b.titles()).toEqual(['Local only']);
    expect(await cloudDeviceId(b.db)).toBeNull();
  });

  it('a failed replace leaves local data as it was', async () => {
    const b = await device(2);
    await b.add('Local only');
    const bad: CloudBatch = {
      deviceId: 'c',
      seq: 1,
      changes: [{ entityType: 'nope', entityId: 'x', hlc: 'x', originDeviceId: 'c', row: {} }],
    };
    await expect(startCloudSync(b.db, 'b', 'use_cloud', [bad], 1)).rejects.toThrow();
    expect(b.titles()).toEqual(['Local only']);
  });

  it('"keep this device" ignores what was pulled and uploads local rows', async () => {
    const a = await device(1);
    const b = await device(2);
    await a.add('Cloud task');
    await startCloudSync(a.db, 'a', 'merge', [], 1);
    const batches = await a.upload('a');
    await b.add('Mine');
    await startCloudSync(b.db, 'b', 'keep_local', batches, 1);
    expect(b.titles()).toEqual(['Mine']);
    expect(await cloudCursors(b.db)).toEqual({});
  });
});

describe('parseCloudPayload', () => {
  it.each(['nope', '{}', '[1]', '[{"entityType":"task"}]'])('refuses %s', (text) => {
    expect(() => parseCloudPayload(text)).toThrow(/not readable/);
  });
});
