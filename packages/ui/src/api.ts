import { PLUS_LIMITS } from '@azu/core';
import { fileSize } from './dates.js';
import type {
  Attachment,
  AttachmentOwner,
  CivilDate,
  Milestone,
  MilestoneDraft,
  Note,
  NoteDraft,
  DomainError,
  EntityId,
  HabitView,
  LinkDraft,
  LogsView,
  NewReminder,
  NewTask,
  Project,
  PlanLimits,
  PlusState,
  ProjectDraft,
  ProjectEdit,
  ProjectLink,
  ProjectPage,
  ProjectView,
  Reminder,
  QuickAddContext,
  Result,
  StatsView,
  Subtask,
  Task,
  TaskEdit,
  TesterFacts,
  TodayView,
  TrashItem,
  TreeRoot,
} from '@azu/core';

/** What the device allows for reminders (§8.1.1); absent where the platform has none yet. */
export interface ReminderAccess {
  readonly notificationsEnabled: boolean;
  /** Without it alarms may be a few minutes late. */
  readonly exactAlarms: boolean;
  readonly fullScreen: boolean;
}

export interface NotificationsApi {
  status(): Promise<ReminderAccess>;
  requestPermission(): Promise<boolean>;
  openExactAlarmSettings(): Promise<void>;
  openNotificationSettings(): Promise<void>;
  openFullScreenSettings(): Promise<void>;
  /** A platform limit the user must know about (the browser's tab-open-only reminders). */
  readonly limitation?: string;
}

export interface BackupStatus {
  readonly lastBackupUtc: number | null;
  readonly folderSet: boolean;
}

export type RestoreOutcome =
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'restored'; readonly rows: number }
  /** Encrypted with another password or device: call `unlock` with its password or recovery key. */
  | { readonly outcome: 'locked' }
  | { readonly outcome: 'failed'; readonly message: string };

/** `.azubackup` through the system file picker (§9.2); absent where not built yet. */
export interface BackupsApi {
  status(): Promise<BackupStatus>;
  /** Resolves false when the user cancels the picker. */
  exportNow(): Promise<boolean>;
  /** Replace everything; the current data is saved on the device first. */
  restore(): Promise<RestoreOutcome>;
  /** Opens the backup `restore` reported as locked. Absent where backups are never locked. */
  unlock?: (secret: string) => Promise<RestoreOutcome>;
  /** Absent where a chosen folder cannot be kept (the browser). */
  pickFolder?: () => Promise<boolean>;
}

export type ThemeMode = 'system' | 'light' | 'dark';
export interface ThemePref {
  readonly mode: ThemeMode;
}

/** The profile picture: one of Azu's characters or a small photo the user picked. */
export type AvatarPref = (
  | { readonly kind: 'none' }
  | { readonly kind: 'preset'; readonly id: string }
  /** A downscaled `data:image/jpeg` URL. */
  | { readonly kind: 'image'; readonly dataUrl: string }
) & {
  /** The id of the frame around it. */
  readonly frame?: string;
};

/** The two looks (§11.2): Neon (cut corners, glow) and Minimal (rounded, plain). */
export type UiStyle = 'neon' | 'minimal';

/** One account on this device. Each has its own database; the hash never reaches the UI. */
export interface AccountProfile {
  readonly id: string;
  readonly username: string;
  readonly nickname: string;
  readonly avatar: AvatarPref;
  readonly style: UiStyle;
  readonly hasPassword: boolean;
  /** Same on every device that holds this profile; sync and import match on it (DESIGN.md §9.3). */
  readonly profileId: string;
  /** Sync stays off until a recovery key is saved (DESIGN.md §9.3.1). */
  readonly hasRecoveryKey: boolean;
}

export interface NewAccount {
  readonly username: string;
  readonly nickname: string;
  readonly avatar: AvatarPref;
  readonly style: UiStyle;
  readonly password: string | null;
}

export type ProfilePatch = Partial<Pick<AccountProfile, 'nickname' | 'avatar' | 'style'>>;

