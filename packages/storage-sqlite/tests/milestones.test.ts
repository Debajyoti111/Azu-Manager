import { describe, expect, it } from 'vitest';
import { parseCivilDate, parseWallTime, TaskService, unwrap, type CivilDate } from '@azu/core';
import { loadMilestones, loadProjectTasks } from '../src/index.js';
import { freshStore } from './support.js';

const d = (s: string): CivilDate => unwrap(parseCivilDate(s));

async function setup() {
  const env = await freshStore();
  const service = new TaskService({
    storage: env.store,
    clock: env.clock,
    ids: env.ids,
    dayStartsAt: () => unwrap(parseWallTime('00:00')),
  });
  const project = unwrap(
    await env.projects.createProject({
      title: 'Launch',
      dates: { start: d('2026-12-01'), end: d('2027-01-31') },
    }),
  );
  const other = unwrap(
    await env.projects.createProject({
      title: 'Home',
      dates: { start: d('2026-12-01'), end: null },
    }),
  );
  const task = unwrap(
    await service.createTask({
      title: 'Write copy',
      projectId: project.id,
      schedule: {
        kind: 'once',
        horizon: 'dated',
        date: d('2026-12-10'),
        startTime: null,
        endTime: null,
      },
    }),
  );
  return { ...env, service, project, other, task };
}

describe('milestones', () => {
  it('must fit inside the project dates', async () => {
    const env = await setup();
    const bad = await env.projects.createMilestone(env.project.id, {
      shortName: 'Late',
      start: d('2027-01-20'),
      end: d('2027-02-10'),
    });
    expect(bad.ok).toBe(false);
    const good = unwrap(
      await env.projects.createMilestone(env.project.id, {
        shortName: ' Design ',
        start: d('2026-12-01'),
        end: d('2026-12-15'),
      }),
    );
    expect(good.shortName).toBe('Design');
    expect((await loadMilestones(env.db, env.project.id)).map((m) => m.id)).toEqual([good.id]);
  });

  it('assigns a task, refuses another project milestone, and clears on project change', async () => {
    const env = await setup();
    const m = unwrap(
      await env.projects.createMilestone(env.project.id, {
        shortName: 'M1',
        start: d('2026-12-01'),
        end: d('2026-12-31'),
      }),
    );
    const foreign = unwrap(
      await env.projects.createMilestone(env.other.id, {
        shortName: 'X',
        start: d('2026-12-01'),
        end: d('2026-12-31'),
      }),
    );
    unwrap(await env.service.updateTask(env.task.id, { milestoneId: m.id }));
    expect((await loadProjectTasks(env.db, env.project.id))[0]?.milestoneId).toBe(m.id);
    expect((await env.service.updateTask(env.task.id, { milestoneId: foreign.id })).ok).toBe(false);
    unwrap(await env.service.updateTask(env.task.id, { projectId: env.other.id }));
    expect((await loadProjectTasks(env.db, env.other.id))[0]?.milestoneId).toBeNull();
  });
});
