import { describe, expect, it } from 'vitest';
import {
  newSyncMeta,
  parseCivilDate,
  parseWallTime,
  TaskService,
  unwrap,
  weekdayMaskFromDays,
  type CivilDate,
  type Project,
  type TaskSchedule,
  type WallTime,
} from '@azu/core';
import { loadToday, purgeDeleted, TRASH_RETENTION_MS } from '../src/index.js';
import { freshStore, T0 } from './support.js';

const d = (s: string): CivilDate => unwrap(parseCivilDate(s));
const t = (s: string): WallTime => unwrap(parseWallTime(s));
const today = d('2026-12-09'); // Wednesday; T0 is 09:00 UTC that day

async function setup() {
  const env = await freshStore();
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => t('00:00'),
  });
  const count = (sql: string, ...p: (string | number)[]) =>
    (env.raw.prepare(sql).get(...p) as { n: number }).n;
  const totalXp = () => count('SELECT COALESCE(SUM(xp), 0) AS n FROM xp_awards WHERE revoked = 0');
  return { ...env, service, count, totalXp };
}

async function addProject(
  env: Awaited<ReturnType<typeof setup>>,
  end: CivilDate | null = d('2026-12-31'),
): Promise<Project> {
  return env.store.runInTransaction(async (uow) => {
    const p: Project = {
      ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
      id: env.ids.newId(),
      title: 'Home',
      description: '',
      dates: { start: d('2026-12-01'), end },
      status: 'active',
      colorToken: 'indigo',
      iconToken: 'folder',
      coverId: null,
      attachmentsOn: true,
      diariesOn: true,
    };
    await uow.putProject(p);
    return p;
  });
}

const dated = (date = today, startTime: WallTime | null = null): TaskSchedule => ({
  kind: 'once',
  horizon: 'dated',
  date,
  startTime,
  endTime: null,
});
const habit = (...days: (0 | 1 | 2 | 3 | 4 | 5 | 6)[]): TaskSchedule => ({
  kind: 'recurring',
  horizon: 'flexible',
  weekdays: unwrap(weekdayMaskFromDays(days)),
  activeDateRange: null,
});

