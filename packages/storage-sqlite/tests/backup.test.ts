import { describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { TaskService, unwrap, parseWallTime, parseCivilDate } from '@azu/core';
import { exportBackup, InvalidBackupError, readBackup, restoreBackup } from '../src/index.js';
import { freshStore, migrationTarget, T0 } from './support.js';

async function withTasks(...titles: string[]) {
  const env = await freshStore();
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
  });
  for (const title of titles)
    unwrap(
      await service.createTask({
        title,
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: unwrap(parseCivilDate('2026-12-09')),
          startTime: null,
          endTime: null,
        },
      }),
    );
  const count = (table: string) =>
    (env.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { ...env, target: migrationTarget(env.raw), count };
}

/** Rebuilds an archive with one entry changed and the manifest left as it was. */
function tamper(bytes: Uint8Array, path: string, body: string): Uint8Array {
  const files = unzipSync(bytes);
  files[path] = strToU8(body);
  return zipSync(files);
}

describe('web backups', () => {
  it('round-trips and keeps this device identity', async () => {
    const a = await withTasks('Read', 'Walk');
    const archive = exportBackup(a.target, '0.1.0', T0);
    const b = await withTasks('Other');
    const deviceBefore = b.raw.prepare('SELECT device_id FROM device_state').get();
    const report = restoreBackup(b.target, archive, T0 + 1);
    expect(report.rows['tasks']).toBe(2);
    expect(b.count('tasks')).toBe(2);
    expect(b.raw.prepare('SELECT device_id FROM device_state').get()).toEqual(deviceBefore);
    const titles = b.raw.prepare('SELECT title FROM tasks ORDER BY title').all();
    expect(titles.map((r) => r['title'])).toEqual(['Read', 'Walk']);
  });

  it('carries the field clocks, so a copied device merges like the one it came from', async () => {
    const a = await withTasks('Read');
    const clocks = a.count('field_clocks');
    expect(clocks).toBeGreaterThan(0);
    const b = await withTasks();
    restoreBackup(b.target, exportBackup(a.target, '0.1.0', T0), T0 + 1);
    expect(b.count('field_clocks')).toBe(clocks);
    // An archive without any has no entry for them, as older builds expect.
    restoreBackup(b.target, exportBackup((await withTasks()).target, '0.1.0', T0), T0 + 2);
    expect(b.count('field_clocks')).toBe(0);
  });

  it('matches the Rust layout: manifest plus one JSONL per table', async () => {
    const a = await withTasks('Read');
    const { manifest, data } = readBackup(exportBackup(a.target, '0.1.0', T0));
    expect(manifest.formatVersion).toBe(1);
    expect(manifest.files['data/tasks.jsonl']?.rows).toBe(1);
    expect([...data.keys()]).toContain('data/settings.jsonl');
  });

  it('refuses tampered or hostile archives and leaves the data alone', async () => {
    const a = await withTasks('Read');
    const good = exportBackup(a.target, '0.1.0', T0);
    const b = await withTasks('Keep me');
    const cases = [
      tamper(good, 'data/tasks.jsonl', '{"id":"x"}\n'), // checksum mismatch
      zipSync({ ...unzipSync(good), '../evil.txt': strToU8('x') }),
      zipSync({ 'manifest.json': strToU8('{"formatVersion":1}') }),
      strToU8('not a zip at all'),
    ];
    for (const bad of cases)
      expect(() => restoreBackup(b.target, bad, T0)).toThrow(InvalidBackupError);
    expect(b.count('tasks')).toBe(1);
  });

  it('rolls back when a row breaks a constraint', async () => {
    const a = await withTasks('Read');
    const files = unzipSync(exportBackup(a.target, '0.1.0', T0));
    const tasks = new TextDecoder().decode(files['data/tasks.jsonl']);
    const broken = tasks.replace(/"title":"Read"/, '"title":""');
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json'])) as {
      files: Record<string, { sha256: string }>;
    };
    const { sha256 } = await import('@noble/hashes/sha2.js');
    const { bytesToHex } = await import('@noble/hashes/utils.js');
    const entry = manifest.files['data/tasks.jsonl'];
    if (entry) entry.sha256 = bytesToHex(sha256(strToU8(broken)));
    files['data/tasks.jsonl'] = strToU8(broken);
    files['manifest.json'] = strToU8(JSON.stringify(manifest));
    const b = await withTasks('Keep me');
    expect(() => restoreBackup(b.target, zipSync(files), T0)).toThrow(InvalidBackupError);
    expect(b.count('tasks')).toBe(1);
  });
});

describe('locked backups', () => {
  it('names a password-locked backup instead of calling it broken', () => {
    const bytes = new Uint8Array([...strToU8('AZUBK1\n'), 0, 0, 0, 2, 123, 125]);
    expect(() => readBackup(bytes)).toThrow(/locked with a password/);
    expect(() => readBackup(bytes)).toThrow(InvalidBackupError);
  });
});