export type AccountResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** e.g. taken, invalid, wrong_password, locked_out, corrupt. */
      readonly code: string;
      readonly message: string;
      readonly retryAfterMs?: number;
    };

export interface AccountsState {
  readonly accounts: readonly AccountProfile[];
  readonly current: string | null;
  readonly lastUsed: string | null;
  /** Data from before accounts existed; the first account takes it over. */
  readonly hasEarlierData: boolean;
}

/** The device's accounts (§10.2): the Rust side on Android and Windows, the page on the web. */
export interface AccountsApi {
  state(): Promise<AccountsState>;
  /** How many profiles the plan holds on this device; absent where there is no limit. */
  profileLimit?(): number;
  /** Creates the account and opens it. */
  create(input: NewAccount): Promise<AccountResult>;
  open(id: string, password: string | null): Promise<AccountResult>;
  /** Changes the open account's own profile. */
  update(patch: ProfilePatch): Promise<AccountResult>;
  /** Sets (next), changes or removes (null) the open account's password. */
  setPassword(current: string | null, next: string | null): Promise<AccountResult>;
  /**
   * Closes the open account and restarts: into `id` (asking its password, if it has one), or
   * at the account list when no id is given.
   */
  switchAccount(id?: string): void;
  /** False where a password could not protect anything (the browser). */
  readonly passwords: boolean;
  /** Shown once; only its hash is kept. Needs the open profile's password. */
  createRecoveryKey?(password: string): Promise<ValueResult<string>>;
  /** Sets a new password on a locked profile from the sign-in screen. */
  resetPassword?(id: string, recoveryKey: string, next: string): Promise<AccountResult>;
  /**
   * Deletes the open profile and all its data on this device. `confirm` must be "DELETE";
   * a locked profile also needs its password. The app then restarts at the account list.
   */
  deleteAccount?(confirm: string, password: string | null): Promise<AccountResult>;
  /** Wi-Fi sync (DESIGN.md §9.3.1); absent on the web build, which has file backup only. */
  readonly lan?: LanSyncApi | undefined;
}

export type ValueResult<T> =
  { readonly ok: true; readonly value: T } | Extract<AccountResult, { ok: false }>;

/** The QR this device shows: drawn by the UI from its modules, never as markup. */
export interface SyncCode {
  readonly width: number;
  readonly modules: readonly boolean[];
  readonly text: string;
  readonly fingerprint: string;
  readonly expiresInMs: number;
}

export interface SyncPeer {
  readonly profileId: string;
  readonly username: string;
  readonly deviceName: string;
  /** The other device has no profile yet and asks for a copy. */
  readonly import: boolean;
  readonly fingerprint: string;
  /** This device's own, to compare with what the other screen shows. */
  readonly myFingerprint: string;
  /**
   * The online sync link after the sync: `offer` = this device has it and may share it,
   * `await` = the other one may share it with this one.
   */
  readonly link: 'offer' | 'await' | 'none';
}

export type SyncChoice = 'merge' | 'use_other' | 'keep_this';

export interface SyncCounts {
  readonly projects: number;
  readonly tasks: number;
  readonly notes: number;
  readonly newestChangeUtc: number | null;
}

/** What a person counts, for saying what moved. */
export interface DataSummary {
  readonly projects: number;
  /** One-off tasks; habits are counted apart. */
  readonly tasks: number;
  readonly habits: number;
  readonly notes: number;
}

export interface SyncOutcome {
  /** `declined`: the showing device did not allow this one. */
  readonly choice: SyncChoice | 'cancelled' | 'declined' | 'nothing';
  /** Items a merge changed here. */
  readonly applied: number;
  /** Items a merge changed on the other device. */
  readonly sent: number;
  /** What this device holds now. */
  readonly totals: DataSummary;
}

/** Whether online sync came along with a copy or a share. */
export type LinkResult = 'received' | 'none' | 'failed';

/** Another device's online storage, to agree to before it is kept here. */
export interface LinkOffer {
  readonly provider: string;
  /** Null for Google Drive. */
  readonly project: string | null;
  readonly account: string;
}

