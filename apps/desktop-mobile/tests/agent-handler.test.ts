import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_TOOLS, runAgentTool, type AgentOutcome } from '@azu/app-shell';
import { NOT_FIRST_USE } from '@azu/storage-sqlite';
import type { AgentLevel, AzuApi } from '@azu/ui';
import { testApi } from './support.js';

interface CatalogTool {
  readonly name: string;
  readonly level: AgentLevel;
  readonly inputSchema: { readonly properties: Record<string, unknown> };
}

const CATALOG = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '..', 'src-tauri', 'crates', 'azu-agents', 'src', 'tools.json'),
    'utf8',
  ),
) as CatalogTool[];

async function setup() {
  const t = await testApi();
  const call = (tool: string, args: unknown = {}, level: AgentLevel = 'full') =>
    runAgentTool(t.api, tool, args, level);
  const changes = () =>
    (
      t.raw
        // What the app records by itself at start is no change by an agent.
        .prepare(`SELECT count(*) AS n FROM sync_changelog WHERE ${NOT_FIRST_USE}`)
        .get() as { n: number }
    ).n;
  const tables = () =>
    (
      t.raw.prepare('SELECT DISTINCT entity_type AS t FROM sync_changelog ORDER BY t').all() as {
        t: string;
      }[]
    ).map((r) => r.t);
  return { ...t, call, changes, tables };
}

function data(o: AgentOutcome): Record<string, unknown> {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.data;
}

const task = (o: AgentOutcome) => data(o)['task'] as Record<string, unknown>;
const id = (o: Record<string, unknown>) => String(o['id']);

describe('the catalog and the handler', () => {
  it('cover the same tools at the same levels', () => {
    expect(Object.keys(AGENT_TOOLS).sort()).toEqual(CATALOG.map((t) => t.name).sort());
    for (const t of CATALOG) expect(AGENT_TOOLS[t.name]?.level, t.name).toBe(t.level);
  });

  it('read every argument the catalog offers', async () => {
    // A field the handler forgot would be refused as unknown.
    const { call } = await setup();
    for (const t of CATALOG) {
      for (const field of Object.keys(t.inputSchema.properties)) {
        const r = await call(t.name, { [field]: 12.5 });
        expect(r.ok ? '' : r.message, `${t.name}.${field}`).not.toContain('unknown field');
      }
    }
  });
});

