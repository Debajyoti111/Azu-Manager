import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  ATTACHMENT,
  parseCivilDate,
  parseWallTime,
  TaskService,
  unwrap,
  type CivilDate,
  type EntityId,
  type NewTask,
} from '@azu/core';
import {
  allChanges,
  applyCloudBatches,
  applyRemoteChanges,
  chunkChange,
  cloudBatchSent,
  cloudPendingCount,
  exportBackup,
  loadAttachmentChunks,
  loadLogs,
  loadNotes,
  loadPages,
  loadProjectPage,
  loadProjects,
  loadTrash,
  missingChunkIds,
  nextCloudBatch,
  parseCloudPayload,
  purgeDeleted,
  purgeFiles,
  restoreBackup,
  runMigrations,
  stageCloudOutbox,
  startCloudSync,
  storeChunks,
  type CloudBatch,
} from '../src/index.js';
import {
  freshStore,
  loadMigrations,
  migrationTarget,
  nodeExecutor,
  openDb,
  sha256,
  T0,
} from './support.js';

const d = (s: string): CivilDate => unwrap(parseCivilDate(s));
const DAY = 86_400_000;
const THUMB = 'data:image/jpeg;base64,/9j/4AAQ';

/** A file of `size` bytes, cut as the app cuts it. */
function file(size: number, name = 'photo.jpg', mime = 'image/jpeg') {
  const bytes = Buffer.alloc(size, 7);
  const chunks: string[] = [];
  for (let i = 0; i < size; i += ATTACHMENT.chunkBytes)
    chunks.push(bytes.subarray(i, i + ATTACHMENT.chunkBytes).toString('base64'));
  return { name, mime, size, thumb: THUMB, chunks };
}

async function setup(seed = 1) {
  const env = await freshStore(seed);
  const tasks = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
  });
  const add = async (title: string, projectId: EntityId | null = null) =>
    unwrap(
      await tasks.createTask({
        title,
        projectId,
        schedule: { kind: 'once', horizon: 'unscheduled' },
      } satisfies NewTask),
    );
  const project = async (title = 'Launch') =>
    unwrap(
      await env.projects.createProject({
        title,
        dates: { start: d('2026-12-01'), end: d('2026-12-31') },
      }),
    );
  const count = (sql: string) =>
    Number(env.raw.prepare(`SELECT count(*) AS n FROM ${sql}`).get()?.['n']);
  const upload = async (deviceId: string): Promise<CloudBatch[]> => {
    await stageCloudOutbox(env.db, 1);
    const out: CloudBatch[] = [];
    for (let b = await nextCloudBatch(env.db); b; b = await nextCloudBatch(env.db)) {
      out.push({ deviceId, seq: b.seq, changes: parseCloudPayload(b.payload) });
      await cloudBatchSent(env.db, b.seq);
    }
    return out;
  };
  return { ...env, tasks, add, project, count, upload };
}

