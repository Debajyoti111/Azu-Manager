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
  loadTrash,
  loadXpHistory,
  searchTasks,
  loadProjects,
  loadProjectTasks,
  loadStats,
  loadTaskDetail,
  loadTesterFacts,
  loadToday,
  hasAnyTask,
  SqliteStore,
  type SqliteExecutor,
} from '@azu/storage-sqlite';
import type { AzuApi, BackupsApi, DeviceApi, NotificationsApi } from '@azu/ui';

/** Small device-local UI preferences (not user data, so not in the synced tables). */
export interface PrefsPort {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export function memoryPrefs(initial: Record<string, string> = {}): PrefsPort {
  const m = new Map(Object.entries(initial));
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) };
}

export interface ApiDeps {
  readonly db: SqliteExecutor;
  readonly clock: ClockPort;
  readonly ids: IdPort;
  readonly dateOrder: DateOrder;
  readonly dayStartsAt: () => WallTime;
  readonly onRemindersMayChange?: (taskIds: readonly EntityId[]) => void;
  readonly notifications?: NotificationsApi;
  readonly backups?: BackupsApi;
  readonly device?: DeviceApi;
  readonly prefs?: PrefsPort;
}

const ONBOARDED = 'azu.onboarded';

/**
 * The screens' api over SQLite and core. Platform-free (the executor is injected), so tests
 * run it on node:sqlite and the app on the Tauri IPC executor.
 */
export function createAzuApi(deps: ApiDeps): AzuApi {
  const { db, clock } = deps;
  const prefs = deps.prefs ?? memoryPrefs();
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
    trash: () => loadTrash(db),
    search: (text) => searchTasks(db, text),
    stats: () => loadStats(db, today()),
    xpHistory: () => loadXpHistory(db, today()),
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
    async onboardingNeeded() {
      if (prefs.get(ONBOARDED) === '1') return false;
      // Someone who already has tasks (an update, a restore) never needs the first run.
      if (await hasAnyTask(db)) {
        prefs.set(ONBOARDED, '1');
        return false;
      }
      return true;
    },
    finishOnboarding: () => {
      prefs.set(ONBOARDED, '1');
    },
    testerFacts: () => loadTesterFacts(db, today(), clock.nowUtcMs()),
    notifications: deps.notifications,
    backups: deps.backups,
    device: deps.device,
  };
}