/**
 * One Wi-Fi session at a time. `importing` means "this device has no profile yet". The open
 * profile's password is asked before a code is shown or scanned; Rust checks it again.
 */
export interface LanSyncApi {
  /** Android has a camera scanner; a PC always shows the code instead. */
  readonly canScan: boolean;
  showCode(password: string | null, importing: boolean): Promise<ValueResult<SyncCode>>;
  /** After `showCode`: resolves when a device connects, or the code fails or expires. */
  waitForPeer(): Promise<ValueResult<SyncPeer>>;
  /** Opens the camera; null when the person backs out. Fails when the camera is refused. */
  scan(): Promise<string | null>;
  connect(
    password: string | null,
    code: string,
    importing: boolean,
  ): Promise<ValueResult<SyncPeer>>;
  stop(): Promise<void>;
  /** Import: receives the other device's copy and creates the profile here with `password`. */
  receiveProfile(
    password: string,
  ): Promise<ValueResult<{ readonly moved: DataSummary; readonly link: LinkResult | LinkOffer }>>;
  /** For a peer with `link: 'offer'`: sends the link when approved, a refusal otherwise. */
  shareLink(approved: boolean): Promise<AccountResult>;
  /** For a peer with `link: 'await'`: waits for that answer. */
  takeLink(): Promise<ValueResult<LinkResult | LinkOffer>>;
  /** Answers an offer from `takeLink` or `receiveProfile`. */
  keepLink(keep: boolean): Promise<ValueResult<LinkResult>>;
}

/** The open profile's half of a session; `run` needs the database, so it lives on AzuApi. */
export interface SyncSessionApi {
  readonly lan: LanSyncApi;
  /**
   * Runs the session with a connected peer. `scanned` says this device scanned the code; that
   * side's person decides through `decide` (null = cancel) and the other side follows. The
   * showing side's person first allows the peer through `approve`.
   */
  run(
    scanned: boolean,
    decide: (mine: SyncCounts, theirs: SyncCounts) => Promise<SyncChoice | null>,
    approve: () => Promise<boolean>,
  ): Promise<ValueResult<SyncOutcome>>;
  /**
   * For a peer that is importing: sends this whole profile. Call only after the person said
   * yes. `confirmed` is false when the other device is too old to say it saved the copy.
   */
  sendProfile(): Promise<ValueResult<{ readonly moved: DataSummary; readonly confirmed: boolean }>>;
}

/** Data moving between this device and the cloud, whichever backend it is. */
export type CloudActivity =
  | { readonly phase: 'download' }
  | { readonly phase: 'upload'; readonly done: number; readonly total: number };

export type CloudProvider = 'drive' | 'supabase' | 'firebase';

/** A project of the person's own. Public values only. */
export type CloudProject =
  | { readonly provider: 'supabase'; readonly url: string; readonly key: string }
  | { readonly provider: 'firebase'; readonly apiKey: string; readonly projectId: string };

/** Which storage a view is about. Absent means Google Drive. */
export interface CloudPlace {
  readonly provider?: CloudProvider;
  readonly project?: CloudProject | null;
  /** False in a build that has no Google sign-in. */
  readonly driveAvailable?: boolean;
  /** Another storage is signed in: move there, or keep this one. */
  readonly switchingTo?: CloudProvider | null;
  /** Why a connect was refused: the profile moved away from the signed-in storage. */
  readonly moved?: string | null;
}

/** What cloud sync is doing for the open profile. */
export type CloudView = CloudPlace & CloudStateView;