describe('subtask rule', () => {
  it('finishes a task only when its subtasks are done, or finishes them with it', async () => {
    const env = await setup();
    const t = await env.add('Pack');
    const a = unwrap(await env.tasks.addSubtask(t.id, 'Bag'));
    unwrap(await env.tasks.addSubtask(t.id, 'Keys'));
    unwrap(await env.tasks.setSubtaskDone(t.id, a.id, true));
    const refused = await env.tasks.setCompleted(t.id, true);
    expect(refused).toEqual({ ok: false, error: { kind: 'open_subtasks', subtasks: ['Keys'] } });
    expect(env.count("tasks WHERE status = 'completed'")).toBe(0);
    expect(unwrap(await env.tasks.setCompleted(t.id, true, true)).status).toBe('completed');
    expect(env.count('subtasks WHERE is_done = 1')).toBe(2);
    expect(env.count("xp_awards WHERE event_type = 'subtask' AND revoked = 0")).toBe(2);
  });

  it('opens a done task again when a subtask opens or is added', async () => {
    const env = await setup();
    const t = await env.add('Pack');
    const s = unwrap(await env.tasks.addSubtask(t.id, 'Bag'));
    unwrap(await env.tasks.setCompleted(t.id, true, true));
    unwrap(await env.tasks.setSubtaskDone(t.id, s.id, false));
    expect(env.count("tasks WHERE status = 'pending'")).toBe(1);
    expect(env.count("xp_awards WHERE event_type = 'task' AND revoked = 0")).toBe(0);
    unwrap(await env.tasks.setCompleted(t.id, true, true));
    unwrap(await env.tasks.addSubtask(t.id, 'More'));
    expect(env.count("tasks WHERE status = 'pending'")).toBe(1);
  });

  it('moves a task on the board and gives its XP once', async () => {
    const env = await setup();
    const t = await env.add('Pack');
    expect(unwrap(await env.tasks.setStage(t.id, 'in_progress')).status).toBe('in_progress');
    unwrap(await env.tasks.setStage(t.id, 'completed'));
    unwrap(await env.tasks.setStage(t.id, 'in_progress'));
    expect(env.count("xp_awards WHERE event_type = 'task' AND revoked = 0")).toBe(0);
    unwrap(await env.tasks.setStage(t.id, 'completed'));
    expect(env.count("xp_awards WHERE event_type = 'task'")).toBe(1);
  });
});

describe('logs', () => {
  it('keeps notes and diaries apart, and a page follows its diary', async () => {
    const env = await setup();
    const note = unwrap(
      await env.logs.saveNote({ title: 'List', body: '**Milk**', format: 'markdown' }),
    );
    const book = unwrap(await env.logs.saveNote({ title: 'Winter', kind: 'diary' }));
    const page = unwrap(
      await env.logs.saveNote({
        title: '',
        kind: 'page',
        bookId: book.id,
        pageDate: d('2026-12-08'),
      }),
    );
    expect(page.title).toBe('2026-12-08');
    unwrap(await env.logs.saveNote({ title: 'Snow', body: 'It snowed' }, page.id));
    const logs = await loadLogs(env.db, d('2026-12-09'));
    expect(logs.notes.map((l) => [l.note.id, l.preview])).toEqual([[note.id, 'Milk']]);
    expect(logs.diaries[0]).toMatchObject({ pages: 1, lastPage: '2026-12-08' });
    expect(logs.week.map((w) => w.pages)).toEqual([0, 0, 0, 0, 0, 1, 0]);
    const [saved] = await loadPages(env.db, book.id);
    expect(saved).toMatchObject({ title: 'Snow', kind: 'page', pageDate: '2026-12-08' });

    expect((await env.logs.saveNote({ title: 'x', kind: 'page' })).ok).toBe(false);
    expect(
      (
        await env.logs.saveNote({
          title: 'x',
          kind: 'page',
          bookId: note.id,
          pageDate: d('2026-12-08'),
        })
      ).ok,
    ).toBe(false);
  });

  it('keeps one outbox entry per note however often it is saved', async () => {
    const env = await setup();
    const note = unwrap(await env.logs.saveNote({ title: 'Long' }));
    for (let i = 0; i < 20; i++)
      unwrap(await env.logs.saveNote({ title: 'Long', body: `v${String(i)}` }, note.id));
    expect(env.count("sync_changelog WHERE entity_type = 'note'")).toBe(1);
  });

  it('puts a picture in the Trash when it leaves the text, and back when it returns', async () => {
    const env = await setup();
    const note = unwrap(await env.logs.saveNote({ title: 'Trip', format: 'markdown' }));
    const a = unwrap(
      await env.logs.addAttachment({ noteId: note.id, role: 'inline' }, file(300_000)),
    );
    const live = () => env.count('attachments WHERE deleted_at_utc IS NULL');
    const save = async (body: string) =>
      unwrap(await env.logs.saveNote({ title: 'Trip', body }, note.id));
    await save(`![Hill](azu:${a.id})`);
    expect(live()).toBe(1);
    expect((await loadLogs(env.db, d('2026-12-09'))).notes[0]?.thumb).toBe(THUMB);
    await save('no picture');
    expect(live()).toBe(0);
    await save(`![Hill](azu:${a.id})`);
    expect(live()).toBe(1);
  });
});