describe('tool calls', () => {
  it('create a task through TaskService, with its sync changes', async () => {
    const { call, changes, api, reminderChanges } = await setup();
    const before = changes();
    const made = task(
      await call('create_task', {
        title: '  Buy milk  ',
        date: '2026-12-10',
        time: '18:00',
        reminders: [{ type: 'before_start', minutes_before: 15 }],
        subtasks: ['Semi-skimmed', 'Oat'],
        request_id: 'abc',
      }),
    );
    expect(made['title']).toBe('Buy milk');
    expect(made['time']).toBe('18:00');
    expect(changes()).toBeGreaterThan(before);
    const detail = await api.task(id(made) as never);
    expect(detail?.subtasks.map((s) => s.text)).toEqual(['Semi-skimmed', 'Oat']);
    expect(detail?.reminders).toHaveLength(1);
    expect(reminderChanges.flat()).toContain(id(made));
  });

  it('set reminders at the end and after the start', async () => {
    const { call, api } = await setup();
    const made = task(
      await call('create_task', {
        title: 'Run',
        repeat_days: ['mon'],
        time: '07:00',
        end_time: '08:00',
        reminders: [{ type: 'at_end' }, { type: 'after_start', minutes_after: 10 }],
      }),
    );
    expect((await api.task(id(made) as never))?.reminders.map((r) => r.trigger)).toEqual([
      { mode: 'at_due' },
      { mode: 'minutes_after', offsetMinutes: 10 },
    ]);
    for (const bad of [
      { type: 'after_start' },
      { type: 'at_start', minutes_after: 5 },
      { type: 'after_start', minutes_after: 0 },
    ])
      expect((await call('add_reminder', { task_id: id(made), ...bad })).ok).toBe(false);
  });

  it('change nothing when a call is refused', async () => {
    const { call, changes } = await setup();
    const before = changes();
    const missing = '01890000-0000-7000-8000-000000000000';
    for (const args of [
      {},
      { title: '' },
      { title: 'x'.repeat(301) },
      { title: 'x', date: '2026-02-30' },
      { title: 'x', time: '10:00' },
      { title: 'x', date: '2026-12-10', time: '10:00', end_time: '09:00' },
      { title: 'x', date: '2026-12-10', reminders: [{ type: 'at_start' }] },
      { title: 'x', reminders: [{ type: 'at_time', time: '09:00' }] },
      { title: 'x', repeat_days: ['mon'], subtasks: ['a'] },
      { title: 'x', subtasks: ['   '] },
      { title: 'x', project_id: missing },
      { title: 'x', milestone_id: missing },
      { title: 'x', password: 'y' },
      { title: 'x', project_id: 'not-an-id' },
    ]) {
      const r = await call('create_task', args);
      expect(r.ok, JSON.stringify(args)).toBe(false);
    }
    expect(await call('create_task', 'title')).toMatchObject({ ok: false, code: 'validation' });
    expect(changes()).toBe(before);
  });

  it('refuse tools above the connection level, and unknown ones', async () => {
    const { call, changes } = await setup();
    const made = task(await call('create_task', { title: 'Keep me' }));
    const before = changes();
    expect(await call('create_task', { title: 'x' }, 'read')).toMatchObject({ code: 'forbidden' });
    expect(await call('trash_task', { task_id: id(made) }, 'edit')).toMatchObject({
      code: 'forbidden',
    });
    expect(await call('list_inbox', {}, 'owner' as AgentLevel)).toMatchObject({
      code: 'forbidden',
    });
    expect(await call('constructor')).toMatchObject({ code: 'unknown_tool' });
    expect(changes()).toBe(before);
    expect((await call('list_inbox', {}, 'read')).ok).toBe(true);
  });

  it('update only the given fields', async () => {
    const { call } = await setup();
    const made = task(
      await call('create_task', {
        title: 'Report',
        date: '2026-12-10',
        time: '09:00',
        end_time: '10:00',
        notes: 'draft',
      }),
    );
    const task_id = id(made);
    const moved = task(await call('update_task', { task_id, date: '2026-12-12' }));
    expect(moved).toMatchObject({ date: '2026-12-12', time: '09:00', end_time: '10:00' });
    const untimed = task(await call('update_task', { task_id, time: null }));
    expect(untimed['time']).toBeUndefined();
    expect(untimed['end_time']).toBeUndefined();
    const spanning = task(
      await call('update_task', { task_id, end_date: '2026-12-15', due_time: '17:00' }),
    );
    expect(spanning).toMatchObject({ date: '2026-12-12', end_date: '2026-12-15' });
    const inbox = task(await call('update_task', { task_id, date: null }));
    expect(inbox['date']).toBeUndefined();
    expect(data(await call('get_task', { task_id }))['task']).toMatchObject({ notes: 'draft' });
    expect(await call('update_task', { task_id })).toMatchObject({ code: 'validation' });
    expect(await call('update_task', { task_id, repeat_days: ['mon'] })).toMatchObject({
      code: 'validation',
    });
  });

  it('complete and reopen with XP', async () => {
    const { call, tables } = await setup();
    const task_id = id(task(await call('create_task', { title: 'Ship' })));
    const done = data(await call('complete_task', { task_id }));
    expect(done['xp_today']).toBeGreaterThan(0);
    expect(tables()).toContain('xp_award');
    expect(data(await call('reopen_task', { task_id }))['xp_today']).toBe(0);
  });

  it('check habits off on due days only', async () => {
    const { call } = await setup();
    // 2026-12-09 is a Wednesday.
    const habit = task(await call('create_task', { title: 'Run', repeat_days: ['wed'] }));
    const task_id = id(habit);
    expect((await call('set_habit_day', { task_id, state: 'done' })).ok).toBe(true);
    expect(
      await call('set_habit_day', { task_id, state: 'done', date: '2026-12-10' }),
    ).toMatchObject({ code: 'validation' });
    expect((await call('set_habit_day', { task_id, state: 'clear' })).ok).toBe(true);
    expect(await call('complete_task', { task_id })).toMatchObject({ code: 'validation' });
    const listed = data(await call('list_habits'))['habits'] as unknown[];
    expect(listed).toHaveLength(1);
  });

  it('handle projects, milestones and project tasks', async () => {
    const { call } = await setup();
    const project = data(await call('create_project', { title: 'Launch', end_date: '2026-12-31' }))[
      'project'
    ] as Record<string, unknown>;
    const project_id = id(project);
    const milestone = data(
      await call('create_milestone', {
        project_id,
        short_name: 'M1',
        start_date: '2026-12-10',
        end_date: '2026-12-20',
      }),
    )['milestone'] as Record<string, unknown>;
    const made = task(
      await call('create_task', {
        title: 'Brief',
        project_id,
        milestone_id: id(milestone),
        date: '2026-12-12',
      }),
    );
    expect(made).toMatchObject({ project: 'Launch', milestone_id: id(milestone) });
    expect(await call('create_task', { title: 'x', project_id, date: '2027-01-05' })).toMatchObject(
      {
        code: 'validation',
      },
    );
    const inProject = data(await call('list_project_tasks', { project_id }));
    expect(inProject['total']).toBe(1);
    const listed = data(await call('list_projects'))['projects'] as Record<string, unknown>[];
    expect(listed[0]).toMatchObject({ title: 'Launch', open_tasks: 1 });
  });

  it('write, edit, trash and restore notes', async () => {
    const { call, tables } = await setup();
    const note = data(await call('create_note', { title: 'Ideas', body: 'one' }))['note'] as Record<
      string,
      unknown
    >;
    const note_id = id(note);
    await call('update_note', { note_id, pinned: true });
    expect(data(await call('get_note', { note_id }))['note']).toMatchObject({
      body: 'one',
      pinned: true,
    });
    expect(data(await call('list_notes', { query: 'ONE' }))['total']).toBe(1);
    expect((await call('trash_note', { note_id })).ok).toBe(true);
    expect(await call('get_note', { note_id })).toMatchObject({ code: 'not_found' });
    expect((await call('restore_note', { note_id })).ok).toBe(true);
    expect((await call('restore_note', { note_id })).ok).toBe(true);
    expect(tables()).toContain('note');
  });

  it('move a task to Trash and back, never deleting the row', async () => {
    const { call, raw } = await setup();
    const task_id = id(
      task(
        await call('create_task', {
          title: 'Old',
          date: '2026-12-10',
          reminders: [{ type: 'at_time', time: '09:00' }],
        }),
      ),
    );
    const detail = data(await call('get_task', { task_id }));
    const reminder = (detail['reminders'] as Record<string, unknown>[])[0] ?? {};
    expect((await call('remove_reminder', { task_id, reminder_id: id(reminder) })).ok).toBe(true);
    expect((await call('trash_task', { task_id })).ok).toBe(true);
    expect(data(await call('list_trash'))['total']).toBe(1);
    expect(raw.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual({ n: 1 });
    expect((await call('restore_task', { task_id })).ok).toBe(true);
    expect(data(await call('list_trash'))['total']).toBe(0);
  });

  it('finish a task with open subtasks only when told to finish those too', async () => {
    const { call } = await setup();
    const task_id = id(task(await call('create_task', { title: 'Move', date: '2026-12-09' })));
    data(await call('add_subtask', { task_id, text: 'Pack' }));
    const refused = await call('complete_task', { task_id });
    expect(refused).toMatchObject({ ok: false, code: 'open_subtasks' });
    expect(JSON.stringify(refused)).toContain('Pack');
    expect(task(await call('get_task', { task_id }))).toMatchObject({ done: false });
    expect((await call('complete_task', { task_id, include_subtasks: true })).ok).toBe(true);
    expect(task(await call('get_task', { task_id }))).toMatchObject({ done: true });
  });

  it('run a whole project: stage, milestone, link, diary and page', async () => {
    const { call } = await setup();
    const project_id = id(
      data(await call('create_project', { title: 'Launch' }))['project'] as Record<string, unknown>,
    );
    const task_id = id(task(await call('create_task', { title: 'Brief', project_id })));
    expect(task(await call('set_task_stage', { task_id, stage: 'doing' }))).toMatchObject({
      in_progress: true,
    });
    expect(await call('set_task_stage', { task_id, stage: 'done' })).toMatchObject({ ok: false });
    expect(await call('add_link', { project_id, url: 'javascript:alert(1)' })).toMatchObject({
      ok: false,
    });
    const link = data(await call('add_link', { project_id, url: 'example.com/plan' }))[
      'link'
    ] as Record<string, unknown>;
    expect(link['url']).toBe('https://example.com/plan');
    const diary = data(await call('create_note', { title: 'Days', kind: 'diary', project_id }))[
      'note'
    ] as Record<string, unknown>;
    data(await call('add_diary_page', { diary_id: id(diary), body: 'Snow **today**' }));
    const pages = data(await call('list_notes', { diary_id: id(diary) }));
    expect(pages['total']).toBe(1);
    // A page belongs to its diary, so the plain list does not repeat it.
    expect(data(await call('list_notes'))['total']).toBe(1);
    data(await call('update_project', { project_id, title: 'Launch day' }));
    expect(data(await call('get_project', { project_id }))).toMatchObject({
      project: { title: 'Launch day', open_tasks: 1 },
      logs: [{ title: 'Days', kind: 'diary' }],
      links: [{ url: 'https://example.com/plan' }],
    });
    expect((await call('trash_item', { type: 'link', id: id(link) }, 'edit')).ok).toBe(false);
    data(await call('trash_item', { type: 'project', id: project_id }));
    expect(await call('get_project', { project_id })).toMatchObject({ code: 'not_found' });
    data(await call('restore_item', { type: 'project', id: project_id }));
    expect(data(await call('get_project', { project_id }))['links']).toHaveLength(1);
  });

  it('answer every read tool', async () => {
    const { call } = await setup();
    for (const [name, args] of [
      ['get_day', {}],
      ['get_day_loads', { from: '2026-12-09', days: 3 }],
      ['list_inbox', {}],
      ['search_tasks', { query: 'x' }],
      ['list_projects', {}],
      ['get_stats', { history_days: 3 }],
      ['list_notes', {}],
      ['list_trash', {}],
    ] as const)
      expect((await call(name, args)).ok, name).toBe(true);
    expect(data(await call('get_stats', { history_days: 3 }))['xp_by_day']).toHaveLength(3);
  });

  it('report a database failure without details', async () => {
    const broken = {
      inbox: () => Promise.reject(new Error('disk I/O error at C:/secret')),
      projects: () => Promise.resolve([]),
    } as unknown as AzuApi;
    const r = await runAgentTool(broken, 'list_inbox', {}, 'read');
    expect(r).toMatchObject({ ok: false, code: 'internal' });
    expect(JSON.stringify(r)).not.toContain('secret');
  });
});

describe('after the write', () => {
  const broken = () => Promise.reject(new Error('disk read failed'));

  it('a failing read does not turn a saved change into a failure', async () => {
    const { api, call } = await setup();
    const made = id(task(await call('create_task', { title: 'a', date: '2026-12-09' })));
    api.projects = broken;
    api.stats = broken;
    expect((await call('create_task', { title: 'b' })).ok).toBe(true);
    expect((await call('update_task', { task_id: made, title: 'c' })).ok).toBe(true);
    expect((await call('complete_task', { task_id: made })).ok).toBe(true);
    data(await call('trash_task', { task_id: made }));
    expect((await call('restore_task', { task_id: made })).ok).toBe(true);
  });

  it('an unexpected error in a write says it may have been applied', async () => {
    const { api, call } = await setup();
    api.createTask = broken;
    api.inbox = broken;
    expect(await call('create_task', { title: 'a' })).toMatchObject({ code: 'maybe_applied' });
    expect(await call('list_inbox')).toMatchObject({ code: 'internal' });
  });
});

describe('long lists', () => {
  it('cut projects and milestones at the limit and shorten descriptions', async () => {
    const { call } = await setup();
    for (const title of ['one', 'two'])
      data(await call('create_project', { title, description: 'd'.repeat(500) }));
    const out = data(await call('list_projects', { limit: 1 }));
    const [first] = out['projects'] as { id: string; description: string }[];
    expect(out).toMatchObject({ total: 2, truncated: true });
    expect(first?.description.length).toBeLessThan(250);
    const none = data(await call('list_milestones', { project_id: first?.id, limit: 1 }));
    expect(none).toMatchObject({ total: 0, truncated: false });
  });

  it('says when a day has more than it lists', async () => {
    const { call } = await setup();
    expect(data(await call('get_day'))['truncated']).toBe(false);
    for (let i = 0; i < 201; i++)
      data(await call('create_task', { title: `t${i}`, date: '2026-12-09' }));
    const day = data(await call('get_day'));
    expect(day['truncated']).toBe(true);
    expect(day['anytime']).toHaveLength(200);
  });
});