type CloudStateView =
  /** Still asking the platform, or this build has no cloud sync. */
  | { readonly state: 'loading' | 'unavailable' | 'disconnected' }
  /**
   * This profile came from another device that syncs with `account`. Nothing is read from or
   * sent to the cloud until the person signs in to that account here.
   */
  | { readonly state: 'signin_needed'; readonly account: string }
  /** Signed in; a code or recovery key and the "Connecting sync" choice are still to come. */
  | { readonly state: 'setup'; readonly account: string }
  | {
      readonly state: 'ready';
      readonly account: string;
      readonly syncing: boolean;
      /** Set while something is being uploaded or downloaded. */
      readonly activity: CloudActivity | null;
      readonly lastSyncedUtc: number | null;
      /** Why the last sync did not finish. `code` is stable: offline, unauthorized, quota… */
      readonly error: { readonly code: string; readonly message: string } | null;
      /** Local changes not uploaded yet. */
      readonly pending: number;
      readonly autoSync: boolean;
      /** A short line about changes that just arrived, until it is dismissed. */
      readonly note: string | null;
      /**
       * The sync key: in force, saved and waiting to upload, or not made yet (the copy still
       * opens with recovery keys).
       */
      readonly keyState?: 'active' | 'pending' | 'none' | 'unknown';
      /** The key this person has may not be the active one. */
      readonly keyNotice?: 'lost' | 'changed' | null;
      /** Ask once to make a sync key. */
      readonly keyPrompt?: boolean;
    };

/** What connecting will do, once the cloud copy is unlocked. */
export interface CloudUnlocked {
  readonly mine: SyncCounts;
  readonly theirs: SyncCounts;
  /** False when unlocked with a code: replacing the cloud copy needs the sync key. */
  readonly canReplace: boolean;
  /** Some of the online data does not decrypt: the only choices are to replace it or stop. */
  readonly unreadable?: boolean;
}

/** Where a move to another storage stands. The old storage stays in use until "done". */
export type CloudMoveStep =
  | { readonly kind: 'old_unreachable'; readonly message: string }
  /** This device cannot bring the old sync key along: make one for the new storage. */
  | { readonly kind: 'new_key' }
  /** The new storage has data under another key. */
  | { readonly kind: 'need_key'; readonly canReplace: boolean }
  | ({ readonly kind: 'choose' } & CloudUnlocked)
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'done'; readonly othersTold: boolean };

/** An "Add a device" code, shown once. */
export interface CloudDeviceCode {
  readonly code: string;
  readonly expiresAtUtc: number;
}

/**
 * Cloud sync for the open profile (DESIGN.md §9.3). Sign-in, keys and the network stay on the
 * native side; this moves only choices, counts and state.
 */
export interface CloudSyncApi {
  view(): CloudView;
  /** Called after every change of `view()`. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Called after rows from another device were applied here. */
  onRemoteRows(listener: () => void): () => void;
  /** Opens the provider's sign-in. */
  connect(): Promise<AccountResult>;
  /** Stops a sign-in or a sync that is running. */
  cancel(): Promise<void>;
  /** Whether the cloud already has data for this profile or username. */
  lookup(): Promise<ValueResult<boolean>>;
  /**
   * Unlocks (or prepares) the cloud copy with an "Add a device" code or a recovery key and
   * counts both sides for the consent screen. Changes nothing yet, here or in the cloud.
   */
  unlock(secret: string): Promise<ValueResult<CloudUnlocked>>;
  /**
   * After a connect failed with `moved`: the same again, using this storage anyway. Needs the
   * profile password; nothing changes until `finish`.
   */
  takeOver(password: string): Promise<ValueResult<CloudUnlocked>>;
  /** Carries out the consent choice and starts syncing. */
  finish(choice: SyncChoice): Promise<AccountResult>;
  /** Uploads what is pending, then downloads. */
  syncNow(): Promise<AccountResult>;
  /** Downloads only, for app open and return to the foreground. Does nothing when not ready. */
  check(): Promise<void>;
  setAutoSync(on: boolean): void;
  dismissNote(): void;
  addDeviceCode(password: string): Promise<ValueResult<CloudDeviceCode>>;
  disconnect(): Promise<AccountResult>;

  // ---- a project of one's own ----
  setupText(): Promise<ValueResult<{ readonly sql: string; readonly rules: string }>>;
  /** Supabase only: emails a sign-in code. */
  sendCode(project: CloudProject, email: string): Promise<AccountResult>;
  /**
   * Signs in (`secret` is the emailed code or link, or the Firebase password), checks the
   * project's access rules and keeps the session. `move` is true when another storage is in
   * use and stays in use until the person chooses to move.
   */
  connectProject(
    project: CloudProject,
    email: string,
    secret: string,
    create: boolean,
  ): Promise<ValueResult<{ readonly move: boolean }>>;