describe('files', () => {
  it('stores and reads back the bytes', async () => {
    const env = await setup();
    const p = await env.project();
    const f = file(400_000, '..\\..\\plan.pdf', 'application/pdf');
    const a = unwrap(await env.logs.addAttachment({ projectId: p.id, role: 'file' }, f));
    expect(a.name).toBe('plan.pdf');
    const chunks = await loadAttachmentChunks(env.db, a.id, a.chunkCount);
    expect(Buffer.concat((chunks ?? []).map((c) => Buffer.from(c, 'base64')))).toEqual(
      Buffer.alloc(400_000, 7),
    );
  });

  it('refuses what is too large, not a picture where one is needed, or turned off', async () => {
    const env = await setup();
    const p = await env.project();
    const owner = { projectId: p.id, role: 'file' } as const;
    expect((await env.logs.addAttachment(owner, file(ATTACHMENT.maxFile + 1))).ok).toBe(false);
    expect((await env.logs.addAttachment(owner, { ...file(400_000), chunks: ['AAAA'] })).ok).toBe(
      false,
    );
    expect(
      (
        await env.logs.addAttachment(
          { projectId: p.id, role: 'cover' },
          file(10, 'a.svg', 'image/svg+xml'),
        )
      ).ok,
    ).toBe(false);
    for (let i = 0; i < 6; i++)
      unwrap(await env.logs.addAttachment(owner, file(ATTACHMENT.maxFile)));
    expect((await env.logs.addAttachment(owner, file(10))).ok).toBe(false);
    unwrap(await env.projects.updateProject(p.id, { attachmentsOn: false }));
    expect((await env.logs.addAttachment(owner, file(10))).ok).toBe(false);
  });

  it('changes the cover and frees the old one after its time in the Trash', async () => {
    const env = await setup();
    const p = await env.project();
    const owner = { projectId: p.id, role: 'cover' } as const;
    unwrap(await env.logs.addAttachment(owner, file(1000)));
    unwrap(await env.logs.addAttachment(owner, file(2000)));
    expect(env.count('attachments WHERE deleted_at_utc IS NULL')).toBe(1);
    expect((await loadProjects(env.db))[0]?.coverThumb).toBe(THUMB);
    await purgeFiles(env.db, T0 + 29 * DAY);
    expect(env.count('attachment_chunks')).toBe(2);
    await purgeFiles(env.db, T0 + 31 * DAY);
    expect(env.count('attachment_chunks')).toBe(1);
    unwrap(await env.projects.removeCover(p.id));
    expect((await loadProjects(env.db))[0]?.coverThumb).toBe('');
  });
});

