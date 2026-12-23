import {
  addDays,
  diffDays,
  effectiveToday,
  utcToLocal,
  TaskService,
  type CivilDate,
  type ClockPort,
  type DateOrder,
  type EntityId,
  type IdPort,
  type Task,
  type TodayView,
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
  AccountProfile,
  AgentLevel,
  AgentsApi,
  AccountsApi,
  LanSyncApi,
  ThemeMode,
  SyncSessionApi,
  ThemePref,
} from '@azu/ui';
import { runAgentTool, changesData, type AgentOutcome } from './agent-handler.js';
import { createCloudSync, watchWrites, type CloudWire } from './cloud-sync.js';
import { syncSessionApi, type LanWire } from './lan-sync.js';

/** The native half of assistant access: its settings, and the calls waiting to be run. */
export interface AgentNative extends Omit<AgentsApi, 'onChanged'> {
  serve(
    run: (tool: string, args: unknown, level: AgentLevel) => Promise<AgentOutcome>,
  ): Promise<void>;
}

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
  /** Wi-Fi sync (Tauri only); the web build leaves it out and has file backup only. */
  readonly lanSync?: { readonly lan: LanSyncApi; readonly wire: LanWire };
  /** Cloud sync (Tauri only). */
  readonly cloud?: CloudWire;
  /** Assistant access (Windows app only). */
  readonly agents?: AgentNative;
  /** The open account; tests get a fixed one. */
  readonly account?: { readonly profile: AccountProfile; readonly accounts?: AccountsApi };
}

const TEST_PROFILE: AccountProfile = {
  id: 'local',
  username: 'me',
  nickname: 'Me',
  avatar: { kind: 'none' },
  style: 'neon',
  hasPassword: false,
  profileId: 'local',
  hasRecoveryKey: false,
};

const ONBOARDED = 'azu.onboarded';
const THEME = 'azu.theme';
const DEVELOPER = 'azu.developer';
const MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

