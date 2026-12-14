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
  loadMilestones,
  loadNotes,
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
import type {
  AzuApi,
  BackupsApi,
  DeviceApi,
  NotificationsApi,
  AvatarPref,
  ThemeMode,
  ThemePref,
} from '@azu/ui';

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
const THEME = 'azu.theme';
const AVATAR = 'azu.avatar';
/** About 4x what a 256 px JPEG needs; anything bigger was not written by this app. */
const MAX_AVATAR_CHARS = 400_000;
const MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

/** Stored text is untrusted: only a known shape, a plain id or a JPEG/PNG data URL passes. */
function parseAvatar(raw: string | null): AvatarPref {
  try {
    const v = JSON.parse(raw ?? '{}') as Partial<Record<string, unknown>>;
    const id = v['id'];
    if (v['kind'] === 'preset' && typeof id === 'string' && /^[a-z0-9-]{1,32}$/.test(id))
      return { kind: 'preset', id };
    const url = v['dataUrl'];
    if (
      v['kind'] === 'image' &&
      typeof url === 'string' &&
      url.length <= MAX_AVATAR_CHARS &&
      /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(url)
    )
      return { kind: 'image', dataUrl: url };
  } catch {
    // Falls through to no picture.
  }
  return { kind: 'none' };
}

/** Stored text is untrusted (another version may have written it): unknown values fall back. */
function parseTheme(raw: string | null): ThemePref {
  try {
    const v = JSON.parse(raw ?? '{}') as Partial<Record<string, unknown>>;
    return {
      mode: MODES.find((m) => m === v['mode']) ?? 'system',
    };
  } catch {
    return { mode: 'system' };
  }
}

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
    milestones: (projectId) => loadMilestones(db, projectId),
    notes: () => loadNotes(db),
    saveNote: (draft, id) => service.saveNote(draft, id),
    setNoteDeleted: (id, deleted) => service.setNoteDeleted(id, deleted),
    createMilestone: (projectId, draft) => service.createMilestone(projectId, draft),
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
    theme: () => parseTheme(prefs.get(THEME)),
    setTheme: (t) => {
      prefs.set(THEME, JSON.stringify(t));
    },
    avatar: () => parseAvatar(prefs.get(AVATAR)),
    setAvatar: (a) => {
      prefs.set(AVATAR, JSON.stringify(a));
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