describe('projects', () => {
  it('deletes and restores a project with everything in it, and purges it whole', async () => {
    const env = await setup();
    const p = await env.project();
    const t = await env.add('Write', p.id);
    unwrap(await env.tasks.addSubtask(t.id, 'Draft'));
    const m = unwrap(
      await env.projects.createMilestone(p.id, {
        shortName: 'M1',
        start: d('2026-12-01'),
        end: d('2026-12-10'),
      }),
    );
    unwrap(await env.tasks.updateTask(t.id, { milestoneId: m.id }));
    const book = unwrap(
      await env.logs.saveNote({ title: 'Diary', kind: 'diary', projectId: p.id }),
    );
    const page = unwrap(
      await env.logs.saveNote({
        title: '',
        kind: 'page',
        bookId: book.id,
        pageDate: d('2026-12-08'),
      }),
    );
    unwrap(await env.logs.addAttachment({ noteId: page.id, role: 'inline' }, file(500)));
    unwrap(await env.logs.addAttachment({ projectId: p.id, role: 'file' }, file(500)));
    unwrap(await env.projects.saveLink(p.id, { url: 'example.com/a' }));

    const tables = [
      'projects',
      'tasks',
      'subtasks',
      'milestones',
      'notes',
      'attachments',
      'project_links',
    ];
    const live = () => tables.map((x) => env.count(`${x} WHERE deleted_at_utc IS NULL`));
    const before = live();
    unwrap(await env.projects.remove({ type: 'project', id: p.id }));
    expect(live()).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect((await loadTrash(env.db)).map((i) => i.title)).toEqual(['Launch']);
    unwrap(await env.projects.restore({ type: 'project', id: p.id }));
    expect(live()).toEqual(before);
    const page2 = await loadProjectPage(env.db, p.id);
    expect(page2).toMatchObject({
      steps: { [t.id]: { done: 0, total: 1 } },
      files: [{ name: 'photo.jpg' }],
      links: [{ title: 'example.com', url: 'https://example.com/a' }],
      logs: [{ pages: 1 }],
      view: { next: 'Write', milestones: [{ openTasks: 1, done: false }] },
    });

    unwrap(await env.projects.remove({ type: 'project', id: p.id }));
    await purgeDeleted(env.db, T0 + 31 * DAY);
    expect(tables.map((x) => env.count(x))).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(env.count('attachment_chunks')).toBe(0);
  });

  it('keeps what was deleted before the project in the Trash, and restores parents first', async () => {
    const env = await setup();
    const p = await env.project();
    const n = unwrap(await env.logs.saveNote({ title: 'Old', projectId: p.id }));
    unwrap(await env.projects.remove({ type: 'note', id: n.id }));
    unwrap(await env.projects.remove({ type: 'project', id: p.id }));
    expect((await env.projects.restore({ type: 'note', id: n.id })).ok).toBe(false);
    unwrap(await env.projects.restore({ type: 'project', id: p.id }));
    expect(await loadNotes(env.db)).toHaveLength(0);
    unwrap(await env.projects.restore({ type: 'note', id: n.id }));
    expect(await loadNotes(env.db)).toHaveLength(1);
  });

  it('refuses dates that leave a task out, and says which', async () => {
    const env = await setup();
    const p = await env.project();
    unwrap(
      await env.tasks.createTask({
        title: 'Late',
        projectId: p.id,
        schedule: {
          kind: 'once',
          horizon: 'dated',
          date: d('2026-12-30'),
          startTime: null,
          endTime: null,
        },
      }),
    );
    const r = await env.projects.updateProject(p.id, {
      dates: { start: d('2026-12-01'), end: d('2026-12-20') },
    });
    expect(r).toMatchObject({
      ok: false,
      error: { kind: 'range_conflict', conflicts: [{ reason: '“Late” is outside those dates.' }] },
    });
  });

  it('marks a milestone as reached, and a deleted one comes back with its tasks', async () => {
    const env = await setup();
    const p = await env.project();
    const m = unwrap(
      await env.projects.createMilestone(p.id, {
        shortName: 'M1',
        start: d('2026-12-01'),
        end: d('2026-12-10'),
      }),
    );
    const t = await env.add('Write', p.id);
    unwrap(await env.tasks.updateTask(t.id, { milestoneId: m.id }));
    unwrap(await env.projects.setMilestoneDone(m.id, true));
    const view = async () => (await loadProjects(env.db))[0]?.milestones ?? [];
    expect(await view()).toMatchObject([{ done: true, openTasks: 1 }]);
    unwrap(await env.projects.remove({ type: 'milestone', id: m.id }));
    expect(await view()).toEqual([]);
    unwrap(await env.tasks.updateTask(t.id, { title: 'Write it' }));
    unwrap(await env.projects.restore({ type: 'milestone', id: m.id }));
    expect(await view()).toMatchObject([{ openTasks: 1 }]);
  });
});

