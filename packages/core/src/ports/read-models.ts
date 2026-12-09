import type { CivilDate } from '../value-objects/civil-date.js';
import type { Project } from '../entities/project.js';
import type { Task } from '../entities/task.js';

/**
 * The shapes the screens read (§11.2). Storage builds them with a few indexed queries;
 * the UI depends only on these types, never on storage.
 */

/** One day in a habit's week strip. */
export type HabitDay = 'done' | 'skipped' | 'missed' | 'open' | 'not_due';

export interface HabitView {
  readonly task: Task;
  /** The last 7 days, oldest first, ending today. */
  readonly week: readonly { readonly date: CivilDate; readonly state: HabitDay }[];
  /** 0..100 (§7.2). */
  readonly strength: number;
}

export interface ProjectView {
  readonly project: Project;
  readonly openTasks: number;
  readonly doneTasks: number;
  /** 0..1, mean task progress (§7.2, every task weighs 1 in Phase 1). */
  readonly progress: number;
}

export interface StatsView {
  readonly totalXp: number;
  readonly xpToday: number;
  readonly level: number;
  readonly xpIntoLevel: number;
  readonly xpForNextLevel: number;
}
