import {
  addDays,
  ATTACHMENT,
  AVATARS,
  diffDays,
  effectiveToday,
  FRAMES,
  isPicture,
  LogService,
  mayWear,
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
  loadPlanned,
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
  keepFirstUse,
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
  TipWay,
  ValueResult,
} from '@azu/ui';
import { runAgentTool, changesData, type AgentOutcome } from './agent-handler.js';
import { createCloudSync, watchWrites, type CloudWire } from './cloud-sync.js';
import { syncSessionApi, type LanWire } from './lan-sync.js';
import { createTips } from './tips.js';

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

/** Remembers the first use (UTC ms) somewhere that outlives the app's own data. */
export interface FirstUseKeeper {
  /** Null when nothing is kept; rejects when it cannot tell. */
  readonly recall: () => Promise<number | null>;
  readonly keep: (time: number) => Promise<void>;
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
  /** Left out, the app asks for no tips. */
  readonly tips?: TipWay;
  /** Left out, the first use is known only from this device's data, backups and sync. */
  readonly firstUse?: FirstUseKeeper;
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
/** '1' while the first-time tour is due. Absent for profiles from before there was one. */
const TOUR = 'azu.tour';
const THEME = 'azu.theme';
const DEVELOPER = 'azu.developer';
/** For the whole device: someone's second profile did not start later than their first. */
const FIRST_USE = 'azu.firstUse';
const KEPT_LOOKS = 'azu.looks.kept';
const BEST_LEVEL = 'azu.level.best';
/** Whole weeks of the activity history, a little over a year. */
const HISTORY_DAYS = 53 * 7;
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

/** The locked-by-level things in a picture. */
const worn = (a: AvatarPref): readonly Look[] => [
  ...FRAMES.filter((f) => f.id === a.frame),
  ...(a.kind === 'preset' ? AVATARS.filter((l) => l.id === a.id) : []),
];

function parseKept(raw: string | null): readonly string[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Why this level can't change to that picture. What someone already wears always stays. */
function lookProblem(
  now: AvatarPref,
  next: AvatarPref,
  level: number,
  kept: readonly string[],
): string | null {
  const before = worn(now);
  const locked = worn(next).find((l) => !before.includes(l) && !mayWear(l, level, kept));
  return locked ? `${locked.name} unlocks at level ${String(locked.level)}.` : null;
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
  const prefs = deps.prefs ?? memoryPrefs();
  // Before the first download, which stores parts of files ahead of the rows that name them.
  const purged = purgeFiles(deps.db, clock.nowUtcMs()).catch((e: unknown) => {
    console.error('old deleted files were not cleared', e);
  });
  const recordFirstUse = async (known: number | null) => {
    const first = await keepFirstUse(deps.db, clock, known);
    if (first !== null) prefs.set(FIRST_USE, String(first));
    return first;
  };
  const ready = purged.then(async () => {
    try {
      await recordFirstUse(Number(prefs.get(FIRST_USE) ?? NaN));
    } catch (e) {
      console.error('the first use was not recorded', e);
    }
  });
  const keeper = deps.firstUse;
  if (keeper)
    // Apart from `ready`: the keeper may answer late or never, and sync does not wait for it.
    void ready
      .then(async () => {
        // When this fails nothing is kept either, or a later time could replace an earlier one.
        const first = await recordFirstUse(await keeper.recall());
        // At every start, because where the keeper may store it can have changed since.
        if (first !== null) await keeper.keep(first);
      })
      .catch((e: unknown) => {
        console.error('the first use was not kept outside the app', e);
      });
  if (cloud) {
    void ready.then(() => cloud.start());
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
  let profile = deps.account?.profile ?? TEST_PROFILE;
  const accounts = deps.account?.accounts;
  // First-run state belongs to each account: a new account gets the welcome steps too.
  const onboarded = deps.account ? `${ONBOARDED}.${profile.id}` : ONBOARDED;
  const tour = deps.account ? `${TOUR}.${profile.id}` : TOUR;
  const developer = deps.account ? `${DEVELOPER}.${profile.id}` : DEVELOPER;
  const keptKey = deps.account ? `${KEPT_LOOKS}.${profile.id}` : KEPT_LOOKS;
  const bestKey = deps.account ? `${BEST_LEVEL}.${profile.id}` : BEST_LEVEL;
  const keptLooks = () => parseKept(prefs.get(keptKey));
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
    localNow: () => utcToLocal(deps.clock.nowUtcMs(), deps.clock.currentTimezone()),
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
    planned: () => loadPlanned(db, today()),
    trash: () => loadTrash(db),
    search: (text) => searchTasks(db, text),
    stats: () => loadStats(db, today()),
    xpHistory: () => loadXpHistory(db, today(), HISTORY_DAYS),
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
    createProject: (draft) => projects.createProject(draft),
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
    saveNote: (draft, id) => logs.saveNote(draft, id),
    async addFile(owner, { bytes, ...file }) {
      // Refused by its size before the work of encoding it.
      const tooBig = bytes.length > ATTACHMENT.maxFile;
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
    replaceReminder: (taskId, reminderId, input) =>
      service.replaceReminder(taskId, reminderId, input),
    deleteReminder: (taskId, reminderId) => service.deleteReminder(taskId, reminderId),
    async onboardingNeeded() {
      if (prefs.get(onboarded) === '1') return false;
      // Someone who already has tasks (an update, a restore) never needs the first run.
      if (await hasAnyTask(db)) {
        prefs.set(onboarded, '1');
        return false;
      }
      // Now, not when the first run ends: the app may be closed halfway through it.
      prefs.set(tour, '1');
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
    keptLooks,
    reachLevel(level) {
      const best = Number(prefs.get(bestKey) ?? 0);
      if (level <= best) return false;
      prefs.set(bestKey, String(level));
      const earned = [...AVATARS, ...FRAMES].filter((l) => mayWear(l, level)).map((l) => l.id);
      prefs.set(keptKey, JSON.stringify([...new Set([...keptLooks(), ...earned])]));
      return true;
    },
    async updateProfile(patch) {
      let kept: readonly string[] | null = null;
      if (patch.avatar) {
        const { level } = await loadStats(db, today());
        const message = lookProblem(profile.avatar, patch.avatar, level, keptLooks());
        if (message !== null) return { ok: false, code: 'locked', message };
        // Taking a look off must not lose it for someone who had it before levels unlocked it.
        const early = worn(profile.avatar).filter((l) => !mayWear(l, level, keptLooks()));
        if (early.length > 0) kept = [...keptLooks(), ...early.map((l) => l.id)];
      }
      const r = accounts ? await accounts.update(patch) : ({ ok: true } as const);
      if (r.ok) {
        profile = { ...profile, ...patch };
        if (kept) prefs.set(keptKey, JSON.stringify(kept));
      }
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
    takeTour() {
      const due = prefs.get(tour) === '1';
      if (due) prefs.set(tour, '0');
      return due;
    },
    testerFacts: () => loadTesterFacts(db, today(), clock.nowUtcMs()),
    notifications: deps.notifications,
    backups: deps.backups,
    device: deps.device,
    handwriting: deps.handwriting,
    tips: deps.tips && createTips(deps.tips, prefs, () => clock.nowUtcMs()),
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
