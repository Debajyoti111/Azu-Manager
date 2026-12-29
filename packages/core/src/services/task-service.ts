import { err, ok, type Result } from '../result.js';
import { validation, type DomainError } from '../errors.js';
import type { CivilDate } from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { WallTime } from '../value-objects/wall-time.js';
import type { ClockPort } from '../ports/clock.js';
import type { IdPort } from '../ports/id.js';
import type { StoragePort, UnitOfWork, XpAward } from '../ports/storage.js';
import { newSyncMeta } from '../entities/sync-meta.js';
import type { Subtask } from '../entities/subtask.js';
import {
  validateReminderFor,
  type Reminder,
  type ReminderDelivery,
  type ReminderTrigger,
} from '../entities/reminder.js';
import {
  defaultStatus,
  fitScheduleToProject,
  validateSchedule,
  validateTitle,
  type Task,
  type TaskSchedule,
} from '../entities/task.js';
import { effectiveToday, isRecurringDueOn } from '../engines/schedule-engine.js';
import { utcToLocal } from '../value-objects/timezone.js';
import {
  dailySweepXp,
  occurrenceXp,
  onceTaskXp,
  revokesSubtaskXpOnDelete,
  subtaskXp,
  xpSourceKey,
} from '../engines/gamification-engine.js';

export interface TaskServiceDeps {
  readonly storage: StoragePort;
  readonly clock: ClockPort;
  readonly ids: IdPort;
  /** User preference (§6.2); read per call so a settings change applies at once. */
  readonly dayStartsAt: () => WallTime;
  /** Called after every commit that can change a reminder firing (§8.1.1, "done things never ring"). */
  readonly onRemindersMayChange?: (taskIds: readonly EntityId[]) => void;
}

export interface TaskEdit {
  readonly title?: string;
  readonly description?: string;
  readonly schedule?: TaskSchedule;
  readonly projectId?: EntityId | null;
  /** null clears it; changing the project clears it unless a new one is given. */
  readonly milestoneId?: EntityId | null;
}

export interface NewReminder {
  readonly delivery: ReminderDelivery;
  readonly trigger: ReminderTrigger;
  /** Default 10 (§4.2). */
  readonly snoozeMinutes?: number;
}

export interface NewTask {
  readonly title: string;
  readonly description?: string;
  readonly schedule: TaskSchedule;
  readonly projectId?: EntityId | null;
}

function subtaskText(text: string): Result<string, DomainError> {
  const t = text.trim();
  return t.length < 1 || t.length > 500
    ? err(validation('text', 'subtask must be 1 to 500 characters'))
    : ok(t);
}

/**
 * The task workflows of Phase 1. Each public method is one transaction: the entity write,
 * its XP award or revocation, and the changelog rows commit together or not at all.
 */
export class TaskService {
  constructor(private readonly deps: TaskServiceDeps) {}

  private today(): { effective: CivilDate; calendar: CivilDate } {
    const now = this.deps.clock.nowUtcMs();
    const zone = this.deps.clock.currentTimezone();
    return {
      effective: effectiveToday(now, zone, this.deps.dayStartsAt()),
      calendar: utcToLocal(now, zone).date,
    };
  }

  private changed(ids: readonly EntityId[]): void {
    this.deps.onRemindersMayChange?.(ids);
  }