  // ---- moving to another storage ----
  /** Brings in what the old storage has (unless `skipOld`) and looks at the new one. */
  prepareMove(skipOld: boolean): Promise<ValueResult<CloudMoveStep>>;
  unlockMove(secret: string): Promise<ValueResult<CloudMoveStep>>;
  completeMove(choice: SyncChoice): Promise<ValueResult<CloudMoveStep>>;
  keepCurrent(): Promise<AccountResult>;

  // ---- the sync key ----
  /** For a storage with nothing in it yet: a key to show once, then pass to `unlock`. */
  newSyncKey(): Promise<ValueResult<string>>;
  /** After the password: a new key to show once. Nothing changes until `confirmKey`. */
  changeKey(password: string): Promise<ValueResult<string>>;
  /** The person saved the key. "pending" means it uploads with the next sync. */
  /** "lost": another device changed the key at the same moment, and theirs is in force. */
  confirmKey(): Promise<ValueResult<'active' | 'pending' | 'lost'>>;
  /** Instead of `confirmKey` when the old key leaked: new data key, upload everything. */
  /** Fails with `unpulled` when other devices' data cannot be read first, unless `anyway`. */
  replaceExposedKey(anyway?: boolean): Promise<AccountResult>;
  checkKey(secret: string): Promise<ValueResult<boolean>>;
  dismissKeyNotice(): void;
  dismissKeyPrompt(): void;
}

/** What an assistant connection may do (docs/AGENT_ACCESS.md). */
export type AgentLevel = 'read' | 'edit' | 'full';

export interface AgentConnection {
  readonly id: string;
  readonly name: string;
  readonly level: AgentLevel;
  readonly createdMs: number;
  readonly lastUsedMs: number | null;
}

export interface AgentActivity {
  readonly atMs: number;
  readonly connection: string;
  readonly tool: string;
  /** `unknown`: it may or may not have been applied. */
  readonly outcome: 'started' | 'done' | 'failed' | 'unknown';
}

export interface AgentStatus {
  readonly enabled: boolean;
  readonly connections: readonly AgentConnection[];
  /** Newest first. */
  readonly activity: readonly AgentActivity[];
  /** The installed app, which assistants start to connect. */
  readonly exePath: string;
  /** Why assistants cannot connect although access is on. */
  readonly problem: string | null;
}

/**
 * Lets AI assistants on this PC work with the open profile (Windows only). Passwords are asked
 * before access is turned on or widened; Rust checks them.
 */
export interface AgentsApi {
  status(): Promise<AgentStatus>;
  setEnabled(enabled: boolean, password: string | null): Promise<AccountResult>;
  /** The token is returned once and cannot be read again. */
  add(
    name: string,
    level: AgentLevel,
    password: string | null,
  ): Promise<ValueResult<{ readonly token: string }>>;
  setLevel(id: string, level: AgentLevel, password: string | null): Promise<AccountResult>;
  revoke(id: string): Promise<AccountResult>;
  /** Saves the Claude Desktop extension file. False when the person cancels. */
  saveBundle(): Promise<ValueResult<boolean>>;
  /** Called after an assistant changed something, so screens reload. */
  onChanged(listener: () => void): () => void;
}

export interface DeviceInfo {
  /** `Build.MANUFACTURER`, lower case, e.g. "samsung". */
  readonly maker: string;
  readonly osVersion: string;
}

/** Phone-only helpers from the native plugin (§8.1.1, §11.1). */
export interface DeviceApi {
  info(): Promise<DeviceInfo>;
  /** The Android share sheet; the user picks where the text goes. */
  share(text: string): Promise<void>;
  /** The app's system settings page, where battery use is set. */
  openAppSettings(): Promise<void>;
}

