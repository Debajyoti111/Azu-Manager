import {
  addDays,
  atLevel,
  ATTACHMENT,
  AVATARS,
  diffDays,
  effectiveToday,
  err,
  FRAMES,
  FREE_LIMITS,
  isPicture,
  LogService,
  mayWear,
  needsPlus,
  PLUS_LIMITS,
  ProjectService,
  utcToLocal,
  TaskService,
  webUrl,
  type CivilDate,
  type ClockPort,
  type DateOrder,
  type EntityId,
  type IdPort,
  type Look,
  type Task,
  type TodayView,
  type WallTime,
} from '@azu/core';
import {
  loadAttachment,
  loadAttachmentChunks,
  loadFileUsage,
  loadLogs,
  loadNote,
  loadPages,
  loadProjectPage,
  purgeFiles,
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
  AvatarPref,
  AzuApi,
  BackupsApi,
  DeviceApi,
  HandwritingApi,
  NotificationsApi,
  AccountProfile,
  AgentLevel,
  AgentsApi,
  AccountResult,
  AccountsApi,
  LanSyncApi,
  ThemeMode,
  SyncSessionApi,
  ThemePref,
  ValueResult,
} from '@azu/ui';
import { runAgentTool, changesData, type AgentOutcome } from './agent-handler.js';
import { createCloudSync, watchWrites, type CloudWire } from './cloud-sync.js';
import type { Plus } from './plus.js';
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

/** What leaves the app: a web page to the browser, a copy of a file to where the person picks. */
export interface OutsidePort {
  /** `url` has passed `webUrl`. Rejects when nothing can open it. */
  openLink(url: string): Promise<void>;
  /** False when the person cancels. `parts` reads the bytes, for a platform that needs them. */
  saveFile(
    file: { readonly id: EntityId; readonly name: string; readonly mime: string },
    parts: () => Promise<readonly string[]>,
  ): Promise<boolean>;
}

const NOT_ARRIVED = 'Part of this file has not arrived from your other device yet.';

const failed = (e: unknown): Extract<AccountResult, { ok: false }> => {
  const x = e as { code?: unknown; message?: unknown } | null;
  return {
    ok: false,
    code: typeof x?.code === 'string' ? x.code : 'internal',
    message: typeof x?.message === 'string' ? x.message : String(e),
  };
};

/** Cut so that the parts join into one valid base64 text (`ATTACHMENT.chunkBytes`). */
function base64Parts(bytes: Uint8Array): string[] {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += ATTACHMENT.chunkBytes) {
    const part = bytes.subarray(i, i + ATTACHMENT.chunkBytes);
    let text = '';
    // In steps: a call takes only so many arguments.
    for (let j = 0; j < part.length; j += 8192)
      text += String.fromCharCode(...part.subarray(j, j + 8192));
    out.push(btoa(text));
  }
  return out;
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
  readonly handwriting?: HandwritingApi;
  readonly prefs?: PrefsPort;
  readonly outside?: OutsidePort;
  /** Wi-Fi sync (Tauri only); the web build leaves it out and has file backup only. */
  readonly lanSync?: { readonly lan: LanSyncApi; readonly wire: LanWire };
  /** Cloud sync (Tauri only). */
  readonly cloud?: CloudWire;
  /** Assistant access (Windows app only). */
  readonly agents?: AgentNative;
  /** Questline Plus, where it can be bought. Without it nothing is limited. */
  readonly plus?: Plus;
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
/** Why the free version can't change to this picture. What someone already wears always stays. */
function lookProblem(now: AvatarPref, next: AvatarPref, level: number): string | null {
  const locked = (looks: readonly Look[], id: string) => {
    const look = looks.find((l) => l.id === id);
    if (look && mayWear(look, level, FREE_LIMITS)) return null;
    return look?.level == null
      ? `${look?.name ?? 'This'} comes with Questline Plus.`
      : `${look.name} unlocks at level ${String(look.level)}, or with Questline Plus.`;
  };
  if (next.frame !== undefined && next.frame !== now.frame) {
    const problem = locked(FRAMES, next.frame);
    if (problem !== null) return problem;
  }
  if (next.kind === 'preset' && !(now.kind === 'preset' && now.id === next.id))
    return locked(AVATARS, next.id);
  if (next.kind === 'image' && !(now.kind === 'image' && now.dataUrl === next.dataUrl))
    return 'Your own picture comes with Questline Plus.';
  return null;
}