describe('sync of files and logs', () => {
  async function filled(seed: number) {
    const env = await setup(seed);
    const p = await env.project();
    const book = unwrap(
      await env.logs.saveNote({ title: 'Diary', kind: 'diary', projectId: p.id }),
    );
    unwrap(
      await env.logs.saveNote({
        title: '',
        kind: 'page',
        bookId: book.id,
        pageDate: d('2026-12-08'),
      }),
    );
    const a = unwrap(
      await env.logs.addAttachment({ projectId: p.id, role: 'file' }, file(500_000)),
    );
    return { env, p, book, a };
  }

  it('brings a file with its bytes to another device over the cloud', async () => {
    const { env, a } = await filled(1);
    await startCloudSync(env.db, 'a', 'merge', [], 1);
    expect(await cloudPendingCount(env.db)).toBe(4);
    const batches = await env.upload('a');
    expect(batches.length).toBe(3); // the rows, then three parts two at a time
    const b = await setup(2);
    await startCloudSync(b.db, 'b', 'merge', batches, 1);
    expect(await loadAttachmentChunks(b.db, a.id, a.chunkCount)).toEqual(
      await loadAttachmentChunks(env.db, a.id, a.chunkCount),
    );
    expect(await missingChunkIds(b.db)).toEqual([]);
    // The same again changes nothing; only a new edit goes out next time.
    expect(await applyCloudBatches(b.db, batches)).toBe(0);
    unwrap(await env.projects.updateProject(a.projectId as EntityId, { title: 'Launch 2' }));
    const next = await env.upload('a');
    expect(next.flatMap((x) => x.changes).map((c) => c.entityType)).toEqual(['project']);
  });

  it('keeps the parts it was given before "use the cloud data" replaced the rows', async () => {
    const { env, a } = await filled(1);
    await startCloudSync(env.db, 'a', 'merge', [], 1);
    const batches = await env.upload('a');
    const b = await filled(2);
    const [rows] = batches;
    await storeChunks(
      b.env.db,
      batches.flatMap((x) => x.changes),
    );
    await startCloudSync(b.env.db, 'b', 'use_cloud', rows ? [rows] : [], 1);
    expect(await loadAttachmentChunks(b.env.db, a.id, a.chunkCount)).not.toBeNull();
    await purgeFiles(b.env.db, T0);
    expect(b.env.count('attachment_chunks')).toBe(a.chunkCount);
  });

  it('names the parts a merge still needs', async () => {
    const { env, a } = await filled(1);
    const b = await setup(2);
    await applyRemoteChanges(b.db, await allChanges(env.db));
    const need = await missingChunkIds(b.db);
    expect(need).toHaveLength(a.chunkCount);
    expect(await loadAttachmentChunks(b.db, a.id, a.chunkCount)).toBeNull();
    const part = await chunkChange(env.db, need[1] ?? '');
    if (part) await applyRemoteChanges(b.db, [part]);
    expect(await missingChunkIds(b.db)).toEqual([need[0], need[2]]);
  });

  it('refuses a part that is not what it says, and tells an old app to update', async () => {
    const { env, a } = await filled(1);
    const part = await chunkChange(env.db, `${a.id}:0`);
    if (!part) throw new Error('no part');
    const b = await setup(2);
    for (const row of [
      { ...part.row, data: '<svg>' },
      { ...part.row, seq: 1 },
    ])
      await expect(storeChunks(b.db, [{ ...part, row }])).rejects.toThrow('not readable');
    await expect(
      applyRemoteChanges(b.db, [{ ...part, entityType: 'something_new' }]),
    ).rejects.toThrow('Update the app');
  });
});