/** Reads handwriting into text, on the device itself. */
export interface HandwritingApi {
  /**
   * Gets ready to read a language (a BCP 47 tag). The first time it downloads what it needs;
   * rejects when that fails.
   */
  prepare(language: string): Promise<void>;
  /** The text of each written line. A line is its strokes, each as x and y in turn. */
  read(
    lines: readonly (readonly (readonly number[])[])[],
    language: string,
  ): Promise<readonly string[]>;
}

export interface PlusView {
  /** False where nothing is limited or advertised, as in a beta for Android. */
  readonly selling: boolean;
  readonly state: PlusState;
  readonly limits: PlanLimits;
  /** A payment the store is still waiting for, such as cash or a slow bank. */
  readonly pending: boolean;
  /** Pretend purchases: no money moves. */
  readonly pretend: boolean;
  /** Plus is bought in the Android app and only turned on here (Windows). */
  readonly fromPhone: boolean;
  /**
   * The Google account that takes Plus from the phone to Windows, once one is chosen. Null while
   * it is unknown, and in builds without Google sign-in.
   */
  readonly link: { readonly account: string | null } | null;
  /** On Windows: when a pretend purchase stops working. */
  readonly testUntilUtc: number | null;
}

/** What Plus costs, as the store shows it to this person; never written in the app. */
export interface PlusPrice {
  readonly full: string;
  /** The price from `PLUS_DISCOUNT.level` on; null where the store has no such offer. */
  readonly levelReward: string | null;
}

export type PlusBought = 'bought' | 'pending' | 'cancelled';

/** Questline Plus through the device's store. */
export interface PlusApi {
  view(): PlusView;
  subscribe(listener: () => void): () => void;
  price(): Promise<ValueResult<PlusPrice>>;
  /**
   * Opens the store's payment sheet. Plus is paid once and kept for life. `levelReward` asks for
   * the lower price of `PLUS_DISCOUNT`; the caller checks the level.
   */
  buy(levelReward: boolean): Promise<ValueResult<PlusBought>>;
  /** Asks the store again what this person has. True when that is Plus. */
  restore(): Promise<ValueResult<boolean>>;
  /** Opens the store with a gift code filled in. */
  redeem(code: string): Promise<AccountResult>;
  /** Taking Plus from the phone to Windows. Separate from online sync. */
  readonly link?: PlusLinkApi | undefined;
  /** Trying Plus out before it is on sale; absent in an app that sells it. */
  readonly tryOut?: PlusTryOut | undefined;
}

/**
 * The phone leaves its receipt in a Google account; Windows signs in to the same one and finds
 * it. True in an answer: the phone sent Plus, or Windows has it now.
 */
export interface PlusLinkApi {
  /** Asks for the Google account. On Windows that happens in the browser. */
  connect(): Promise<ValueResult<boolean>>;
  /** The same with the account already chosen. */
  again(): Promise<ValueResult<boolean>>;
  /** Forgets the account. Plus ends on this PC, or on every PC when done on the phone. */
  disconnect(): Promise<AccountResult>;
  /** Stops a `connect` that waits for the person. */
  cancel(): void;
}

export interface PlusTryOut {
  readonly on: boolean;
  set(on: boolean): void;
  /** Pretends to be someone: new and free, just refunded, or refunded a while ago. */
  become(who: 'free' | 'ended' | 'lapsed'): void;
}

export interface TodayData {
  readonly view: TodayView;
  readonly stats: StatsView;
  readonly inboxCount: number;
  /** The real today, so a screen showing another day knows where "today" is. */
  readonly today: CivilDate;
}

/** How full one day is, for the day rail and the calendar. */
export interface DayLoad {
  readonly date: CivilDate;
  readonly due: number;
  readonly done: number;
}

export interface TaskDetail {
  readonly task: Task;
  readonly subtasks: readonly Subtask[];
  readonly reminders: readonly Reminder[];
  /** Today's state for a habit, so the editor can offer Skip. */
  readonly todayState: 'done' | 'skipped' | null;
}

/** A file the person picked, read into memory. */
export interface PickedFile {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
  readonly width?: number;
  readonly height?: number;
  /** A small `data:` picture for lists. */
  readonly thumb?: string;
}