export function createAzuApi(deps: ApiDeps): AzuApi {
  const { clock } = deps;
  const limits = () => deps.plus?.view().limits ?? PLUS_LIMITS;
  const cloud = deps.cloud
    ? createCloudSync({
        wire: deps.cloud,
        db: deps.db,
        nowUtc: () => clock.nowUtcMs(),
        prefs: deps.prefs ?? memoryPrefs(),
        profileKey: deps.account?.profile.id ?? 'local',
        deviceLabel: deps.device ? 'phone' : 'PC',
        access: () => {
          const v = deps.plus?.view();
          return !v || v.limits.cloudSync
            ? v?.state.kind === 'grace' && !v.fromPhone
              ? 'ending'
              : 'yes'
            : 'no';
        },
      })
    : undefined;
  let mayUpload = limits().cloudSync;
  deps.plus?.subscribe(() => {
    const may = limits().cloudSync;
    // Paused sync goes on where it stopped.
    if (may && !mayUpload) void cloud?.check();
    mayUpload = may;
  });
  // Cloud sync writes through `deps.db`; only the app's own writes schedule an upload.
  const db = cloud
    ? watchWrites(deps.db, () => {
        cloud.noteLocalChange();
      })
    : deps.db;
  // Before the first download, which stores parts of files ahead of the rows that name them.
  const purged = purgeFiles(deps.db, clock.nowUtcMs()).catch((e: unknown) => {
    console.error('old deleted files were not cleared', e);
  });
  if (cloud) {
    void purged.then(() => cloud.start());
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
  const storage = new SqliteStore(db, clock);
  const projects = new ProjectService({ storage, clock, ids: deps.ids });
  const logs = new LogService({ storage, ids: deps.ids });
  /** What is in a project includes tasks with reminders. */
  const remindersFollow = <T extends { readonly ok: boolean }>(r: T): T => {
    if (r.ok) deps.onRemindersMayChange?.([]);
    return r;
  };
  const service = new TaskService({
    storage,
    clock,
    ids: deps.ids,
    dayStartsAt: deps.dayStartsAt,
    ...(deps.onRemindersMayChange ? { onRemindersMayChange: deps.onRemindersMayChange } : {}),
  });
  /** The limits with what this profile's level has unlocked. */
  const room = async () => atLevel(limits(), (await loadStats(db, today())).level);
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
    xpHistory: () => loadXpHistory(db, today(), limits().historyDays),
    task: (id) => loadTaskDetail(db, id, today()),
    createTask: (input) => service.createTask(input),
    updateTask: (id, edit) => service.updateTask(id, edit),
    setCompleted: (id, completed, all) => service.setCompleted(id, completed, all),
    setStage: (id, stage, all) => service.setStage(id, stage, all),
    setOccurrence: (id, date, state) => service.setOccurrence(id, date, state),
    deleteTask: (id) => service.deleteTask(id),
    addSubtask: (taskId, text) => service.addSubtask(taskId, text),
    setSubtaskDone: (taskId, subtaskId, done) => service.setSubtaskDone(taskId, subtaskId, done),
    renameSubtask: (taskId, subtaskId, text) => service.renameSubtask(taskId, subtaskId, text),
    deleteSubtask: (taskId, subtaskId) => service.deleteSubtask(taskId, subtaskId),
    async createProject(draft) {
      const full = needsPlus(await room(), 'projects', (await loadProjects(db)).length);
      return full ? err(full) : projects.createProject(draft);
    },
    updateProject: (id, edit) => projects.updateProject(id, edit),
    projectPage: (id) => loadProjectPage(db, id),
    removeCover: (id) => projects.removeCover(id),
    milestones: (projectId) => loadMilestones(db, projectId),
    createMilestone: (projectId, draft) => projects.createMilestone(projectId, draft),
    updateMilestone: (id, draft) => projects.updateMilestone(id, draft),
    setMilestoneDone: (id, done) => projects.setMilestoneDone(id, done),
    saveLink: (projectId, draft, id) => projects.saveLink(projectId, draft, id),
    remove: async (root) => {
      const r = await projects.remove(root);
      return root.type === 'project' ? remindersFollow(r) : r;
    },
    restore: async (root) =>
      root.type === 'task'
        ? service.restoreTask(root.id)
        : root.type === 'project'
          ? remindersFollow(await projects.restore(root))
          : projects.restore(root),
    logs: () => loadLogs(db, today()),
    note: (id) => loadNote(db, id),
    pages: (id) => loadPages(db, id),
    notes: () => loadNotes(db),
    async saveNote(draft, id) {
      if (id === undefined && draft.kind === 'diary') {
        const { diaries } = await loadLogs(db, today());
        const full = needsPlus(await room(), 'diaries', diaries.length);
        if (full) return err(full);
      }
      return logs.saveNote(draft, id);
    },
    async addFile(owner, { bytes, ...file }) {
      // Refused by its size before the work of encoding it.
      const tooBig = bytes.length > ATTACHMENT.maxFile;
      const full = tooBig
        ? null
        : needsPlus(limits(), 'fileBytes', await loadFileUsage(db), bytes.length);
      if (full) return err(full);
      return logs.addAttachment(owner, {
        ...file,
        size: bytes.length,
        chunks: tooBig ? [] : base64Parts(bytes),
      });
    },
    fileUsage: () => loadFileUsage(db),
    file: (id) => loadAttachment(db, id),
    async picture(id) {
      const a = await loadAttachment(db, id);
      if (!a || !isPicture(a.mime)) return null;
      const parts = await loadAttachmentChunks(db, id, a.chunkCount);
      return parts && `data:${a.mime};base64,${parts.join('')}`;
    },
    async saveFile(id): Promise<ValueResult<boolean>> {
      if (!deps.outside)
        return { ok: false, code: 'unavailable', message: 'Files cannot be saved here.' };
      try {
        const a = await loadAttachment(db, id);
        if (!a) return { ok: false, code: 'not_found', message: 'That file no longer exists.' };
        const value = await deps.outside.saveFile(a, async () => {
          const parts = await loadAttachmentChunks(db, id, a.chunkCount);
          if (!parts) throw new Error(NOT_ARRIVED);
          return parts;
        });
        return { ok: true, value };
      } catch (e) {
        return failed(e);
      }
    },
    async openLink(text) {
      const url = webUrl(text);
      if (!url || !deps.outside)
        return { ok: false, code: 'invalid', message: 'This is not a web address.' };
      try {
        await deps.outside.openLink(url);
        return { ok: true };
      } catch (e) {
        return failed(e);
      }
    },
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
      const { style = profile.style } = patch;
      if (style !== profile.style && style !== 'neon' && !limits().allStyles)
        return {
          ok: false,
          code: 'plus_needed',
          message: 'This style is part of Questline Plus.',
        };
      if (patch.avatar && !limits().allLooks) {
        const { level } = await loadStats(db, today());
        const message = lookProblem(profile.avatar, patch.avatar, level);
        if (message !== null) return { ok: false, code: 'locked', message };
      }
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
    handwriting: deps.handwriting,
    sync: deps.lanSync ? wifiSync(deps.lanSync) : undefined,
    cloud,
    plus: deps.plus,
    agents: deps.agents
      ? serveAgents(
          deps.agents,
          () => api,
          () => limits().agentAccess,
        )
      : undefined,
  };
  return api;
}

/** Runs assistants' calls through `api` and tells the screens when one changed something. */
function serveAgents(native: AgentNative, api: () => AzuApi, allowed: () => boolean): AgentsApi {
  const listeners = new Set<() => void>();
  // Deferred a tick: `api` is still being built when this is called.
  void Promise.resolve()
    .then(() =>
      native.serve(async (tool, args, level) => {
        if (!allowed())
          return {
            ok: false,
            code: 'plus_needed',
            message: 'AI assistant access is part of Questline Plus.',
          };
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