describe('changelog outbox', () => {
  it('adds exactly one changelog row per written row, in the same transaction', async () => {
    const env = await setup();
    const before = env.count('SELECT COUNT(*) AS n FROM sync_changelog');
    const task = unwrap(await env.service.createTask({ title: 'a', schedule: dated() }));
    expect(env.count('SELECT COUNT(*) AS n FROM sync_changelog') - before).toBe(1);
    await env.service.setCompleted(task.id, true); // task row + xp award row
    expect(env.count('SELECT COUNT(*) AS n FROM sync_changelog') - before).toBe(3);
    const rows = env.raw
      .prepare('SELECT entity_type, entity_id, hlc FROM sync_changelog ORDER BY seq')
      .all() as { entity_type: string; hlc: string }[];
    expect(rows.map((r) => r.entity_type)).toEqual(['task', 'task', 'xp_award']);
    const hlcs = rows.map((r) => r.hlc);
    expect([...hlcs].sort()).toEqual(hlcs); // strictly increasing HLCs
    expect(new Set(hlcs).size).toBe(hlcs.length);
  });

  it('rolls back the row and its changelog together', async () => {
    const env = await setup();
    const before = env.count('SELECT COUNT(*) AS n FROM sync_changelog');
    await expect(
      env.store.runInTransaction(async (uow) => {
        await uow.putTask({
          ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
          id: env.ids.newId(),
          title: 'x',
          description: '',
          projectId: null,
          schedule: dated(),
          pinnedTimezone: null,
          status: 'pending',
          completedAtUtc: null,
          effort: null,
          sortKey: '',
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(env.count('SELECT COUNT(*) AS n FROM sync_changelog')).toBe(before);
    expect(env.count('SELECT COUNT(*) AS n FROM tasks')).toBe(0);
  });
});

describe('soft delete and restore (§6.5)', () => {
  it('deletes a project subtree as a unit and restores only what it deleted', async () => {
    const env = await setup();
    const project = await addProject(env);
    const a = unwrap(
      await env.service.createTask({ title: 'a', schedule: dated(), projectId: project.id }),
    );
    const b = unwrap(
      await env.service.createTask({ title: 'b', schedule: habit(3), projectId: project.id }),
    );
    const sub = unwrap(await env.service.addSubtask(a.id, 'step'));
    await env.service.setOccurrence(b.id, today, 'done');
    // Deleted on its own before the project: must stay deleted after restore.
    const c = unwrap(
      await env.service.createTask({ title: 'c', schedule: dated(), projectId: project.id }),
    );
    await env.service.deleteTask(c.id);

    await env.store.runInTransaction((uow) =>
      uow.softDeleteTree({ type: 'project', id: project.id }),
    );
    const live = (table: string) =>
      env.count(`SELECT COUNT(*) AS n FROM ${table} WHERE deleted_at_utc IS NULL`);
    expect([live('projects'), live('tasks'), live('subtasks'), live('task_occurrences')]).toEqual([
      0, 0, 0, 0,
    ]);
    expect(
      env.count('SELECT COUNT(*) AS n FROM tasks WHERE deleted_by_cascade_of = ?', project.id),
    ).toBe(2);
    expect(
      env.count('SELECT COUNT(*) AS n FROM subtasks WHERE deleted_by_cascade_of = ?', project.id),
    ).toBe(1);

    await env.store.runInTransaction((uow) => uow.restoreTree({ type: 'project', id: project.id }));
    expect(live('projects')).toBe(1);
    const liveTasks = (
      env.raw.prepare('SELECT id FROM tasks WHERE deleted_at_utc IS NULL').all() as { id: string }[]
    )
      .map((r) => r.id)
      .sort();
    expect(liveTasks).toEqual([a.id, b.id].sort());
    expect(
      env.count(
        'SELECT COUNT(*) AS n FROM subtasks WHERE id = ? AND deleted_at_utc IS NULL',
        sub.id,
      ),
    ).toBe(1);
    expect(live('task_occurrences')).toBe(1);
    expect(
      env.count(
        'SELECT COUNT(*) AS n FROM tasks WHERE id = ? AND deleted_at_utc IS NOT NULL',
        c.id,
      ),
    ).toBe(1); // deleted on its own
  });

  it('Undo of a task delete restores its subtask XP (taken because it was < 24 h old)', async () => {
    const env = await setup();
    const task = unwrap(await env.service.createTask({ title: 'a', schedule: dated() }));
    const s = unwrap(await env.service.addSubtask(task.id, 'one'));
    await env.service.setSubtaskDone(task.id, s.id, true);
    expect(env.totalXp()).toBe(5);
    await env.service.deleteTask(task.id);
    expect(env.totalXp()).toBe(0);
    await env.service.restoreTask(task.id);
    expect(env.totalXp()).toBe(5);
  });
});

describe('purge (§6.5)', () => {
  it('removes old tombstones children-first and keeps XP history', async () => {
    const env = await setup();
    const project = await addProject(env);
    const a = unwrap(
      await env.service.createTask({ title: 'a', schedule: dated(), projectId: project.id }),
    );
    await env.service.addSubtask(a.id, 'step');
    await env.service.setCompleted(a.id, true, true);
    await env.store.runInTransaction((uow) =>
      uow.softDeleteTree({ type: 'project', id: project.id }),
    );
    expect(await purgeDeleted(env.db, T0 + TRASH_RETENTION_MS - 1)).toBe(0); // too young
    expect(await purgeDeleted(env.db, T0 + TRASH_RETENTION_MS + 1)).toBe(3);
    expect(env.count('SELECT COUNT(*) AS n FROM projects')).toBe(0);
    expect(env.count('SELECT COUNT(*) AS n FROM tasks')).toBe(0);
    expect(env.count('SELECT COUNT(*) AS n FROM xp_awards')).toBe(2);
  });
  it('never purges a parent something live still references', async () => {
    const env = await setup();
    const project = await addProject(env);
    const a = unwrap(
      await env.service.createTask({ title: 'a', schedule: dated(), projectId: project.id }),
    );
    // Only the project row is tombstoned (not via cascade): its live task must keep it.
    env.raw.prepare('UPDATE projects SET deleted_at_utc = 1 WHERE id = ?').run(project.id);
    await purgeDeleted(env.db, T0 + TRASH_RETENTION_MS * 2);
    expect(env.count('SELECT COUNT(*) AS n FROM projects')).toBe(1);
    expect(env.count('SELECT COUNT(*) AS n FROM tasks WHERE id = ?', a.id)).toBe(1);
  });
});

describe('XP through the service', () => {
  it('completes, reopens and re-completes with one award row', async () => {
    const env = await setup();
    const task = unwrap(await env.service.createTask({ title: 'a', schedule: dated() }));
    await env.service.setCompleted(task.id, true);
    expect(env.totalXp()).toBe(20);
    await env.service.setCompleted(task.id, false);
    expect(env.totalXp()).toBe(0);
    await env.service.setCompleted(task.id, true);
    expect(env.totalXp()).toBe(20);
    expect(env.count('SELECT COUNT(*) AS n FROM xp_awards')).toBe(1);
  });
  it('awards habits for today only, and the Daily Sweep with two due habits', async () => {
    const env = await setup();
    const h1 = unwrap(await env.service.createTask({ title: 'h1', schedule: habit(3) }));
    const h2 = unwrap(await env.service.createTask({ title: 'h2', schedule: habit(3, 4) }));
    await env.service.setOccurrence(h1.id, d('2026-12-02'), 'done'); // back-fill: recorded, 0 XP
    expect(env.totalXp()).toBe(0);
    await env.service.setOccurrence(h1.id, today, 'done');
    expect(env.totalXp()).toBe(15);
    await env.service.setOccurrence(h2.id, today, 'done');
    expect(env.totalXp()).toBe(15 + 15 + 30);
    await env.service.setOccurrence(h2.id, today, null); // un-check: revokes h2 and the sweep
    expect(env.totalXp()).toBe(15);
    expect(
      env.count(
        'SELECT COUNT(*) AS n FROM task_occurrences WHERE task_id = ? AND deleted_at_utc IS NOT NULL',
        h2.id,
      ),
    ).toBe(1);
    await env.service.setOccurrence(h2.id, today, 'skipped'); // skipped: neither done nor due
    expect(env.totalXp()).toBe(15);
  });
  it('caps subtask XP at 25 per task', async () => {
    const env = await setup();
    const task = unwrap(await env.service.createTask({ title: 'a', schedule: dated() }));
    for (let i = 0; i < 10; i++) {
      const s = unwrap(await env.service.addSubtask(task.id, `s${i}`));
      await env.service.setSubtaskDone(task.id, s.id, true);
    }
    expect(env.totalXp()).toBe(25);
  });
  it('rejects a task outside its project dates', async () => {
    const env = await setup();
    const project = await addProject(env);
    const r = await env.service.createTask({
      title: 'late',
      schedule: dated(d('2027-02-01')),
      projectId: project.id,
    });
    expect(r.ok).toBe(false);
  });
});

describe('Today query', () => {
  it('matches the engine grouping with one query', async () => {
    const env = await setup();
    const timed = unwrap(
      await env.service.createTask({ title: 'timed', schedule: dated(today, t('06:00')) }),
    );
    const anytime = unwrap(await env.service.createTask({ title: 'anytime', schedule: dated() }));
    const overdue = unwrap(
      await env.service.createTask({ title: 'overdue', schedule: dated(d('2026-12-01')) }),
    );
    const doneHabit = unwrap(
      await env.service.createTask({ title: 'done habit', schedule: habit(3) }),
    );
    const otherDay = unwrap(
      await env.service.createTask({ title: 'thursday', schedule: habit(4) }),
    );
    const finishedPast = unwrap(
      await env.service.createTask({ title: 'finished', schedule: dated(d('2026-12-01')) }),
    );
    await env.service.setCompleted(finishedPast.id, true);
    await env.service.setOccurrence(doneHabit.id, today, 'done');
    const view = await loadToday(env.db, today);
    expect(view.timed.map((i) => i.task.id)).toEqual([timed.id]);
    expect(view.anytime.map((i) => i.task.id)).toEqual([anytime.id]);
    expect(view.overdue.map((x) => x.id)).toEqual([overdue.id]);
    expect(view.done.map((i) => i.task.id)).toEqual([doneHabit.id]);
    const all = JSON.stringify(view);
    expect(all).not.toContain(otherDay.id);
    expect(all).not.toContain(finishedPast.id);
  });

  it('stays fast with 5,000 tasks (Node baseline; the device budget is checked in M3 on the phone)', async () => {
    const env = await setup();
    const insert = env.raw.prepare(
      "INSERT INTO tasks (id, title, kind, horizon, weekday_mask, start_date, end_date, status, created_at_utc, updated_at_utc, hlc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'h')",
    );
    env.raw.exec('BEGIN');
    for (let i = 0; i < 5000; i++) {
      const date = `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`;
      if (i % 5 === 0)
        insert.run(
          `r${i}`,
          `habit ${i}`,
          'recurring',
          'flexible',
          (i % 127) + 1,
          null,
          null,
          'active',
        );
      else
        insert.run(
          `o${i}`,
          `task ${i}`,
          'once',
          'dated',
          null,
          date,
          date,
          i % 3 === 0 ? 'cancelled' : 'pending',
        );
    }
    env.raw.exec('COMMIT');
    const start = performance.now();
    const view = await loadToday(env.db, today);
    const ms = performance.now() - start;
    expect(view.overdue.length + view.anytime.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(100);
  });
});