/**
 * Everything the screens need, injected by the app (§2: ui never touches Tauri or storage).
 * Queries read; commands are core TaskService workflows, each one transaction.
 */
export interface AzuApi {
  /** The effective today (§6.2, honours dayStartsAt) and the user's date order. */
  quickAddContext(): QuickAddContext;
  /** One day's plan; today when no date is given. Overdue is listed only for today. */
  today(date?: CivilDate): Promise<TodayData>;
  /** Task counts for `count` days from `from` (at most 62). */
  dayLoads(from: CivilDate, count: number): Promise<DayLoad[]>;
  habits(): Promise<HabitView[]>;
  projects(): Promise<ProjectView[]>;
  projectTasks(projectId: EntityId): Promise<Task[]>;
  inbox(): Promise<Task[]>;
  /** What can still be restored, newest first. */
  trash(): Promise<TrashItem[]>;
  search(text: string): Promise<Task[]>;
  stats(): Promise<StatsView>;
  /** XP per day, oldest first, ending today. */
  xpHistory(): Promise<readonly { readonly date: CivilDate; readonly xp: number }[]>;
  task(id: EntityId): Promise<TaskDetail | null>;

  createTask(input: NewTask): Promise<Result<Task, DomainError>>;
  updateTask(id: EntityId, edit: TaskEdit): Promise<Result<Task, DomainError>>;
  /**
   * A task with open subtasks answers `open_subtasks`, unless `withSubtasks` finishes them too.
   */
  setCompleted(
    id: EntityId,
    completed: boolean,
    withSubtasks?: boolean,
  ): Promise<Result<Task, DomainError>>;
  /** Moves a one-off task on the board; `completed` follows the same rule as `setCompleted`. */
  setStage(
    id: EntityId,
    stage: 'pending' | 'in_progress' | 'completed',
    withSubtasks?: boolean,
  ): Promise<Result<Task, DomainError>>;
  setOccurrence(
    id: EntityId,
    date: CivilDate,
    state: 'done' | 'skipped' | null,
  ): Promise<Result<null, DomainError>>;
  deleteTask(id: EntityId): Promise<Result<null, DomainError>>;
  addSubtask(taskId: EntityId, text: string): Promise<Result<Subtask, DomainError>>;
  setSubtaskDone(
    taskId: EntityId,
    subtaskId: EntityId,
    done: boolean,
  ): Promise<Result<null, DomainError>>;
  renameSubtask(
    taskId: EntityId,
    subtaskId: EntityId,
    text: string,
  ): Promise<Result<null, DomainError>>;
  deleteSubtask(taskId: EntityId, subtaskId: EntityId): Promise<Result<null, DomainError>>;
  createProject(draft: ProjectDraft): Promise<Result<Project, DomainError>>;
  updateProject(id: EntityId, edit: ProjectEdit): Promise<Result<Project, DomainError>>;
  /** Everything on a project's page; null once it is deleted. */
  projectPage(id: EntityId): Promise<ProjectPage | null>;
  removeCover(projectId: EntityId): Promise<Result<null, DomainError>>;
  milestones(projectId: EntityId): Promise<Milestone[]>;
  updateMilestone(id: EntityId, draft: MilestoneDraft): Promise<Result<Milestone, DomainError>>;
  setMilestoneDone(id: EntityId, done: boolean): Promise<Result<Milestone, DomainError>>;
  /** Adds a link to a project, or with `id` changes it. */
  saveLink(
    projectId: EntityId,
    draft: LinkDraft,
    id?: EntityId,
  ): Promise<Result<ProjectLink, DomainError>>;
  /** Moves a project, milestone, log, file or link to the Trash, with what is in it. */
  remove(root: Exclude<TreeRoot, { type: 'task' }>): Promise<Result<null, DomainError>>;
  /** Brings anything back from the Trash. */
  restore(root: TreeRoot): Promise<Result<null, DomainError>>;

