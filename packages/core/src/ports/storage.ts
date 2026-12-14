import type { CivilDate } from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { Hlc } from '../value-objects/hlc.js';
import type { Project } from '../entities/project.js';
import type { Milestone } from '../entities/milestone.js';
import type { Note } from '../entities/note.js';
import type { Reminder } from '../entities/reminder.js';
import type { Subtask } from '../entities/subtask.js';
import type { Task } from '../entities/task.js';
import type { TaskOccurrence } from '../entities/occurrence.js';

export interface XpAward {
  readonly sourceKey: string;
  readonly eventType: 'task' | 'occurrence' | 'subtask' | 'sweep' | 'milestone';
  readonly awardDate: CivilDate;
  readonly xp: number;
  readonly awardedAtUtc: number;
  readonly revoked: boolean;
  readonly hlc: Hlc;
}

/**
 * Everything a service may do inside one transaction. Every write also appends its
 * sync_changelog row in the same transaction (§5); callers never write the changelog.
 */
export interface UnitOfWork {
  readonly nowUtcMs: number;
  /** Advances and persists this device's HLC; one per written row. */
  nextHlc(): Promise<Hlc>;

  getTask(id: EntityId): Promise<Task | null>;
  putTask(task: Task): Promise<void>;
  getProject(id: EntityId): Promise<Project | null>;
  putProject(project: Project): Promise<void>;
  getMilestone(id: EntityId): Promise<Milestone | null>;
  putMilestone(milestone: Milestone): Promise<void>;
  /** Live milestones of a project, in order. */
  listMilestones(projectId: EntityId): Promise<Milestone[]>;
  getNote(id: EntityId): Promise<Note | null>;
  putNote(note: Note): Promise<void>;
  /** Live habits (any status); used for the Daily Sweep and the reminder window. */
  listRecurringTasks(): Promise<Task[]>;
  /** Live occurrences on a date. */
  listOccurrencesOn(date: CivilDate): Promise<TaskOccurrence[]>;
  listSubtasks(taskId: EntityId): Promise<Subtask[]>;
  putSubtask(subtask: Subtask): Promise<void>;
  getOccurrence(taskId: EntityId, date: CivilDate): Promise<TaskOccurrence | null>;
  putOccurrence(occurrence: TaskOccurrence): Promise<void>;
  listReminders(taskId: EntityId): Promise<Reminder[]>;
  putReminder(reminder: Reminder): Promise<void>;

  getXpAward(sourceKey: string): Promise<XpAward | null>;
  putXpAward(award: XpAward): Promise<void>;
  /** Live XP earned on a civil date (for the soft daily cap). */
  xpEarnedOn(date: CivilDate): Promise<number>;
  /** Live subtask XP already earned on a task (for the per-task cap). */
  subtaskXpForTask(taskId: EntityId): Promise<number>;

  /** Soft-deletes a task or project and every live descendant, tagging them with the root (§6.5). */
  softDeleteTree(root: { type: 'task' | 'project'; id: EntityId }): Promise<void>;
  /** Clears the root's tombstone and every row deleted by cascade of it. */
  restoreTree(root: { type: 'task' | 'project'; id: EntityId }): Promise<void>;
}

export interface StoragePort {
  runInTransaction<T>(fn: (uow: UnitOfWork) => Promise<T>): Promise<T>;
}
