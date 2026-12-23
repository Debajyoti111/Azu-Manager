import { describe, expect, it } from 'vitest';
import { parseWallTime, TaskService, unwrap } from '@azu/core';
import { exportBackup, loadNotes, purgeDeleted, readBackup } from '../src/index.js';
import { freshStore, migrationTarget, T0 } from './support.js';

async function setup() {
  const env = await freshStore();
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
  });
  return { ...env, service };
}

describe('notes', () => {
  it('saves, edits, pins first, and goes into backups', async () => {
    const env = await setup();
    const a = unwrap(await env.logs.saveNote({ title: ' Ideas ', body: 'one' }));
    expect(a.title).toBe('Ideas');
    const b = unwrap(await env.logs.saveNote({ title: 'Pinned', pinned: true }));
    unwrap(await env.logs.saveNote({ title: 'Ideas v2', body: 'two' }, a.id));
    expect((await loadNotes(env.db)).map((n) => n.title)).toEqual(['Pinned', 'Ideas v2']);
    expect(b.pinned).toBe(true);
    const { manifest } = readBackup(exportBackup(migrationTarget(env.raw), '0', T0));
    expect(manifest.files['data/notes.jsonl']?.rows).toBe(2);
  });

  it('deletes softly, restores, and is purged after retention', async () => {
    const env = await setup();
    const n = unwrap(await env.logs.saveNote({ title: 'Temp' }));
    unwrap(await env.projects.remove({ type: 'note', id: n.id }));
    expect(await loadNotes(env.db)).toEqual([]);
    unwrap(await env.projects.restore({ type: 'note', id: n.id }));
    expect(await loadNotes(env.db)).toHaveLength(1);
    unwrap(await env.projects.remove({ type: 'note', id: n.id }));
    await purgeDeleted(env.db, T0 + 31 * 86_400_000);
    expect(env.raw.prepare('SELECT count(*) AS c FROM notes').get()).toEqual({ c: 0 });
  });

  it('refuses an empty title', async () => {
    const env = await setup();
    expect((await env.logs.saveNote({ title: '   ' })).ok).toBe(false);
  });
});