/** The saved light/dark choice, for screens shown before an account opens. */
export const savedTheme = (prefs: PrefsPort): ThemePref => parseTheme(prefs.get(THEME));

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
  const { clock } = deps;
  const cloud = deps.cloud
    ? createCloudSync({
        wire: deps.cloud,
        db: deps.db,
        nowUtc: () => clock.nowUtcMs(),
        prefs: deps.prefs ?? memoryPrefs(),
        profileKey: deps.account?.profile.id ?? 'local',
        deviceLabel: deps.device ? 'phone' : 'PC',
      })
    : undefined;
  // Cloud sync writes through `deps.db`; only the app's own writes schedule an upload.
  const db = cloud
    ? watchWrites(deps.db, () => {
        cloud.noteLocalChange();
      })
    : deps.db;
  if (cloud) {
    void cloud.start();
    cloud.onRemoteRows(() => {
      deps.onRemindersMayChange?.([]);
    });
  }
  /** Wi-Fi sync writes around the task service, so what follows a write is done here. */
  const wifiSync = ({ lan, wire }: NonNullable<ApiDeps['lanSync']>): SyncSessionApi => {
    const session = syncSessionApi(
      {
        ...lan,
        async keepLink(keep) {
          const r = await lan.keepLink(keep);
          // A link that was just kept must show in the online sync section without a restart.
          if (r.ok && r.value === 'received') await cloud?.start();
          return r;
        },
      },
      wire,
      db,
    );
    return {
      ...session,
      async run(scanned, decide, approve) {
        const r = await session.run(scanned, decide, approve);
        if (r.ok && r.value.applied > 0) deps.onRemindersMayChange?.([]);
        return r;
      },
    };
  };
  const prefs = deps.prefs ?? memoryPrefs();
  let profile = deps.account?.profile ?? TEST_PROFILE;
  const accounts = deps.account?.accounts;
  // First-run state belongs to each account: a new account gets the welcome steps too.
  const onboarded = deps.account ? `${ONBOARDED}.${profile.id}` : ONBOARDED;
  const developer = deps.account ? `${DEVELOPER}.${profile.id}` : DEVELOPER;
  const service = new TaskService({
    storage: new SqliteStore(db, clock),
    clock,
    ids: deps.ids,
    dayStartsAt: deps.dayStartsAt,
    ...(deps.onRemindersMayChange ? { onRemindersMayChange: deps.onRemindersMayChange } : {}),
  });
  const today = () => effectiveToday(clock.nowUtcMs(), clock.currentTimezone(), deps.dayStartsAt());
  // A habit has no start date, so the schedule repeats it back forever. Before today, hide
  // tasks made after that day: they could not have been done then and are not misses.
  const asOf = async (day: CivilDate, real: CivilDate): Promise<TodayView> => {
    const view = await loadToday(db, day);
    if (diffDays(day, real) >= 0) return view;
    const zone = clock.currentTimezone();
    const existed = (t: Task) => diffDays(utcToLocal(t.createdAtUtc, zone).date, day) <= 0;
    return {
      ...view,
      timed: view.timed.filter((i) => existed(i.task)),
      anytime: view.anytime.filter((i) => existed(i.task)),
      done: view.done.filter((i) => existed(i.task)),
    };
  };

  const api: AzuApi = {
    quickAddContext: () => ({ today: today(), dateOrder: deps.dateOrder }),
    async today(date) {
      const real = today();
      const day = date ?? real;
      const [view, stats, inbox] = await Promise.all([
        asOf(day, real),
        loadStats(db, real),
        loadInbox(db),
      ]);
      // Overdue is about now: another day shows only what is planned for it.
      return {
        view: day === real ? view : { ...view, overdue: [] },
        stats,
        inboxCount: inbox.length,
        today: real,
      };
    },
    async dayLoads(from, count) {
      const days = Array.from({ length: Math.min(Math.max(count, 0), 62) }, (_, i) =>
        addDays(from, i),
      );
      const real = today();
      const views = await Promise.all(days.map((d) => asOf(d, real)));
      return views.map((v) => ({
        date: v.date,
        due: v.timed.length + v.anytime.length + v.done.length,
        done: v.done.length,
      }));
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
      if (prefs.get(onboarded) === '1') return false;
      // Someone who already has tasks (an update, a restore) never needs the first run.
      if (await hasAnyTask(db)) {
        prefs.set(onboarded, '1');
        return false;
      }
      return true;
    },
    theme: () => parseTheme(prefs.get(THEME)),
    setTheme: (t) => {
      prefs.set(THEME, JSON.stringify(t));
    },
    developerOptions: () => prefs.get(developer) === '1',
    setDeveloperOptions: (on) => {
      prefs.set(developer, on ? '1' : '0');
    },
    profile: () => profile,
    async updateProfile(patch) {
      const r = accounts ? await accounts.update(patch) : ({ ok: true } as const);
      if (r.ok) profile = { ...profile, ...patch };
      return r;
    },
    async setPassword(current, next) {
      if (!accounts?.passwords)
        return { ok: false, code: 'invalid', message: 'Passwords are not available here.' };
      const r = await accounts.setPassword(current, next);
      if (r.ok) profile = { ...profile, hasPassword: next !== null };
      return r;
    },
    accounts,
    finishOnboarding: () => {
      prefs.set(onboarded, '1');
    },
    testerFacts: () => loadTesterFacts(db, today(), clock.nowUtcMs()),
    notifications: deps.notifications,
    backups: deps.backups,
    device: deps.device,
    sync: deps.lanSync ? wifiSync(deps.lanSync) : undefined,
    cloud,
    agents: deps.agents ? serveAgents(deps.agents, () => api) : undefined,
  };
  return api;
}

/** Runs assistants' calls through `api` and tells the screens when one changed something. */
function serveAgents(native: AgentNative, api: () => AzuApi): AgentsApi {
  const listeners = new Set<() => void>();
  // Deferred a tick: `api` is still being built when this is called.
  void Promise.resolve()
    .then(() =>
      native.serve(async (tool, args, level) => {
        const outcome = await runAgentTool(api(), tool, args, level);
        if (changesData(tool)) for (const l of listeners) l();
        return outcome;
      }),
    )
    .catch((e: unknown) => {
      console.error('assistant access is not available', e);
    });
  return {
    status: () => native.status(),
    setEnabled: (enabled, password) => native.setEnabled(enabled, password),
    add: (name, level, password) => native.add(name, level, password),
    setLevel: (id, level, password) => native.setLevel(id, level, password),
    revoke: (id) => native.revoke(id),
    saveBundle: () => native.saveBundle(),
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
