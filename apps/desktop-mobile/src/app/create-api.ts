import {
  effectiveToday,
  TaskService,
  type ClockPort,
  type DateOrder,
  type EntityId,
  type IdPort,
  type WallTime,
} from '@azu/core';
import {
  loadHabits,
  loadInbox,
  loadProjects,
  loadProjectTasks,
  loadStats,
  loadTaskDetail,
  loadToday,
  SqliteStore,
  type SqliteExecutor,
} from '@azu/storage-sqlite';
import type { AzuApi, NotificationsApi } from '@azu/ui';

export interface ApiDeps {
  readonly db: SqliteExecutor;
  readonly clock: ClockPort;
  readonly ids: IdPort;
  readonly dateOrder: DateOrder;
  readonly dayStartsAt: () => WallTime;
  readonly onRemindersMayChange?: (taskIds: readonly EntityId[]) => void;
  readonly notifications?: NotificationsApi;
}

/**
 * The screens' api over SQLite and core. Platform-free (the executor is injected), so tests
 * run it on node:sqlite and the app on the Tauri IPC executor.
 */
export function createAzuApi(deps: ApiDeps): AzuApi {
  const { db, clock } = deps;
  const service = new TaskService({
    storage: new SqliteStore(db, clock),
    clock,
    ids: deps.ids,
    dayStartsAt: deps.dayStartsAt,
    ...(deps.onRemindersMayChange ? { onRemindersMayChange: deps.onRemindersMayChange } : {}),
  });
  const today = () => effectiveToday(clock.nowUtcMs(), clock.currentTimezone(), deps.dayStartsAt());

  return {
    quickAddContext: () => ({ today: today(), dateOrder: deps.dateOrder }),
    async today() {
      const date = today();
      const [view, stats, inbox] = await Promise.all([
        loadToday(db, date),
        loadStats(db, date),
        loadInbox(db),
      ]);
      return { view, stats, inboxCount: inbox.length };
    },
    habits: () => loadHabits(db, today(), clock.currentTimezone()),
    projects: () => loadProjects(db),
    projectTasks: (id) => loadProjectTasks(db, id),
    inbox: () => loadInbox(db),
    stats: () => loadStats(db, today()),
    task: (id) => loadTaskDetail(db, id, today()),
    createTask: (input) => service.createTask(input),
    updateTask: (id, edit) => service.updateTask(id, edit),
    setCompleted: (id, completed) => service.setCompleted(id, completed),
    setOccurrence: (id, date, state) => service.setOccurrence(id, date, state),
    deleteTask: (id) => service.deleteTask(id),
    restoreTask: (id) => service.restoreTask(id),
    addSubtask: (taskId, text) => service.addSubtask(taskId, text),
    setSubtaskDone: (taskId, subtaskId, done) => service.setSubtaskDone(taskId, subtaskId, done),
    createProject: (draft) => service.createProject(draft),
    addReminder: (taskId, input) => service.addReminder(taskId, input),
    deleteReminder: (taskId, reminderId) => service.deleteReminder(taskId, reminderId),
    notifications: deps.notifications,
  };
}
