import type { CivilDate } from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { Hlc } from '../value-objects/hlc.js';
import type { Project } from '../entities/project.js';
import type { Milestone } from '../entities/milestone.js';
import type { Note } from '../entities/note.js';
import type { Attachment } from '../entities/attachment.js';
import type { ProjectLink } from '../entities/project-link.js';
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
/** Something that is deleted and restored together with everything in it (§6.5). */
export interface TreeRoot {
  readonly type: 'task' | 'project' | 'milestone' | 'note' | 'attachment' | 'link';
  readonly id: EntityId;
}

export interface UnitOfWork {
  readonly nowUtcMs: number;
  /** Advances and persists this device's HLC; one per written row. */
  nextHlc(): Promise<Hlc>;

  getTask(id: EntityId): Promise<Task | null>;
  putTask(task: Task): Promise<void>;
  /** Live tasks and habits of a project. */
  listProjectTasks(projectId: EntityId): Promise<Task[]>;
  getProject(id: EntityId): Promise<Project | null>;
  putProject(project: Project): Promise<void>;
  getMilestone(id: EntityId): Promise<Milestone | null>;
  putMilestone(milestone: Milestone): Promise<void>;
  /** Live milestones of a project, in order. */
  listMilestones(projectId: EntityId): Promise<Milestone[]>;
  getNote(id: EntityId): Promise<Note | null>;
  putNote(note: Note): Promise<void>;
  getAttachment(id: EntityId): Promise<Attachment | null>;
  /** Pictures inside a log, the deleted ones too. */
  listInlineAttachments(noteId: EntityId): Promise<Attachment[]>;
  /** Stores a new file with its bytes; the bytes never change afterwards. */
  addAttachment(attachment: Attachment, chunks: readonly string[]): Promise<void>;
  /** Bytes of all files in this profile: the live ones, and with the Trash. */
  attachmentBytes(): Promise<{ readonly live: number; readonly stored: number }>;
  getLink(id: EntityId): Promise<ProjectLink | null>;
  putLink(link: ProjectLink): Promise<void>;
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

  /** Soft-deletes the root and every live descendant, tagging them with the root (§6.5). */
  softDeleteTree(root: TreeRoot): Promise<void>;
  /** Clears the root's tombstone and every row deleted by cascade of it. */
  restoreTree(root: TreeRoot): Promise<void>;
}

export interface StoragePort {
  runInTransaction<T>(fn: (uow: UnitOfWork) => Promise<T>): Promise<T>;
}