describe('from beta 9', () => {
  /** A database as beta 9 (schema 4) left it. */
  function beta9() {
    const raw = openDb();
    const target = migrationTarget(raw);
    const old = loadMigrations().filter((m) => m.version <= 4);
    expect(runMigrations(target, old, sha256, T0).kind).toBe('ok');
    const hlc = '1796819733543-0000-abcd';
    raw.exec(`
      INSERT INTO device_state (id, device_id, last_hlc) VALUES (1, 'abcd', '${hlc}');
      INSERT INTO projects (id, title, start_date, status, created_at_utc, updated_at_utc, hlc)
        VALUES ('p', 'Home', '2026-12-01', 'active', 1, 1, '${hlc}');
      INSERT INTO milestones (id, project_id, short_name, start_date, end_date, sort_key, created_at_utc, updated_at_utc, hlc)
        VALUES ('m', 'p', 'M1', '2026-12-01', '2026-12-02', '000000', 1, 1, '${hlc}');
      INSERT INTO notes (id, project_id, title, body, pinned, created_at_utc, updated_at_utc, hlc)
        VALUES ('n', 'p', 'Old', '# kept *as is*', 1, 1, 1, '${hlc}');`);
    return { raw, target };
  }

  it('upgrades and shows every note as it was', async () => {
    const { raw, target } = beta9();
    expect(runMigrations(target, loadMigrations(), sha256, T0)).toEqual({
      kind: 'ok',
      applied: [5, 6],
    });
    const db = nodeExecutor(raw);
    expect(await loadNotes(db)).toMatchObject([
      {
        title: 'Old',
        body: '# kept *as is*',
        format: 'plain',
        kind: 'note',
        pinned: true,
        projectId: 'p',
      },
    ]);
    expect((await loadLogs(db, d('2026-12-09'))).notes[0]?.preview).toBe('# kept *as is*');
    expect(await loadProjects(db)).toMatchObject([
      {
        project: { attachmentsOn: true, diariesOn: true, coverId: null },
        milestones: [{ done: false }],
      },
    ]);
  });

  it('restores a beta 9 backup, which has none of the new tables', async () => {
    const env = await setup();
    const files = unzipSync(exportBackup(migrationTarget(env.raw), 'x', T0));
    const old = beta9();
    const manifest = JSON.parse(strFromU8(files['manifest.json'] ?? new Uint8Array())) as {
      schemaVersion: number;
      files: Record<string, { sha256: string; rows: number }>;
    };
    manifest.schemaVersion = 4;
    for (const t of ['attachments', 'attachment_chunks', 'project_links']) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete files[`data/${t}.jsonl`];
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete manifest.files[`data/${t}.jsonl`];
    }
    for (const t of ['projects', 'milestones', 'notes']) {
      const rows = old.raw.prepare(`SELECT * FROM ${t}`).all();
      const body = rows.map((r) => `${JSON.stringify(r)}\n`).join('');
      files[`data/${t}.jsonl`] = strToU8(body);
      manifest.files[`data/${t}.jsonl`] = { sha256: sha256(body), rows: rows.length };
    }
    files['manifest.json'] = strToU8(JSON.stringify(manifest));
    restoreBackup(migrationTarget(env.raw), zipSync(files), T0);
    expect((await loadNotes(env.db)).map((n) => [n.title, n.format])).toEqual([['Old', 'plain']]);
  });

  it('takes the rows of a device still on beta 9, and keeps what they lack', async () => {
    const env = await setup();
    const p = await env.project();
    unwrap(await env.projects.updateProject(p.id, { diariesOn: false }));
    const [change] = (await allChanges(env.db)).filter((c) => c.entityType === 'project');
    if (!change) throw new Error('no project');
    const hlc = '2796819733543-0000-abcd';
    const added = ['cover_id', 'attachments_on', 'diaries_on'];
    const row = Object.fromEntries(Object.entries(change.row).filter(([k]) => !added.includes(k)));
    await applyRemoteChanges(env.db, [
      { ...change, hlc, row: { ...row, title: 'Renamed', hlc }, fields: { title: hlc } },
    ]);
    expect((await loadProjects(env.db))[0]?.project).toMatchObject({
      title: 'Renamed',
      diariesOn: false,
    });
  });

  it('carries files through a backup', async () => {
    const env = await setup();
    const p = await env.project();
    const a = unwrap(
      await env.logs.addAttachment({ projectId: p.id, role: 'file' }, file(400_000)),
    );
    const archive = exportBackup(migrationTarget(env.raw), 'x', T0);
    const b = await setup(2);
    restoreBackup(migrationTarget(b.raw), archive, T0);
    expect(await loadAttachmentChunks(b.db, a.id, a.chunkCount)).toEqual(
      await loadAttachmentChunks(env.db, a.id, a.chunkCount),
    );
  });
});