  /** The Logs tab, without the texts. */
  logs(): Promise<LogsView>;
  note(id: EntityId): Promise<Note | null>;
  /** A diary's pages with their texts, by day. */
  pages(diaryId: EntityId): Promise<Note[]>;
  /** Every log with its whole text. */
  notes(): Promise<Note[]>;
  /** Creates a note, diary or page, or with `id` changes the fields the draft has. */
  saveNote(draft: NoteDraft, id?: EntityId): Promise<Result<Note, DomainError>>;
  createMilestone(
    projectId: EntityId,
    draft: MilestoneDraft,
  ): Promise<Result<Milestone, DomainError>>;
  /** Stores a file with a project, or a picture in a log or on a project. */
  addFile(owner: AttachmentOwner, file: PickedFile): Promise<Result<Attachment, DomainError>>;
  /** Bytes used by the files of this profile; the limit is `PlanLimits.fileBytes`. */
  fileUsage(): Promise<number>;
  /** What is known about a stored file, with its small preview. */
  file(id: EntityId): Promise<Attachment | null>;
  /** The picture as a `data:` URL; null when it is gone or has not fully arrived from sync. */
  picture(id: EntityId): Promise<string | null>;
  /** Saves a copy where the person picks. `value` is false when they cancel. */
  saveFile(id: EntityId): Promise<ValueResult<boolean>>;
  /** Opens a web page in the browser, outside the app. */
  openLink(url: string): Promise<AccountResult>;
  addReminder(taskId: EntityId, input: NewReminder): Promise<Result<Reminder, DomainError>>;
  deleteReminder(taskId: EntityId, reminderId: EntityId): Promise<Result<null, DomainError>>;
  /** First run on this device with nothing created yet (§11.1 item 8). */
  onboardingNeeded(): Promise<boolean>;
  finishOnboarding(): void;
  /** A UI preference on this device; not synced. */
  theme(): ThemePref;
  setTheme(t: ThemePref): void;
  /** Whether this profile shows Developer options in Settings; off until switched on. */
  developerOptions(): boolean;
  setDeveloperOptions(on: boolean): void;
  /** The open account: name, picture, style. */
  profile(): AccountProfile;
  updateProfile(patch: ProfilePatch): Promise<AccountResult>;
  /** Sets (next), changes or removes (null) the open account's password. */
  setPassword(current: string | null, next: string | null): Promise<AccountResult>;
  /** Switching accounts and passwords; absent in tests. */
  readonly accounts?: AccountsApi | undefined;
  testerFacts(): Promise<TesterFacts>;
  /** Present on Android; the desktop and web reminder paths come in later phases. */
  readonly notifications?: NotificationsApi | undefined;
  readonly backups?: BackupsApi | undefined;
  readonly device?: DeviceApi | undefined;
  /** Present where the app can turn handwriting into text itself. */
  readonly handwriting?: HandwritingApi | undefined;
  /** Wi-Fi sync for the open profile; absent on the web build. */
  readonly sync?: SyncSessionApi | undefined;
  /** Cloud sync for the open profile; absent on the web build. */
  readonly cloud?: CloudSyncApi | undefined;
  /** Windows app only. */
  readonly agents?: AgentsApi | undefined;
  /** Absent where nothing is limited. */
  readonly plus?: PlusApi | undefined;
}

export function errorText(e: DomainError): string {
  switch (e.kind) {
    case 'validation':
      return e.message;
    case 'not_found':
      return `That ${e.entity} no longer exists.`;
    case 'range_conflict':
      return e.conflicts.map((c) => c.reason).join(' ');
    case 'plus_needed': {
      if (e.what === 'fileBytes')
        return `The free version holds ${fileSize(e.limit)} of files, and this does not fit. Questline Plus holds ${fileSize(PLUS_LIMITS.fileBytes)}.`;
      const what = e.limit === 1 ? { projects: 'project', diaries: 'diary' }[e.what] : e.what;
      return `The free version holds ${String(e.limit)} ${what} at your level. Questline Plus has no limit.`;
    }
    case 'open_subtasks':
      return 'Finish its open steps first.';
  }
}
