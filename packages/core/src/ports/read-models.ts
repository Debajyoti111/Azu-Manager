import type { CivilDate } from '../value-objects/civil-date.js';
import type { Project } from '../entities/project.js';
import type { Task } from '../entities/task.js';
import type { Attachment } from '../entities/attachment.js';
import type { Milestone } from '../entities/milestone.js';
import type { Note } from '../entities/note.js';
import type { ProjectLink } from '../entities/project-link.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { TreeRoot } from './storage.js';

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
  /** A small `data:` picture, or empty for the drawn cover. */
  readonly coverThumb: string;
  readonly milestones: readonly MilestoneView[];
  /** The task to do next, by date. */
  readonly next: string | null;
}

export interface MilestoneView {
  readonly milestone: Milestone;
  readonly openTasks: number;
  readonly doneTasks: number;
  /** Marked as reached, or it has tasks and all of them are done. */
  readonly done: boolean;
}

/** A log as lists show it: without its text, which can be long. */
export interface LogView {
  readonly note: Omit<Note, 'body'>;
  /** The first words, as plain text. */
  readonly preview: string;
  /** The first picture, small, or empty. */
  readonly thumb: string;
  /** For a diary: how many pages, and the day of the latest. */
  readonly pages: number;
  readonly lastPage: CivilDate | null;
  readonly projectTitle: string | null;
}

export interface LogsView {
  readonly notes: readonly LogView[];
  readonly diaries: readonly LogView[];
  /** The last 7 days, oldest first: diary pages about each. */
  readonly week: readonly { readonly date: CivilDate; readonly pages: number }[];
}

/** How many steps a task has, for its card on the board. */
export interface Steps {
  readonly done: number;
  readonly total: number;
}

/** Everything a project's page shows. Files are listed without their bytes. */
export interface ProjectPage {
  readonly view: ProjectView;
  /** Tasks and habits: open first, by date. */
  readonly tasks: readonly Task[];
  readonly steps: Readonly<Record<string, Steps>>;
  readonly logs: readonly LogView[];
  readonly files: readonly Attachment[];
  readonly links: readonly ProjectLink[];
}

/** Something that can still be restored. */
export interface TrashItem {
  readonly root: TreeRoot;
  readonly title: string;
  readonly deletedAtUtc: number;
  readonly kind: TreeRoot['type'] | 'diary' | 'page' | 'habit';
  /** The project or diary it was in. */
  readonly from: string | null;
  readonly parentId: EntityId | null;
}

export interface StatsView {
  readonly totalXp: number;
  /** What today counts for, so never more than the daily cap. */
  readonly xpToday: number;
  readonly level: number;
  readonly xpIntoLevel: number;
  /** Null at the highest level. */
  readonly xpForNextLevel: number | null;
}

/** What the tester report may say (§11.1): counts and times only, never titles. */
export interface TesterFacts {
  /** Days among the last 30 (today included) with at least one completion. */
  readonly activeDays: number;
  readonly late: readonly { readonly fireAtUtc: number; readonly delayMinutes: number }[];
  readonly missed: readonly { readonly fireAtUtc: number }[];
}