  async createTask(input: NewTask): Promise<Result<Task, DomainError>> {
    const title = validateTitle(input.title);
    if (!title.ok) return title;
    if ((input.description ?? '').length > 50_000)
      return err(validation('description', 'description is too long'));
    const checked = validateSchedule(input.schedule);
    if (!checked.ok) return checked;
    const projectId = input.projectId ?? null;
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Task, DomainError>> => {
        let schedule = checked.value;
        if (projectId !== null) {
          const project = await uow.getProject(projectId);
          if (!project || project.deletedAtUtc !== null)
            return err({ kind: 'not_found', entity: 'project', id: projectId });
          const fitted = fitScheduleToProject(schedule, project.dates);
          if (!fitted.ok) return fitted;
          schedule = fitted.value;
        }
        const task: Task = {
          ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
          id: this.deps.ids.newId(),
          title: title.value,
          description: input.description ?? '',
          projectId,
          schedule,
          pinnedTimezone: null,
          status: defaultStatus(schedule),
          completedAtUtc: null,
          effort: null,
          sortKey: '',
        };
        await uow.putTask(task);
        return ok(task);
      },
    );
    return result;
  }

  /**
   * Edits a task's fields. A one-off task stays one-off and a habit stays a habit, because
   * their history (completion vs per-day occurrences) and statuses differ.
   */
  async updateTask(taskId: EntityId, edit: TaskEdit): Promise<Result<Task, DomainError>> {
    const title = edit.title === undefined ? null : validateTitle(edit.title);
    if (title && !title.ok) return title;
    if ((edit.description ?? '').length > 50_000)
      return err(validation('description', 'description is too long'));
    const checked = edit.schedule === undefined ? null : validateSchedule(edit.schedule);
    if (checked && !checked.ok) return checked;
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Task, DomainError>> => {
        const task = await uow.getTask(taskId);
        if (!task || task.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'task', id: taskId });
        let schedule = checked?.value ?? task.schedule;
        if (schedule.kind !== task.schedule.kind)
          return err(validation('schedule', 'a task cannot become a habit, or a habit a task'));
        const projectId = edit.projectId === undefined ? task.projectId : edit.projectId;
        if (projectId !== null) {
          const project = await uow.getProject(projectId);
          if (!project || project.deletedAtUtc !== null)
            return err({ kind: 'not_found', entity: 'project', id: projectId });
          const fitted = fitScheduleToProject(schedule, project.dates);
          if (!fitted.ok) return fitted;
          schedule = fitted.value;
        }
        let milestoneId =
          edit.milestoneId !== undefined
            ? edit.milestoneId
            : projectId === task.projectId
              ? (task.milestoneId ?? null)
              : null;
        if (milestoneId !== null) {
          const m = await uow.getMilestone(milestoneId);
          // A deleted milestone is kept on its tasks, so restoring it brings them back.
          const kept = m?.projectId === projectId && milestoneId === task.milestoneId;
          if (!kept && (m?.projectId !== projectId || m.deletedAtUtc !== null))
            return err(validation('milestoneId', 'pick a milestone of this task’s project'));
        }
        if (projectId === null) milestoneId = null;
        const next: Task = {
          ...task,
          title: title?.value ?? task.title,
          description: edit.description ?? task.description,
          schedule,
          projectId,
          milestoneId,
          updatedAtUtc: uow.nowUtcMs,
          hlc: await uow.nextHlc(),
        };
        await uow.putTask(next);
        return ok(next);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  /** Phase 1 caps reminders per task so one task cannot crowd the 100-entry window. */
  static readonly MAX_REMINDERS_PER_TASK = 5;

  async addReminder(taskId: EntityId, input: NewReminder): Promise<Result<Reminder, DomainError>> {
    const snooze = input.snoozeMinutes ?? 10;
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Reminder, DomainError>> => {
        const task = await uow.getTask(taskId);
        if (!task || task.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'task', id: taskId });
        const trigger = validateReminderFor(task.schedule, input.trigger, snooze);
        if (!trigger.ok) return trigger;
        const live = (await uow.listReminders(taskId)).filter((r) => r.deletedAtUtc === null);
        if (live.length >= TaskService.MAX_REMINDERS_PER_TASK)
          return err(validation('reminders', 'a task can have up to 5 reminders'));
        const reminder: Reminder = {
          ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
          id: this.deps.ids.newId(),
          targetType: 'task',
          targetId: taskId,
          delivery: input.delivery,
          trigger: trigger.value,
          snoozeMinutes: snooze,
          enabled: true,
        };
        await uow.putReminder(reminder);
        return ok(reminder);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  /**
   * Changes when or how a reminder fires. It becomes a new reminder, because firings are
   * remembered per id: one that already rang today can then ring at its new time.
   */
  async replaceReminder(
    taskId: EntityId,
    reminderId: EntityId,
    input: NewReminder,
  ): Promise<Result<Reminder, DomainError>> {
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Reminder, DomainError>> => {
        const task = await uow.getTask(taskId);
        if (!task || task.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'task', id: taskId });
        const old = (await uow.listReminders(taskId)).find(
          (r) => r.id === reminderId && r.deletedAtUtc === null,
        );
        if (!old) return err({ kind: 'not_found', entity: 'reminder', id: reminderId });
        const snoozeMinutes = input.snoozeMinutes ?? old.snoozeMinutes;
        const trigger = validateReminderFor(task.schedule, input.trigger, snoozeMinutes);
        if (!trigger.ok) return trigger;
        await uow.putReminder({
          ...old,
          deletedAtUtc: uow.nowUtcMs,
          updatedAtUtc: uow.nowUtcMs,
          hlc: await uow.nextHlc(),
        });
        const reminder: Reminder = {
          ...old,
          ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
          // Reminders are listed in this order, so the changed one keeps its place.
          createdAtUtc: old.createdAtUtc,
          id: this.deps.ids.newId(),
          delivery: input.delivery,
          trigger: trigger.value,
          snoozeMinutes,
        };
        await uow.putReminder(reminder);
        return ok(reminder);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  async deleteReminder(taskId: EntityId, reminderId: EntityId): Promise<Result<null, DomainError>> {
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<null, DomainError>> => {
        const reminder = (await uow.listReminders(taskId)).find(
          (r) => r.id === reminderId && r.deletedAtUtc === null,
        );
        if (!reminder) return err({ kind: 'not_found', entity: 'reminder', id: reminderId });
        await uow.putReminder({
          ...reminder,
          deletedAtUtc: uow.nowUtcMs,
          updatedAtUtc: uow.nowUtcMs,
          hlc: await uow.nextHlc(),
        });
        return ok(null);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  private async award(
    uow: UnitOfWork,
    sourceKey: string,
    eventType: XpAward['eventType'],
    rawXp: number,
    date: CivilDate,
  ): Promise<void> {
    const existing = await uow.getXpAward(sourceKey);
    if (existing && !existing.revoked) return; // one award per source, ever
    // Restoring a revoked award gives back the same amount.
    const xp = existing ? existing.xp : rawXp;
    if (xp === 0 && !existing) return;
    await uow.putXpAward({
      sourceKey,
      eventType,
      awardDate: existing?.awardDate ?? date,
      xp,
      awardedAtUtc: uow.nowUtcMs,
      revoked: false,
      hlc: await uow.nextHlc(),
    });
  }

  private async revoke(uow: UnitOfWork, sourceKey: string): Promise<void> {
    const existing = await uow.getXpAward(sourceKey);
    if (!existing || existing.revoked) return;
    await uow.putXpAward({ ...existing, revoked: true, hlc: await uow.nextHlc() });
  }

  /**
   * Complete or reopen a one-off task. Re-completing restores the same XP row. A task with open
   * subtasks is refused with `open_subtasks`, unless `withSubtasks` finishes them as well.
   */
  setCompleted(
    taskId: EntityId,
    completed: boolean,
    withSubtasks = false,
  ): Promise<Result<Task, DomainError>> {
    return this.setStage(taskId, completed ? 'completed' : 'pending', withSubtasks);
  }

  /** Moves a one-off task on the board: to do, doing or done. */
  async setStage(
    taskId: EntityId,
    stage: 'pending' | 'in_progress' | 'completed',
    withSubtasks = false,
  ): Promise<Result<Task, DomainError>> {
    const { effective } = this.today();
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Task, DomainError>> => {
        const task = await uow.getTask(taskId);
        if (!task || task.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'task', id: taskId });
        if (task.schedule.kind !== 'once')
          return err(validation('task', 'habits are checked off per day'));
        if (task.status === stage) return ok(task);
        if (stage === 'completed') {
          const open = (await uow.listSubtasks(taskId)).filter(
            (s) => s.deletedAtUtc === null && !s.isDone,
          );
          if (open.length && !withSubtasks)
            return err({ kind: 'open_subtasks', subtasks: open.map((s) => s.text) });
          for (const s of open) await this.markSubtask(uow, s, true, effective);
        }
        return ok(await this.moveTo(uow, task, stage, effective));
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  private async moveTo(
    uow: UnitOfWork,
    task: Task,
    stage: 'pending' | 'in_progress' | 'completed',
    effective: CivilDate,
  ): Promise<Task> {
    const next: Task = {
      ...task,
      status: stage,
      completedAtUtc: stage === 'completed' ? uow.nowUtcMs : null,
      updatedAtUtc: uow.nowUtcMs,
      hlc: await uow.nextHlc(),
    };
    await uow.putTask(next);
    const key = xpSourceKey.task(task.id);
    if (stage === 'completed')
      await this.award(uow, key, 'task', onceTaskXp(task.effort), effective);
    else if (task.status === 'completed') await this.revoke(uow, key);
    return next;
  }

  /** Mark a habit day done, skipped, or clear it (null writes a tombstone, §4.2). */
  async setOccurrence(
    taskId: EntityId,
    date: CivilDate,
    state: 'done' | 'skipped' | null,
  ): Promise<Result<null, DomainError>> {
    const { effective, calendar } = this.today();
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<null, DomainError>> => {
        const task = await uow.getTask(taskId);
        if (!task || task.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'task', id: taskId });
        if (task.schedule.kind !== 'recurring')
          return err(validation('task', 'only habits have days'));
        const existing = await uow.getOccurrence(taskId, date);
        const hlc = await uow.nextHlc();
        if (state === null) {
          if (existing && existing.deletedAtUtc === null)
            await uow.putOccurrence({
              ...existing,
              deletedAtUtc: uow.nowUtcMs,
              updatedAtUtc: uow.nowUtcMs,
              hlc,
            });
        } else if (existing) {
          await uow.putOccurrence({
            ...existing,
            state,
            completedAtUtc: uow.nowUtcMs,
            deletedAtUtc: null,
            deletedByCascadeOf: null,
            updatedAtUtc: uow.nowUtcMs,
            hlc,
          });
        } else {
          await uow.putOccurrence({
            ...newSyncMeta(uow.nowUtcMs, hlc),
            id: this.deps.ids.newId(),
            taskId,
            occurrenceDate: date,
            state,
            completedAtUtc: uow.nowUtcMs,
          });
        }
        const key = xpSourceKey.occurrence(taskId, date);
        if (state === 'done')
          await this.award(uow, key, 'occurrence', occurrenceXp(date, effective, calendar), date);
        else await this.revoke(uow, key);
        await this.refreshSweep(uow, date, effective);
        return ok(null);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  /** Daily Sweep for the lived day only; revoked again if a habit is un-checked. */
  private async refreshSweep(
    uow: UnitOfWork,
    date: CivilDate,
    effective: CivilDate,
  ): Promise<void> {
    if (date !== effective) return;
    const habits = (await uow.listRecurringTasks()).filter((t) => isRecurringDueOn(t, date));
    const occ = new Map((await uow.listOccurrencesOn(date)).map((o) => [o.taskId, o.state]));
    const due = habits.filter((h) => occ.get(h.id) !== 'skipped').length;
    const done = habits.filter((h) => occ.get(h.id) === 'done').length;
    const key = xpSourceKey.sweep(date);
    if (dailySweepXp(due, done) > 0)
      await this.award(uow, key, 'sweep', dailySweepXp(due, done), date);
    else await this.revoke(uow, key);
  }

  async addSubtask(taskId: EntityId, text: string): Promise<Result<Subtask, DomainError>> {
    const checked = subtaskText(text);
    if (!checked.ok) return checked;
    const { effective } = this.today();
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<Subtask, DomainError>> => {
        const task = await uow.getTask(taskId);
        if (!task || task.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'task', id: taskId });
        const existing = await uow.listSubtasks(taskId);
        const subtask: Subtask = {
          ...newSyncMeta(uow.nowUtcMs, await uow.nextHlc()),
          id: this.deps.ids.newId(),
          taskId,
          text: checked.value,
          isDone: false,
          sortKey: String(existing.length).padStart(6, '0'),
        };
        await uow.putSubtask(subtask);
        // A done task has no open subtasks, so new work opens it again.
        if (task.status === 'completed') await this.moveTo(uow, task, 'pending', effective);
        return ok(subtask);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  async renameSubtask(
    taskId: EntityId,
    subtaskId: EntityId,
    text: string,
  ): Promise<Result<null, DomainError>> {
    const checked = subtaskText(text);
    if (!checked.ok) return checked;
    return this.changeSubtask(taskId, subtaskId, async (uow, sub) =>
      uow.putSubtask({
        ...sub,
        text: checked.value,
        updatedAtUtc: uow.nowUtcMs,
        hlc: await uow.nextHlc(),
      }),
    );
  }

  /** Reopening a subtask of a done task opens the task again. */
  async setSubtaskDone(
    taskId: EntityId,
    subtaskId: EntityId,
    done: boolean,
  ): Promise<Result<null, DomainError>> {
    const { effective } = this.today();
    return this.changeSubtask(taskId, subtaskId, async (uow, sub) => {
      if (sub.isDone === done) return;
      await this.markSubtask(uow, sub, done, effective);
      const task = await uow.getTask(taskId);
      if (!done && task?.status === 'completed') await this.moveTo(uow, task, 'pending', effective);
    });
  }

  async deleteSubtask(taskId: EntityId, subtaskId: EntityId): Promise<Result<null, DomainError>> {
    return this.changeSubtask(taskId, subtaskId, async (uow, sub) => {
      await this.revoke(uow, xpSourceKey.subtask(sub.id));
      await uow.putSubtask({
        ...sub,
        deletedAtUtc: uow.nowUtcMs,
        updatedAtUtc: uow.nowUtcMs,
        hlc: await uow.nextHlc(),
      });
    });
  }

  private async changeSubtask(
    taskId: EntityId,
    subtaskId: EntityId,
    change: (uow: UnitOfWork, sub: Subtask) => Promise<void>,
  ): Promise<Result<null, DomainError>> {
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<null, DomainError>> => {
        const sub = (await uow.listSubtasks(taskId)).find(
          (s) => s.id === subtaskId && s.deletedAtUtc === null,
        );
        if (!sub) return err({ kind: 'not_found', entity: 'subtask', id: subtaskId });
        await change(uow, sub);
        return ok(null);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  private async markSubtask(
    uow: UnitOfWork,
    sub: Subtask,
    done: boolean,
    effective: CivilDate,
  ): Promise<void> {
    await uow.putSubtask({
      ...sub,
      isDone: done,
      updatedAtUtc: uow.nowUtcMs,
      hlc: await uow.nextHlc(),
    });
    const key = xpSourceKey.subtask(sub.id);
    if (done) {
      const prior = await uow.getXpAward(key);
      const xp = prior ? prior.xp : subtaskXp(await uow.subtaskXpForTask(sub.taskId));
      await this.award(uow, key, 'subtask', xp, effective);
    } else await this.revoke(uow, key);
  }

  /** Soft-deletes the task with its subtasks, occurrences and reminders; Undo calls restore. */
  async deleteTask(taskId: EntityId): Promise<Result<null, DomainError>> {
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<null, DomainError>> => {
        const task = await uow.getTask(taskId);
        if (!task || task.deletedAtUtc !== null)
          return err({ kind: 'not_found', entity: 'task', id: taskId });
        if (revokesSubtaskXpOnDelete(task.createdAtUtc, uow.nowUtcMs))
          for (const s of await uow.listSubtasks(taskId))
            await this.revoke(uow, xpSourceKey.subtask(s.id));
        await uow.softDeleteTree({ type: 'task', id: taskId });
        return ok(null);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }

  async restoreTask(taskId: EntityId): Promise<Result<null, DomainError>> {
    const result = await this.deps.storage.runInTransaction(
      async (uow): Promise<Result<null, DomainError>> => {
        const task = await uow.getTask(taskId);
        if (!task) return err({ kind: 'not_found', entity: 'task', id: taskId });
        if (task.projectId && (await uow.getProject(task.projectId))?.deletedAtUtc !== null)
          return err(validation('parent', 'restore the project it belongs to first'));
        await uow.restoreTree({ type: 'task', id: taskId });
        // Undo gives back subtask XP that the delete took away.
        for (const s of await uow.listSubtasks(taskId))
          if (s.isDone && s.deletedAtUtc === null) {
            const a = await uow.getXpAward(xpSourceKey.subtask(s.id));
            if (a?.revoked)
              await uow.putXpAward({ ...a, revoked: false, hlc: await uow.nextHlc() });
          }
        return ok(null);
      },
    );
    if (result.ok) this.changed([taskId]);
    return result;
  }
}
