import type { Milestone, Task } from '@azu/core';
import { describeDate } from '@azu/core';

export interface Group {
  readonly key: string;
  readonly label: string;
  readonly range: string | null;
  readonly milestone: Milestone | null;
  readonly tasks: readonly Task[];
}

/** Milestones in order, then tasks without one; an empty "Other" group is left out. */
export function groupByMilestone(
  tasks: readonly Task[],
  milestones: readonly Milestone[],
): Group[] {
  const groups: Group[] = milestones.map((m) => ({
    key: m.id,
    label: m.shortName,
    range: `${describeDate(m.start)} – ${describeDate(m.end)}`,
    milestone: m,
    tasks: tasks.filter((t) => t.milestoneId === m.id),
  }));
  const known = new Set(milestones.map((m) => m.id));
  const rest = tasks.filter((t) => !t.milestoneId || !known.has(t.milestoneId));
  if (rest.length > 0 || groups.length === 0)
    groups.push({
      key: 'none',
      label: groups.length ? 'Other tasks' : 'Tasks',
      range: null,
      milestone: null,
      tasks: rest,
    });
  return groups;
}

/**
 * How far along the road a project is, 0..1. The road has a stretch to every milestone and one
 * to the goal; a later milestone that is done early does not light the road before it.
 */
export function roadShare(
  milestones: readonly {
    readonly done: boolean;
    readonly openTasks: number;
    readonly doneTasks: number;
  }[],
  progress: number,
): number {
  if (milestones.length === 0) return progress;
  const at = milestones.findIndex((m) => !m.done);
  if (at < 0) return progress >= 1 ? 1 : milestones.length / (milestones.length + 1);
  const next = milestones[at];
  const tasks = next ? next.openTasks + next.doneTasks : 0;
  const part = next && tasks > 0 ? next.doneTasks / tasks : 0;
  return (at + part) / (milestones.length + 1);
}
