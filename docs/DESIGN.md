# Azu Manager — Technical Design & Architecture Specification

> **Status:** Draft v1.5.2 (v1.4.1 plus the fixes from the pre-build audit of 9 December 2026: a build plan with a go/no-go spike in [`docs/PHASE1_PLAN.md`](PHASE1_PLAN.md), current Play build rules, schema fixes made while nothing is released, reminder cancellation rules, and a Phase 1 UX section, §11.2. v1.5.1 adds the final pre-build review: one writer for the reminder mirror, Android file access through the Kotlin plugin, migrations run in Rust, optional habit end times, and smaller fixes. v1.5.2 records two Phase 1 decisions: Android 10 or newer (`minSdk 29`) and the package name `com.azulul.azu`. Appendix E lists every change.)
> **Canonical Repo Copy:** [`docs/DESIGN.md`](https://github.com/Debajyoti111/Azu-Manager/blob/main/docs/DESIGN.md)
> **Targets:** **[v1.4 CHANGED]** Android / Google Play Store (Primary, first), Windows (Primary, second), Web (bonus, later phase). *Why:* the person building Azu decided the main focus is the Android and Windows apps; real reminders and alarms need a native app (§8.1), and the web app is a nice extra.
> **Stack:** TypeScript (strict), React + Vite, SQLite (native SQLite via Tauri v2 on Android/Windows; `wa-sqlite` OPFS on Web in the bonus phase), Tauri v2 (Rust), a small Kotlin plugin on Android
>
> **How to read the revision marks.** Every change from v1.0 is tagged so it can be found with a text search:
> - **`[v1.1 CHANGED]`**: v1.0 text was corrected or replaced. A short *Why* follows.
> - **`[v1.1 NEW]`**: an addition that v1.0 did not have.
> - In SQL, changed lines carry a `-- v1.1:` comment.
> - **`[v1.2 NEW]`** / **`[v1.2 CHANGED]`**: the same marks for the v1.2 additions (§9.2, §9.3, §10.4).
> - **`[v1.3 NEW]`** / **`[v1.3 CHANGED]`**: the same marks for v1.3, which adds the MVP as Phase 1 (§11.1) and renumbers the later phases.
> - **`[v1.4 NEW]`** / **`[v1.4 CHANGED]`**: the same marks for v1.4, which makes Phase 1 an Android app with reminders and alarms (§11.1, §8.1.1), makes Windows Phase 2, moves Web to a bonus Phase 8, and renumbers the phases in between.
> - **`[v1.5 NEW]`** / **`[v1.5 CHANGED]`**: the same marks for v1.5, the pre-build audit fixes (Appendix E).
> - **`[v1.5.1 NEW]`** / **`[v1.5.1 CHANGED]`**: the same marks for v1.5.1, the final pre-build review (Appendix E, v1.5.1 additions).
> - **`[v1.5.2 NEW]`** / **`[v1.5.2 CHANGED]`**: the same marks for v1.5.2, which records the `minSdk` and package-name decisions (Appendix E, rows 23 and 24).
>
> Appendix A lists every change from v1.0 in one table; Appendix B lists the v1.2 changes; Appendix C lists the v1.3 changes; Appendix D lists the v1.4 changes; Appendix E lists the v1.5 changes. Section 12 now answers each reviewer question directly. Section 13 (optional feature ideas) is new and is not required for the MVP.

---

## 1. Executive Summary & Product Goals

**Azu Manager** is a local-first, cross-platform, customizable task and project manager with built-in gamification. Users can manage daily recurring habits, intraday time-blocked tasks, long-term tasks, hierarchical projects with milestones, scoped attachments, and daily/linked notes—all stored locally first, with portable save-file export/import and an upgrade path to optional two-way cloud sync (e.g., Google Drive).

### Core Engineering Principles
1. **Strict Clean Architecture:** Core domain logic (`packages/core`) has zero dependencies on React, DOM, Tauri, Windows, or Android APIs.
2. **Deep Modules & Impossible Invalid States:** Temporal bounds (`Project ⊇ Milestone ⊇ Task`), schedule variants, and attachment scopes are enforced in value objects and domain constructors so invalid states cannot be persisted. **[v1.1 CHANGED]** The database enforces the same rules a second time wherever SQLite can express them (composite foreign keys, `CHECK` constraints), so a bug in an adapter, a bad backup import, or a sync merge cannot write an invalid row either.
3. **Local-First & Sync-Ready:** **[v1.1 CHANGED]** Every mutable entity, **including subtasks, completions and XP awards**, carries a UUIDv7 ID, a **Hybrid Logical Clock (HLC)** version, a UTC `updatedAt` for display, a `deletedAt` tombstone, and an atomic changelog entry **with the change payload and origin device**, so two-way sync can be attached in Phase 7 **[v1.4 CHANGED]** (was Phase 6 in v1.3, Phase 5 before that) without schema rewrites.
   *Why:* v1.0 ordered writes by wall-clock `updatedAtUtc` (breaks under clock skew), the changelog had no payload (a sync engine could not replay it), and subtasks had no timestamps at all (they could not be merged).
4. **Fail-Closed Security:** Parameterized SQLite only, strict CSP, sanitized URLs (`https:`/`http:` only), UUID-keyed sandboxed attachment vault, capability-gated Tauri v2 IPC, **[v1.1 NEW]** untrusted file content never rendered in the app origin, and encrypted backups/sync payloads available as an option.
5. **[v1.1 NEW] No server of our own.** Nothing in the design may require an Azu-operated backend. Any feature that seems to need one (secret storage on Web, OAuth refresh on Web, push notifications) must have a serverless design or be marked platform-limited. *Why:* v1.0 relied on an `HttpOnly` cookie set by an "OAuth relay" / "proxy", which is a server and contradicts local-first.
6. **[v1.1 NEW] Kind gamification.** XP is never taken away for missing a day, streaks tolerate rest days, and rewards favour real progress over clicking. See §7.2.

---

## 2. Monorepo Structure & Dependency Boundaries

Because `npm` (`v11+`) and `node` (`v26+`) are present without requiring external global package managers, the workspace uses **npm workspaces** (`package.json` `"workspaces": ["packages/*", "apps/*"]`).

```text
Azu_Manager/
├── package.json                  # npm workspaces root, shared scripts (test, typecheck, lint)
├── tsconfig.base.json            # strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true
├── docs/
│   └── DESIGN.md                 # Canonical design specification
├── packages/
│   ├── core/                     # Pure TypeScript domain, invariants, engines, & port interfaces
│   │   ├── src/
│   │   │   ├── value-objects/    # CivilDate, WallTime, DateRange, TimeRange, SafeUrl, WeekdayMask, EntityId, Hlc   (v1.1: +Hlc)
│   │   │   ├── entities/         # Project, Milestone, Task, Subtask, Attachment, Note, Reminder, Workflow, XpAward
│   │   │   ├── invariants/       # Hierarchical date containment, attachment scope & visibility rules
│   │   │   ├── engines/          # ScheduleEngine, GamificationEngine, WorkflowEngine, SearchQueryBuilder, MergeEngine (v1.1: +MergeEngine)
│   │   │   ├── events/           # Typed DomainEvent bus (TaskDue, MilestoneAtRisk, DailySweep, etc.)
│   │   │   ├── assistant/        # Capability-scoped AssistantToolRegistry & confirmation policy
│   │   │   ├── ports/            # StoragePort, VaultPort, SecretStorePort, NotificationPort, ClockPort, IdPort, LlmProviderPort, SyncTransportPort, CryptoPort (v1.1: +CryptoPort; v1.5: +IdPort)
│   │   │   ├── services/         # ProjectService, TaskService, NoteService, BackupService, TrashService (v1.1: +TrashService)
│   │   │   └── errors/           # Typed DomainError union (RangeConflictError, ValidationError, etc.)
│   │   └── tests/                # Deterministic unit tests (Vitest) + property-based tests (fast-check) (v1.1)
│   └── storage-sqlite/           # SQLite DDL, versioned migrations, parameterized repositories, FTS5
│       ├── src/
│       │   ├── migrations/       # 001_initial.sql, migration runner with checksum & backup hook
│       │   ├── repositories/     # SQLite implementations of core StoragePort repositories
│       │   └── driver.ts         # Abstract SqliteExecutor interface (bound by Web OPFS or Tauri Rust)
│       └── tests/                # In-memory / node SQLite integration tests
│   └── ui/                       # v1.4 NEW: shared React screens + view models; talks to core through ports only
└── apps/
    ├── desktop-mobile/           # Tauri v2 wrapper (src-tauri/ Rust IPC, Android .aab/.apk, Windows MSI/EXE). v1.4: built first (Android)
    │   └── android-plugin/       # v1.1 NEW: small Kotlin plugin for AlarmManager, boot/timezone receivers, full-screen alarm UI
    └── web/                      # React + Vite SPA/PWA + Web OPFS SQLite + OPFS Vault adapters (v1.4: bonus Phase 8)
```

**[v1.4 NEW] Why `packages/ui`.** In v1.3 the React screens lived in `apps/web`, because Web was built first. With Android first, the same screens are bundled by the Tauri app now and by the web app later, so they move to a shared package. `packages/ui` may import React and `core`, never `@tauri-apps/*` or browser storage APIs; each app injects its own adapters (SQLite executor, notifications, file picking) at startup.

### Dependency Direction Rule
```text
apps/desktop-mobile ──┬──▶ packages/ui ──────────────┐
                      │                               ├──▶ packages/core (0 external runtime deps)
apps/web (Phase 8) ───┴──▶ packages/storage-sqlite ───┘
(each app depends on both packages/ui and packages/storage-sqlite)
```
- `packages/core` **MUST NOT** import `react`, `window`, `document`, `@tauri-apps/*`, or `node:fs`.
- Platform differences live strictly inside adapter implementations of `StoragePort`, `VaultPort`, `SecretStorePort`, `BackupPort`, **and `NotificationPort`**.
- **[v1.1 NEW]** Enforce the rule mechanically, not by convention: an ESLint `no-restricted-imports` rule (or `dependency-cruiser`) in CI, and `packages/core/package.json` has no `dependencies` other than an allow-listed validation library (e.g. Zod or Valibot), if one is used at all.
- **[v1.5 NEW]** `IdPort` is the only source of randomness in `core` (UUIDv7 ids and the HLC's device id). `core` may not call `crypto.getRandomValues`; tests inject a seeded fake so ids are deterministic.
- **[v1.5 NEW]** The quick-add parser (§13.1) is written in `core` without a date library. The MVP needs only weekday names, times (`7am`, `19:30`), `today`/`tomorrow`, weekday dates (`fri`) and numeric dates (`12/1`, `12 jan`), and a hand-written parser keeps `core` dependency-free. *Why:* `chrono-node` would break the zero-dependency rule above and defaults to US month-day order.
  **[v1.5.1 CHANGED]** Numeric dates follow the phone's locale: the parser takes a `dateOrder` argument (`'DMY' | 'MDY' | 'YMD'`) that `packages/ui` reads from the device locale (`Intl.DateTimeFormat().formatToParts()`), and the preview before saving shows the date written out ("Mon 12 Jan") so a misread is caught. Month names (`12 jan`, `jan 12`) are unambiguous in either order. *Why:* v1.5 fixed day-month order, which misreads every numeric date for a US tester, and §13.8 asks for locale-aware dates from day one. Reading the locale in `ui` keeps `core` free of `Intl` lookups that differ between engines.
- **[v1.1 NEW]** `ClockPort` is the only source of "now" (wall time, monotonic time, HLC, and the device's current IANA timezone). No `Date.now()` in `core`. This is what makes the DST, travel and clock-skew tests in Phase 3 **[v1.4 CHANGED]** (was Phase 2 in v1.3; the Phase 1 MVP already uses `ClockPort` for Today, "day starts at" and the reminder window) deterministic.

---

## 3. Design Patterns & Architectural Decisions

| Pattern | Where Applied | Why It Exists Here |
| :--- | :--- | :--- |
| **Ports & Adapters (Hexagonal)** | `packages/core/src/ports/*` | Decouples business logic from Web OPFS, Tauri Rust SQLite, Android Keystore, Windows DPAPI, and Google Drive. |
| **Value Objects & Discriminated Unions** | `CivilDate`, `WallTime`, `TaskSchedule`, `Attachment` | Makes invalid schedules (e.g., `intraday` missing `startTime`) and invalid dates unrepresentable at compile time. **[v1.1 CHANGED]** Uses *branded* types created only by smart constructors (see §4.1); v1.0's template-literal types accepted `"2026-99-xx"`. |
| **Deep Modules (APoSD)** | `ScheduleEngine`, `VaultService`, `BackupService` | Hides timezone math, recurrence expansion, path/MIME sanitization, and archive integrity behind narrow interfaces. |
| **Unit of Work / Atomic Transactions** | `StoragePort.runInTransaction()` | Ensures multi-entity updates (e.g., clamping children on parent shrink, updating task + changelog + XP) succeed or roll back together. **[v1.5 NEW]** On Tauri the transaction spans several IPC calls, so the Rust side owns it: see the transaction rule in §10.2. |
| **Transactional Outbox / Changelog** | `sync_changelog` table | Records every local mutation atomically in SQLite so future Google Drive two-way sync never misses offline edits. **[v1.1 CHANGED]** Each row now carries the changed fields, the HLC and the origin device (§5, §9.3). |
| **Pure Functional Projection** | `GamificationEngine`, `DashboardViewModel` | XP totals, streaks, progress percentages, and "Today" task lists are deterministically derived from persisted state + `TaskCompletion` logs. **[v1.1 NEW]** Hot aggregates (total XP, today's stats) are cached in a `user_stats` row updated in the same transaction, and can always be rebuilt from the source tables. |
| **Result Union (Explicit Errors)** | `Result<T, DomainError>` | Avoids silent failures and `try/catch` swallowing; surfaces structured conflict details (e.g., which child tasks violate a parent's new end date). |
| **[v1.1 NEW] Hybrid Logical Clock** | `Hlc` value object, every mutable row | Orders concurrent edits across devices correctly even when device clocks disagree (§9.3). |
| **[v1.1 NEW] Cascading soft delete + Trash** | `TrashService` | One rule for "delete": soft-delete the whole subtree in one transaction, restore it as a unit, purge after a retention period (§6.5). |

---

## 4. Complete Domain Model (TypeScript Contracts)

### 4.1 Value Objects

```ts
// [v1.1 CHANGED] Branded types. The only way to get a CivilDate is CivilDate.parse(),
// which validates the calendar date (rejects 2026-02-30). v1.0's template-literal
// types accepted any string shaped like "x-y-z".
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type EntityId = Brand<string, 'EntityId'>;          // UUIDv7 (time-ordered, globally unique for offline sync)
export type UtcTimestampMs = Brand<number, 'UtcMs'>;       // Epoch milliseconds UTC (display/audit only; NOT used to order sync writes)
export type CivilDate = Brand<string, 'CivilDate'>;        // YYYY-MM-DD, validated calendar date
export type WallTime = Brand<string, 'WallTime'>;          // HH:mm 24h (00:00..23:59)
export type IanaTimezone = Brand<string, 'IanaTimezone'>;  // Validated via Intl.DateTimeFormat

// [v1.1 NEW] Hybrid Logical Clock: "<physicalMs:13 digits>-<counter:4 hex>-<deviceId>".
// Lexicographic string order == causal/total order. Used for LWW in sync.
export type Hlc = Brand<string, 'Hlc'>;

export interface DateRange {
  readonly start: CivilDate; // Invariant: start <= end. [v1.1] Both ends INCLUSIVE.
  readonly end: CivilDate;
}

export interface TimeRange {
  readonly start: WallTime; // Invariant: start < end (same-day intraday block). End is EXCLUSIVE.
  readonly end: WallTime;
}

// [v1.1 CHANGED] Stored as a 7-bit integer mask (bit 0 = Sun .. bit 6 = Sat) so SQL can filter
// with `weekday_mask & (1 << :dow) != 0`. The array form stays as a UI convenience only.
export type WeekdayMask = Brand<number, 'WeekdayMask'>; // 1..127 (non-empty)

export type SafeUrl = Brand<string, 'SafeUrl'>; // Validated URL with protocol === 'https:' || 'http:', no credentials (user:pass@)
```

### 4.2 Core Entities

> **[v1.1 CHANGED] Shared sync metadata.** Every mutable entity below includes `SyncMeta` instead of repeating the three timestamp fields. `hlc` is what sync compares; `updatedAtUtc` is for display ("edited 5 min ago").

```ts
// [v1.1 NEW]
export interface SyncMeta {
  readonly createdAtUtc: UtcTimestampMs;
  readonly updatedAtUtc: UtcTimestampMs;
  readonly deletedAtUtc: UtcTimestampMs | null;
  readonly hlc: Hlc;                         // version of the last write
  readonly deletedByCascadeOf: EntityId | null; // set when soft-deleted as part of a parent's delete (§6.5)
}

export interface Project extends SyncMeta {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  // [v1.5 CHANGED] The end date is optional: an ongoing project ("Health", "Home") has none.
  // v1.4 forced a deadline on every project. Bounds checks (§6.1) treat a null end as open.
  readonly dates: { readonly start: CivilDate; readonly end: CivilDate | null };
  readonly status: 'active' | 'completed' | 'archived';
  readonly colorToken: string;
  readonly iconToken: string;
  readonly customFieldSchema: readonly CustomFieldDefinition[];
}

export interface Milestone extends SyncMeta {
  readonly id: EntityId;
  readonly projectId: EntityId;
  readonly shortName: string; // Concise badge/filter label (1..32 chars)
  readonly title: string;
  readonly description: string;
  readonly dateRange: DateRange; // Invariant: Milestone.dateRange ⊆ Project.dateRange
  readonly sortKey: string;      // [v1.1 CHANGED] fractional index string instead of integer sortOrder (§9.3)
}

// [v1.1 CHANGED] Ownership and recurrence are now separate.
// In v1.0, `kind: 'daily' | 'project' | 'standalone'` mixed two questions ("does it repeat?"
// and "does it belong to a project?"). That made a daily habit inside a project awkward:
// §6.1 allowed it, but its schedule kind said 'daily' while projectId was set, and the SQL
// CHECK only covered kind = 'project'. Ownership now comes only from projectId/milestoneId.
export type TaskSchedule =
  | {
      readonly kind: 'recurring';           // was 'daily'
      readonly horizon: 'intraday';
      readonly weekdays: WeekdayMask;
      // [v1.5.1 CHANGED] was a required timeRange. A habit at a time ("gym mon wed fri 7am")
      // has a start time and may have no end time, the same rule v1.5 gave one-off 'dated' tasks.
      // v1.5 still forced an end time here, so the headline quick-add example needed a fake block.
      readonly startTime: WallTime;
      readonly endTime: WallTime | null;    // startTime < endTime when set
      readonly activeDateRange: DateRange | null; // Required/clamped if bound to project/milestone
    }
  | {
      readonly kind: 'recurring';
      readonly horizon: 'flexible';         // any time that day
      readonly weekdays: WeekdayMask;
      readonly activeDateRange: DateRange | null;
    }
  | {
      // [v1.5 CHANGED] was horizon 'intraday' with a required timeRange. A one-off task on a
      // day may now have no time ("call the bank on Friday"), a start time only ("7am"), or a
      // start and end ("09:00-10:30"). v1.4 had to store a timeless dated task as a one-day
      // long_term task and "7am" as a fake 30-minute block that the UI then showed.
      readonly kind: 'once';                // was 'project' | 'standalone'
      readonly horizon: 'dated';
      readonly date: CivilDate;
      readonly startTime: WallTime | null;
      readonly endTime: WallTime | null;    // only with startTime; startTime < endTime
    }
  | {
      readonly kind: 'once';
      readonly horizon: 'long_term';
      readonly dateRange: DateRange;
      readonly timeRange: TimeRange | null; // [v1.1 CHANGED] meaning fixed: a window on the START day only
                                            // (e.g. "starts Fri 18:00"), with an optional due time on the end day
      readonly dueTime: WallTime | null;    // [v1.1 NEW] e.g. "due Mon 09:00"
    }
  | {
      readonly kind: 'once';                // [v1.1 NEW] inbox / someday task with no date yet
      readonly horizon: 'unscheduled';
    };

// [v1.1 CHANGED] `timezone` moved off the schedule. See §6.2 "floating time".
// A task's dates and times follow the device's current timezone (the user's local intent),
// unless the user pins the task to a zone (e.g. "9:00 New York time" for a remote meeting).
export interface TaskTimePolicy {
  readonly pinnedTimezone: IanaTimezone | null; // null = floating (default)
}

export interface Subtask extends SyncMeta {   // [v1.1 CHANGED] now has SyncMeta (v1.0 had no timestamps → could not be synced)
  readonly id: EntityId;
  readonly taskId: EntityId;
  readonly text: string;
  readonly isDone: boolean;
  readonly sortKey: string;
}

export interface Task extends SyncMeta {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  readonly projectId: EntityId | null;   // null = personal task
  readonly milestoneId: EntityId | null; // Optional; if set, projectId MUST equal Milestone.projectId (also enforced by composite FK)
  readonly schedule: TaskSchedule;
  readonly timePolicy: TaskTimePolicy;   // [v1.1 NEW]
  readonly subtasks: readonly Subtask[];
  // [v1.1 CHANGED] Status applies to one-off tasks only. A recurring task's state lives in its
  // per-day TaskOccurrence rows; for recurring tasks `status` is always 'active' or 'ended'.
  readonly status:
    | { readonly kind: 'once'; readonly value: 'pending' | 'in_progress' | 'completed' | 'cancelled' }
    | { readonly kind: 'recurring'; readonly value: 'active' | 'paused' | 'ended' };
  readonly completedAtUtc: UtcTimestampMs | null; // [v1.1 NEW] needed for "completed late" stats and XP rules
  readonly effort: 1 | 2 | 3 | 5 | 8 | null;      // [v1.1 NEW] optional weight for progress (§7.2)
  readonly customValues: Record<string, string | number | boolean | null>;
}

// [v1.1 CHANGED] Renamed from TaskCompletion and extended. v1.0 could only record "done";
// it had no way to record "skipped on purpose" (which should not break a streak) and,
// because completions had no tombstone, un-checking a habit on one device would be undone
// by sync's union merge (the completion would come back from the other device).
export interface TaskOccurrence extends SyncMeta {
  readonly id: EntityId;
  readonly taskId: EntityId;
  readonly occurrenceDate: CivilDate; // Unique per (taskId, occurrenceDate)
  readonly state: 'done' | 'skipped';  // no row = not done (yet)
  readonly completedAtUtc: UtcTimestampMs;
  // xpAwarded removed: XP lives only in xp_awards (single source of truth).
}

export type AttachmentScope = 'project_global' | 'milestone' | 'task';

// [v1.1 CHANGED] Scope is now a discriminated union so each scope carries exactly the ids it
// needs. A task-scoped attachment stores ONLY taskId; its project/milestone are derived by
// joining the task. v1.0 allowed a task-scoped attachment to carry a projectId that did not
// match its task's project, and that row would then appear in the wrong project view.
export type AttachmentOwner =
  | { readonly scope: 'project_global'; readonly projectId: EntityId }
  | { readonly scope: 'milestone'; readonly projectId: EntityId; readonly milestoneId: EntityId }
  | { readonly scope: 'task'; readonly taskId: EntityId };

export type Attachment =
  | (SyncMeta & {
      readonly id: EntityId;
      readonly kind: 'link';
      readonly owner: AttachmentOwner;
      readonly label: string;
      readonly url: SafeUrl;
    })
  | (SyncMeta & {
      readonly id: EntityId;
      readonly kind: 'file';
      readonly owner: AttachmentOwner;
      readonly label: string;
      readonly vaultFileId: EntityId; // UUID key in sandboxed local vault
      readonly originalFileName: string; // display only, never used as a path
      readonly mimeType: string;          // [v1.1] detected from magic bytes, not trusted from the OS/browser
      readonly sizeBytes: number;
      readonly sha256: string;
    });

export interface Note extends SyncMeta {
  readonly id: EntityId;
  readonly noteDate: CivilDate; // Supports daily notes (including empty daily scratchpads)
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly projectId: EntityId | null;
  readonly taskId: EntityId | null;
}

export interface CustomFieldDefinition {
  readonly key: string;   // [v1.1] immutable once created; /^[a-z][a-z0-9_]{0,31}$/
  readonly label: string;
  readonly type: 'text' | 'number' | 'select' | 'boolean' | 'date'; // [v1.1] + date
  readonly options?: readonly string[];
  readonly archived?: boolean; // [v1.1 NEW] removing a field archives it, so existing values are not orphaned
}

export interface Reminder extends SyncMeta {
  readonly id: EntityId;
  readonly targetType: 'task' | 'milestone' | 'project';
  readonly targetId: EntityId;
  readonly delivery: 'notification' | 'alarm'; // 'alarm' = exact + full-screen where the OS/policy allows it (§8.1)
  readonly triggerMode: 'at_start' | 'minutes_before' | 'at_due' | 'custom_time'; // [v1.1] + at_due
  readonly offsetMinutes: number | null;
  readonly customDate: CivilDate | null;
  readonly customTime: WallTime | null;
  readonly snoozeMinutes: number;
  readonly enabled: boolean;
  // [v1.1 CHANGED] lastFiredOccurrenceKey removed. Firing history lives in reminder_firings
  // (one row per occurrence), because a single "last key" cannot represent snoozes, two
  // occurrences close together, or a missed occurrence that fires late after reboot.
}
// [v1.1 NEW] Validation: `at_start` and `minutes_before` require a start time. They are rejected
// for 'flexible' recurring tasks and 'unscheduled' tasks (v1.0 allowed a reminder with no time to fire at).
// [v1.5] They are also rejected for a 'dated' task with no startTime; use custom_time instead.
// [v1.5.1 NEW] `at_due` is valid only for a 'long_term' task with a dueTime; it is the only horizon
// with a due time. A 'dated' task's end time is the end of a block, not a deadline; to be reminded
// at it, use custom_time. *Why:* v1.5 offered at_due on dated tasks, which have no due time.
// [beta 27 CHANGED] `at_due` means "at the end": the dueTime of a 'long_term' task, else the endTime
// of any task or habit that has one. "After start" is stored as `at_start` plus `after_minutes`
// (1 to 1440, migration 006). The app offers four choices (at start, at end, before start, after
// start) and sets one with a tap, or more through "Add another reminder"; `custom_time` still works but only assistants set it.

export type WorkflowTrigger =
  | { readonly type: 'schedule_daily'; readonly time: WallTime; readonly weekdays: WeekdayMask }
  | { readonly type: 'domain_event'; readonly eventName: 'task.created' | 'task.completed' | 'task.overdue' | 'milestone.at_risk' }
  | { readonly type: 'manual' };

// [v1.1 CHANGED] Conditions are a small typed DSL instead of free-form JSON, so the engine
// never has to interpret arbitrary objects (no eval, no JSONPath).
export type WorkflowCondition =
  | { readonly op: 'all' | 'any'; readonly of: readonly WorkflowCondition[] }
  | { readonly op: 'projectIs'; readonly projectId: EntityId }
  | { readonly op: 'milestoneProgressBelow'; readonly ratio: number; readonly withinDaysOfEnd: number }
  | { readonly op: 'tasksDueTodayAtLeast'; readonly count: number }
  | { readonly op: 'always' };

export type WorkflowAction =
  | { readonly type: 'notify'; readonly delivery: 'notification' | 'alarm'; readonly template: string }
  | { readonly type: 'assistant_briefing'; readonly promptTemplate: string; readonly deliverAs: 'notification' | 'in_app' }
  // [v1.1 CHANGED] references a stored, validated TaskTemplate instead of raw JSON
  | { readonly type: 'create_task_from_template'; readonly templateId: EntityId };

export interface AutomationWorkflow extends SyncMeta {
  readonly id: EntityId;
  readonly name: string;
  readonly enabled: boolean;
  readonly trigger: WorkflowTrigger;
  readonly condition: WorkflowCondition;
  readonly action: WorkflowAction;
  readonly cooldownMinutes: number; // Prevents notification storms
}
```

### 4.3 Entity Relationship Diagram

```mermaid
erDiagram
    PROJECT ||--o{ MILESTONE : "contains"
    PROJECT ||--o{ TASK : "owns"
    PROJECT ||--o{ ATTACHMENT : "project_global or milestone scope"
    PROJECT ||--o{ NOTE : "linked"
    MILESTONE ||--o{ TASK : "groups"
    MILESTONE ||--o{ ATTACHMENT : "milestone scope"
    TASK ||--o{ SUBTASK : "checklist points"
    TASK ||--o{ ATTACHMENT : "task scope (project derived via task)"
    TASK ||--o{ TASK_OCCURRENCE : "per-day done/skipped"
    TASK ||--o{ NOTE : "linked"
    TASK ||--o{ REMINDER : "target"
    REMINDER ||--o{ REMINDER_FIRING : "history"
    XP_AWARD }o--|| TASK : "source (soft link, survives purge)"
```

---

## 5. Relational SQLite Schema & Migrations (`packages/storage-sqlite`)

All queries MUST use parameterized bindings (`?` / `$param`). No string interpolation in SQL.

**[v1.1 NEW] Connection setup (every platform):**
```sql
PRAGMA foreign_keys = ON;          -- per connection; verify with PRAGMA foreign_keys after open
PRAGMA journal_mode = WAL;         -- native (Tauri) only; the Web OPFS VFS uses its own journaling
PRAGMA synchronous = NORMAL;       -- safe with WAL; FULL on Web if durability tests fail
PRAGMA busy_timeout = 3000;
PRAGMA trusted_schema = OFF;       -- views/triggers cannot call unsafe functions
-- Native: SQLITE_DBCONFIG_DEFENSIVE = 1, load_extension disabled, and an authorizer that denies
-- ATTACH/DETACH and PRAGMA writes from app queries (see §10.2).
```

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,            -- v1.1: sha256 of the migration file, verified on startup
  applied_at_utc INTEGER NOT NULL
);

-- v1.1 NEW: one row; this device's identity and clock state
CREATE TABLE IF NOT EXISTS device_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  device_id TEXT NOT NULL,           -- random UUID, created on first run, never synced as a row
  last_hlc TEXT NOT NULL,
  first_day_of_week INTEGER NOT NULL DEFAULT 1 CHECK (first_day_of_week BETWEEN 0 AND 6)
);

-- v1.1 NEW: cached aggregates, rebuilt from source tables by a "repair" command
CREATE TABLE IF NOT EXISTS user_stats (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_xp INTEGER NOT NULL DEFAULT 0,
  current_streak INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  streak_freezes_available INTEGER NOT NULL DEFAULT 0,
  updated_at_utc INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),   -- v1.1: upper bound
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  start_date TEXT NOT NULL CHECK (start_date IS date(start_date)),     -- v1.1: rejects non-dates like '2026-02-30'
  end_date TEXT CHECK (end_date IS NULL OR (end_date IS date(end_date) AND start_date <= end_date)), -- v1.5: NULL = ongoing project
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'archived')),
  color_token TEXT NOT NULL DEFAULT 'indigo',
  icon_token TEXT NOT NULL DEFAULT 'folder',
  custom_field_schema_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(custom_field_schema_json)),
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,        -- v1.1
  hlc TEXT NOT NULL                  -- v1.1
);

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  -- v1.1: ON DELETE RESTRICT. Deletes are soft (§6.5); a hard delete happens only in the
  -- purge job, which removes children first. CASCADE would silently destroy history.
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  short_name TEXT NOT NULL CHECK (length(trim(short_name)) BETWEEN 1 AND 32),
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL CHECK (start_date IS date(start_date)),
  end_date TEXT NOT NULL CHECK (end_date IS date(end_date) AND start_date <= end_date),
  sort_key TEXT NOT NULL,            -- v1.1: fractional index
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  UNIQUE (id, project_id)            -- v1.1: target for composite FKs below
);
CREATE INDEX IF NOT EXISTS idx_milestones_project ON milestones(project_id, sort_key) WHERE deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 50000),
  kind TEXT NOT NULL CHECK (kind IN ('recurring', 'once')),                                   -- v1.1
  horizon TEXT NOT NULL CHECK (horizon IN ('intraday', 'dated', 'long_term', 'flexible', 'unscheduled')), -- v1.5: + 'dated' (one-off); 'intraday' is recurring only
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,                                 -- v1.1
  milestone_id TEXT,
  weekday_mask INTEGER CHECK (weekday_mask IS NULL OR weekday_mask BETWEEN 1 AND 127),       -- v1.1: was weekdays_json
  start_date TEXT CHECK (start_date IS NULL OR start_date IS date(start_date)),
  end_date TEXT CHECK (end_date IS NULL OR end_date IS date(end_date)),
  start_time TEXT CHECK (start_time IS NULL OR start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  end_time TEXT CHECK (end_time IS NULL OR end_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  due_time TEXT CHECK (due_time IS NULL OR (due_time GLOB '[0-2][0-9]:[0-5][0-9]' AND horizon = 'long_term')), -- v1.1; v1.5.1: format checked, long_term only
  pinned_timezone TEXT,                                                                       -- v1.1: NULL = floating
  status TEXT NOT NULL,
  completed_at_utc INTEGER,                                                                   -- v1.1
  effort INTEGER CHECK (effort IS NULL OR effort IN (1, 2, 3, 5, 8)),                          -- v1.1
  custom_values_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(custom_values_json)),
  sort_key TEXT NOT NULL DEFAULT '',
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  -- v1.1: a milestone must belong to the same project as the task (was domain-only in v1.0)
  FOREIGN KEY (milestone_id, project_id) REFERENCES milestones(id, project_id) ON DELETE RESTRICT,
  CHECK (milestone_id IS NULL OR project_id IS NOT NULL),
  CHECK (start_date IS NULL OR end_date IS NULL OR start_date <= end_date),
  CHECK (start_time IS NULL OR end_time IS NULL OR start_time < end_time),
  -- v1.1: each (kind, horizon) combination now requires exactly the columns it uses
  CHECK (
    -- v1.5.1: end_time optional for a timed habit (start time only, e.g. "7am")
    (kind = 'recurring' AND horizon = 'intraday'    AND weekday_mask IS NOT NULL AND start_time IS NOT NULL AND status IN ('active','paused','ended')) OR
    (kind = 'recurring' AND horizon = 'flexible'    AND weekday_mask IS NOT NULL AND start_time IS NULL AND status IN ('active','paused','ended')) OR
    -- v1.5: one-off on a day; time optional, end time only with a start time
    (kind = 'once'      AND horizon = 'dated'       AND weekday_mask IS NULL AND start_date IS NOT NULL AND start_date = end_date AND (end_time IS NULL OR start_time IS NOT NULL) AND status IN ('pending','in_progress','completed','cancelled')) OR
    (kind = 'once'      AND horizon = 'long_term'   AND weekday_mask IS NULL AND start_date IS NOT NULL AND end_date IS NOT NULL AND status IN ('pending','in_progress','completed','cancelled')) OR
    (kind = 'once'      AND horizon = 'unscheduled' AND weekday_mask IS NULL AND start_date IS NULL AND end_date IS NULL AND status IN ('pending','in_progress','completed','cancelled'))
  ),
  CHECK ((status = 'completed') = (completed_at_utc IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_tasks_project_milestone ON tasks(project_id, milestone_id) WHERE deleted_at_utc IS NULL;
-- v1.1: split by kind so the Today query uses a tight range scan for one-off tasks
CREATE INDEX IF NOT EXISTS idx_tasks_once_dates ON tasks(start_date, end_date) WHERE kind = 'once' AND deleted_at_utc IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_recurring ON tasks(weekday_mask) WHERE kind = 'recurring' AND deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS subtasks (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  text TEXT NOT NULL CHECK (length(trim(text)) BETWEEN 1 AND 500),
  is_done INTEGER NOT NULL DEFAULT 0 CHECK (is_done IN (0, 1)),
  sort_key TEXT NOT NULL,
  created_at_utc INTEGER NOT NULL,   -- v1.1: subtasks now carry sync metadata
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subtasks_task ON subtasks(task_id, sort_key) WHERE deleted_at_utc IS NULL;

-- v1.1: renamed from task_completions; adds state + tombstone + hlc; xp column removed
CREATE TABLE IF NOT EXISTS task_occurrences (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  occurrence_date TEXT NOT NULL CHECK (occurrence_date IS date(occurrence_date)),
  state TEXT NOT NULL CHECK (state IN ('done', 'skipped')),
  completed_at_utc INTEGER NOT NULL,
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,            -- un-checking writes a tombstone instead of deleting the row
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  UNIQUE (task_id, occurrence_date)
);
CREATE INDEX IF NOT EXISTS idx_occurrences_date ON task_occurrences(occurrence_date) WHERE deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('link', 'file')),
  scope TEXT NOT NULL CHECK (scope IN ('project_global', 'milestone', 'task')),
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
  milestone_id TEXT,
  task_id TEXT REFERENCES tasks(id) ON DELETE RESTRICT,
  label TEXT NOT NULL CHECK (length(label) <= 200),
  url TEXT CHECK (url IS NULL OR (length(url) <= 2048 AND (url LIKE 'https://%' OR url LIKE 'http://%'))), -- v1.1: defence in depth
  vault_file_id TEXT REFERENCES vault_blobs(vault_file_id) ON DELETE RESTRICT,                             -- v1.1
  original_file_name TEXT,
  mime_type TEXT,
  size_bytes INTEGER CHECK (size_bytes IS NULL OR size_bytes >= 0),
  sha256 TEXT,
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  -- v1.1: milestone attachment must point at a milestone of the SAME project
  FOREIGN KEY (milestone_id, project_id) REFERENCES milestones(id, project_id) ON DELETE RESTRICT,
  CHECK (
    (scope = 'project_global' AND project_id IS NOT NULL AND milestone_id IS NULL     AND task_id IS NULL) OR
    (scope = 'milestone'      AND project_id IS NOT NULL AND milestone_id IS NOT NULL AND task_id IS NULL) OR
    -- v1.1 CHANGED: task scope stores ONLY task_id; project/milestone come from the task row
    (scope = 'task'           AND project_id IS NULL     AND milestone_id IS NULL     AND task_id IS NOT NULL)
  ),
  CHECK (
    (kind = 'link' AND url IS NOT NULL AND vault_file_id IS NULL) OR
    (kind = 'file' AND vault_file_id IS NOT NULL AND url IS NULL AND sha256 IS NOT NULL AND size_bytes IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_attachments_project ON attachments(project_id, scope) WHERE deleted_at_utc IS NULL;
CREATE INDEX IF NOT EXISTS idx_attachments_milestone ON attachments(milestone_id) WHERE deleted_at_utc IS NULL;
CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id) WHERE deleted_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  note_date TEXT NOT NULL CHECK (note_date IS date(note_date)),
  title TEXT NOT NULL DEFAULT '',
  body_markdown TEXT NOT NULL DEFAULT '' CHECK (length(body_markdown) <= 1000000),
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_date ON notes(note_date) WHERE deleted_at_utc IS NULL;
CREATE INDEX IF NOT EXISTS idx_notes_links ON notes(project_id, task_id) WHERE deleted_at_utc IS NULL;

-- v1.1 CHANGED: "xp_ledger" → "xp_awards". One row per thing that can earn XP.
-- Un-doing an action sets revoked = 1 (and advances hlc) instead of inserting a negative row; redoing it sets revoked = 0.
-- v1.0's UNIQUE source_key + negative delta could not express "check, uncheck, check again".
-- No FK to tasks: XP history survives a purge (§6.5).
CREATE TABLE IF NOT EXISTS xp_awards (
  source_key TEXT PRIMARY KEY,       -- 'task:<id>', 'occ:<taskId>:<date>', 'subtask:<id>', 'sweep:<date>', 'milestone:<id>'
  event_type TEXT NOT NULL,
  award_date TEXT NOT NULL,          -- CivilDate in the user's local day when earned
  xp INTEGER NOT NULL CHECK (xp >= 0),
  awarded_at_utc INTEGER NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT 0,
  hlc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_xp_awards_date ON xp_awards(award_date) WHERE revoked = 0;

-- v1.1 CHANGED: changelog now carries what changed, from which device, at which HLC.
CREATE TABLE IF NOT EXISTS sync_changelog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
  changed_fields_json TEXT NOT NULL CHECK (json_valid(changed_fields_json)), -- v1.1: {field: newValue}
  hlc TEXT NOT NULL,                                                          -- v1.1
  origin_device_id TEXT NOT NULL,                                             -- v1.1: skip re-uploading remote changes
  changed_at_utc INTEGER NOT NULL,
  synced_at_utc INTEGER
);
CREATE INDEX IF NOT EXISTS idx_changelog_unsynced ON sync_changelog(seq) WHERE synced_at_utc IS NULL;

-- Local Vault Manifest (tracks locally copied files & orphan cleanup)
CREATE TABLE IF NOT EXISTS vault_blobs (
  vault_file_id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  mime_type TEXT NOT NULL,
  created_at_utc INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'committed' CHECK (state IN ('staged', 'committed')) -- v1.1: two-phase write (§9.1)
);
CREATE INDEX IF NOT EXISTS idx_vault_sha ON vault_blobs(sha256); -- v1.1: dedupe identical uploads

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('task', 'milestone', 'project')),
  target_id TEXT NOT NULL,           -- polymorphic: no FK, so TrashService soft-deletes reminders with their target
  delivery TEXT NOT NULL CHECK (delivery IN ('notification', 'alarm')),
  trigger_mode TEXT NOT NULL CHECK (trigger_mode IN ('at_start', 'minutes_before', 'at_due', 'custom_time')),
  offset_minutes INTEGER CHECK (offset_minutes IS NULL OR offset_minutes BETWEEN 0 AND 10080),
  custom_date TEXT,
  custom_time TEXT,
  snooze_minutes INTEGER NOT NULL DEFAULT 10 CHECK (snooze_minutes BETWEEN 1 AND 1440),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL,
  CHECK ((trigger_mode = 'minutes_before') = (offset_minutes IS NOT NULL)),
  CHECK ((trigger_mode = 'custom_time') = (custom_time IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_reminders_target ON reminders(target_type, target_id) WHERE deleted_at_utc IS NULL;

-- v1.1 NEW: replaces reminders.last_fired_occurrence_key. Device-local (not synced):
-- each device decides for itself whether it has shown a given occurrence.
CREATE TABLE IF NOT EXISTS reminder_firings (
  reminder_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL,      -- '<targetId>:<CivilDate>:<WallTime>' (civil, so a timezone change does not re-fire)
  state TEXT NOT NULL CHECK (state IN ('scheduled', 'fired', 'snoozed', 'dismissed', 'missed')),
  fire_at_utc INTEGER NOT NULL,      -- resolved instant for the current timezone; recomputed on tz change
  delivered_at_utc INTEGER,          -- v1.5: when the OS actually showed it (from the Kotlin pending-events file); lateness = delivered - fire_at
  updated_at_utc INTEGER NOT NULL,
  PRIMARY KEY (reminder_id, occurrence_key)
);
CREATE INDEX IF NOT EXISTS idx_firings_due ON reminder_firings(fire_at_utc) WHERE state IN ('scheduled', 'snoozed');

CREATE TABLE IF NOT EXISTS automation_workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  trigger_json TEXT NOT NULL CHECK (json_valid(trigger_json)),
  condition_json TEXT NOT NULL DEFAULT '{"op":"always"}' CHECK (json_valid(condition_json)),
  action_json TEXT NOT NULL CHECK (json_valid(action_json)),
  cooldown_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes >= 1), -- v1.1: 0 not allowed
  created_at_utc INTEGER NOT NULL,
  updated_at_utc INTEGER NOT NULL,
  deleted_at_utc INTEGER,
  deleted_by_cascade_of TEXT,
  hlc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES automation_workflows(id) ON DELETE CASCADE,
  trigger_key TEXT NOT NULL,
  causation_depth INTEGER NOT NULL DEFAULT 0, -- v1.1: see §8.3
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'skipped_cooldown', 'skipped_depth', 'skipped_budget')),
  summary TEXT NOT NULL DEFAULT '',
  ran_at_utc INTEGER NOT NULL,
  UNIQUE (workflow_id, trigger_key)  -- v1.1: the same trigger occurrence can never run twice
);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_wf ON workflow_runs(workflow_id, ran_at_utc DESC);
-- v1.1: workflow_runs older than 90 days are pruned by the maintenance job.
```

**[v1.1 NEW] Migration rules.**
- Migrations are forward-only and each runs in one transaction. Checksums of applied migrations are verified on startup; a mismatch blocks writes and offers "export backup".
- If the database's `schema_migrations` max version is **newer** than the app knows (e.g. an older Android build opening a DB restored from a newer Windows backup), the app opens read-only and asks the user to update. v1.0 did not say what happens.
- Because v1.1 changes several tables, ship v1.1 as `001_initial.sql` (nothing is released yet) rather than as a migration on top of v1.0.
- **[v1.5.1 NEW] On Android and Windows, migrations run in Rust, not over IPC.** The `.sql` files stay in `packages/storage-sqlite/src/migrations/` as the single source; the Tauri build embeds them in the Rust binary (`include_str!`), and Rust verifies the checksums and applies them at start-up, before the webview gets a database handle. The Node integration tests run the same files through a small TypeScript runner. *Why:* migration files need multi-statement SQL and sometimes PRAGMA writes, both of which the IPC authorizer rejects from the webview (§10.2); running them in Rust also keeps schema changes out of reach of webview code.
- **[v1.5.1 NEW] Pre-migration snapshot.** Before applying a migration, Rust copies the database with SQLite's online backup API into `filesDir/snapshots/pre-<version>.sqlite` (keeping the last 3). If a migration fails, its transaction rolls back and the app opens read-only with "Export backup" (§9.2) and "Report problem". The snapshot is a raw SQLite file for this install's own recovery only and is never offered for import. *Why:* the `.azubackup` exporter is written against the new schema's repositories, so it cannot reliably read the old schema before the migration; a raw copy needs no schema knowledge.

### Full-Text Search (FTS5)
**[v1.1 CHANGED]**
- Use an **external-content** FTS5 table kept in step by **SQLite triggers** on each source table, not by repository code. *Why:* triggers cannot be forgotten by a new repository method, a sync merge, or a backup import, and they run inside the same transaction automatically.
  ```sql
  CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
    entity_type UNINDEXED, entity_id UNINDEXED, title, body,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'                 -- fast search-as-you-type for short prefixes
  );
  ```
  Soft-deleted rows are removed from the index by the `UPDATE` trigger when `deleted_at_utc` becomes non-null, and re-added on restore.
- **Availability check.** Not every SQLite WebAssembly build compiles FTS5 in. Pin the exact `wa-sqlite` build, and add a startup self-test (`CREATE VIRTUAL TABLE temp.t USING fts5(x)`) plus a CI test in a real browser. If FTS5 is missing, `SearchQueryBuilder` falls back to a `LIKE` scan (acceptable for a single user's data) and the UI keeps working.
- Escape user input before passing it to `MATCH` (wrap each term in double quotes and double any embedded quotes). FTS5 query syntax errors are otherwise thrown as SQL errors on characters like `"`, `*`, `-` or `NEAR`.
- The `< 10ms` target is realistic for a personal dataset (up to ~100k rows). Keep it as a performance test on a mid-range Android phone, not on a desktop: **[v1.5 CHANGED]** measured end to end through the Tauri IPC call on Android (Phase 5), and inside the Web Worker for the Web app (Phase 8).

---

## 6. Critical Domain Invariants & Validation Rules

### 6.1 Hierarchical Date & Time Bounds (Superset Containment)
1. **Project Bounds:** `project.startDate <= project.endDate`.
2. **Milestone Bounds:** For every milestone `M` in project `P`:
   - `P.startDate <= M.startDate <= M.endDate <= P.endDate`.
3. **Task Bounds:**
   - Determine effective parent range `parentRange`:
     - If `task.milestoneId` is set: `parentRange = milestone.dateRange` (and `milestone.projectId === task.projectId` MUST hold; **[v1.1]** also enforced by the composite FK).
     - Else if `task.projectId` is set: `parentRange = project.dateRange`.
     - Else (personal task): unconstrained.
   - If `parentRange` exists:
     - **`dated` task** **[v1.5 CHANGED]** (was one-off `intraday`): `parentRange.start <= task.date <= parentRange.end`.
     - **[v1.5 NEW] Ongoing project (no end date):** only the start bound applies.
     - **`long_term` task:** `parentRange.start <= task.dateRange.start` AND `task.dateRange.end <= parentRange.end`.
     - **`recurring` task inside a project/milestone:** If `activeDateRange` is omitted, it **[v1.1 CHANGED] is stored as a copy of** `parentRange` at creation time (not left null and resolved later); if provided, `parentRange.start <= activeDateRange.start <= activeDateRange.end <= parentRange.end`. **[v1.5 NEW]** If the parent is an ongoing project with no end, `activeDateRange` stays null; giving the project an end date later is a shrink (rule 4 below), and the clamp then writes the copied range. *Why:* if null meant "follow the parent", a parent shrink would silently change which past days the habit was due on, and old streak/progress numbers would change.
     - **[v1.1 NEW] `unscheduled` task:** allowed inside a project or milestone; it has no dates to check.
4. **Parent Range Shrinking Policy:**
   - Attempting to shrink a `Project` or `Milestone` range first runs `findOutOfBoundsChildren(...)`.
   - If any child falls outside the new bounds, `updateProjectRange` / `updateMilestoneRange` **fails closed** with `RangeConflictError { conflicts: [...] }`.
   - A separate explicit operation `updateRangeWithClamp(...)` is provided so the UI can ask the user before clamping child dates inside a single atomic transaction.
   - **[v1.1 NEW] Clamping rules, spelled out:** a `long_term` task is clamped to the overlap of its range and the new parent range; a `dated` task whose date falls outside cannot be clamped and is listed for the user to move or unlink; a recurring task's `activeDateRange` is clamped, and **its past `task_occurrences` are never deleted or changed**. If the overlap is empty, the task is listed as a conflict instead of clamped.
   - **[v1.1 NEW] Moving the parent** (shifting a project two weeks later without changing its length) is a third operation, `shiftRange(days)`, which moves all children by the same number of days in one transaction. This is the common real-world case and should not require clamping.
5. **[v1.1 NEW] Moving a task between projects/milestones** re-runs the bounds check against the new parent, and moves the task's own attachments implicitly (they are task-scoped and follow the task).
6. **[v1.1 NEW] Completing or archiving a project** does not soft-delete anything. Open tasks stay visible in the project, are hidden from Today, and the user is offered "mark all done" or "move to personal".

### 6.2 Timezone & Civil-Date Semantics
- **Why civil dates + wall-clock times?** A task scheduled for `2026-12-10` from `09:00` to `10:30` (or a daily habit at `07:30`) represents the user's **local calendar intent**, not a fixed UTC instant that shifts to `04:00` when traveling across timezones.
- **[v1.1 CHANGED] Floating time is the default.** v1.0 stored a `timezone` on every task *and* evaluated Today with the device's `userTimezone`. Those two disagree as soon as the user travels, and v1.0 did not say which one wins. v1.1 rule:
  - Tasks are **floating** by default: "07:30" means 07:30 wherever the device currently is. `ScheduleEngine.getDashboardForDate(localToday)` uses the device timezone from `ClockPort`.
  - A task may be **pinned** to a timezone (`pinnedTimezone`), e.g. a call at 09:00 New York time. Pinned tasks are converted into the device's local time for display and for reminders, and may then land on a different local date.
- **[v1.1 NEW] DST gaps and overlaps.** A reminder for 02:30 on a spring-forward day (02:30 does not exist) fires at the first valid instant after the gap (03:00). On a fall-back day (01:30 happens twice), it fires at the first of the two. `ScheduleEngine` owns this rule and it is covered by tests for at least `Europe/London`, `America/New_York`, `Australia/Lord_Howe` (30-minute DST) and `Asia/Kolkata` (no DST).
- **[v1.1 NEW] "Today" boundary.** Users often finish habits after midnight. Add a setting `dayStartsAt` (default `00:00`, commonly set to `03:00` or `04:00`): before that time, the app still treats "today" as the previous civil date for checking off recurring tasks. It does not change stored dates.
- **Overnight Rule:** Same-day time blocks (recurring `intraday` and timed `dated` tasks) enforce `startTime < endTime`. Tasks spanning midnight across multiple calendar days use `long_term` (`startDate`, `endDate`, optional start window / `dueTime`).
- **Sync & Audit Timestamps:** `createdAtUtc`, `updatedAtUtc`, `deletedAtUtc`, and `completedAtUtc` are always UTC epoch milliseconds **[v1.1 CHANGED] for display and audit. Ordering of concurrent writes during sync uses `hlc`, not these fields (§9.3).**

### 6.3 Attachment Scope & Visibility Rules
> **[v1.8 CHANGED]** What the app does since beta 10 is in §6.6. This section stays as the plan for files on milestones and tasks.

- **When viewing a Milestone (`M`):**
  - Query returns ONLY `attachments` where `scope = 'milestone' AND milestone_id = M.id AND deleted_at_utc IS NULL` (plus `scope = 'task'` attachments inside tasks belonging to `M` when inspecting those tasks).
  - Project-global attachments and other milestones' attachments are **excluded**.
- **When viewing a Project (`P`):**
  - Query returns ALL attachments where `project_id = P.id AND scope IN ('project_global', 'milestone')`, grouped visually into **Global Project Attachments** and **Milestone Attachments** (tagged with milestone `shortName`).
  - **[v1.1 NEW]** The query **joins `milestones` and excludes attachments whose milestone is soft-deleted**. v1.0's query would have kept showing attachments of a deleted milestone in the project view, because soft delete does not trigger `ON DELETE CASCADE`.
  - **[v1.1 NEW]** Optional toggle "include task attachments", which joins through `tasks` (`tasks.project_id = P.id`). Task attachments do not store `project_id` any more, so they can never be attributed to the wrong project.
- **[v1.1 NEW] Single implementation.** All three visibility queries live in one repository module with one test matrix (scope × deleted parent × wrong project). The UI never builds its own attachment query.

### 6.4 Notes Rules
> **[v1.8 CHANGED]** Notes became Logs in beta 10 (§6.6). There is no `noteDate` or `taskId`; dated writing is a diary.

- `Note` requires `noteDate` (`CivilDate`), and permits empty `bodyMarkdown` ("empty daily notes").
- Optional `projectId` and `taskId`:
  - If `taskId` is set and that task belongs to a project `P`, `projectId` is automatically aligned to `P` (or validated to match `P`).
  - **[v1.1 NEW]** If the task later moves to another project, linked notes are re-aligned in the same transaction.
  - Notes appear in both the **Daily Notes Timeline** (filtered by `noteDate`) and inside the linked **Project / Task Detail Drawer**.
- **[v1.1 NEW]** An empty daily note is not written to the database until the user types something. Otherwise opening the timeline creates hundreds of empty rows and sync traffic.

### 6.5 **[v1.1 NEW] Delete, Trash & Purge Semantics**
*Why this section exists:* v1.0 declared `deletedAtUtc` tombstones on every entity **and** `ON DELETE CASCADE` foreign keys. Cascades only fire on a hard `DELETE`, so a soft-deleted project left its milestones, tasks and attachments looking alive, while a hard delete would wipe completion history that the XP ledger still referenced. One consistent rule:

1. **Delete = soft delete of the whole subtree, in one transaction.** `TrashService.delete(project)` sets `deleted_at_utc` on the project and on every live descendant (milestones, tasks, subtasks, occurrences, attachments, reminders), and sets `deleted_by_cascade_of = <project id>` on the descendants. Each row gets a changelog entry.
2. **Restore** clears `deleted_at_utc` on the root and on every row whose `deleted_by_cascade_of` equals the root id. Items the user had deleted separately *before* the project was deleted stay deleted.
3. **Trash view** lists roots (rows where `deleted_by_cascade_of IS NULL`), kept for 30 days (setting).
4. **Purge** (hard delete) runs in a maintenance job after the retention period. It deletes children before parents (that is why FKs are `RESTRICT`), then removes orphan vault files (§9.1). With sync enabled, a tombstone is purged only after every known device has acknowledged it (§9.3), otherwise an offline device would bring the row back.
5. **What survives a purge:** `xp_awards` rows (no FK; XP the user earned is never taken away), and aggregate stats.
6. **Notes** linked to a deleted task/project are *not* deleted; they keep their text and show "linked item deleted". Their FK is `SET NULL` at purge time. **[v1.8 CHANGED]** Logs, files and links of a project go to the Trash with it and come back with it, like its tasks.
7. **Undo.** Every delete shows an "Undo" toast for ~8 seconds which calls Restore.

### 6.6 **[v1.8 NEW]** Logs, files, links and the board (beta 10)
*Why:* owner request, 23 December 2026: a project should be managed completely inside the app.

**Subtasks.** A task is done only when all its subtasks are. Finishing a task with open subtasks is refused with the list of them, unless the caller asks to finish them too; the screens ask the person, assistants get the refusal. Opening or adding a subtask opens a done task again. The rule lives in `TaskService`, so every way in obeys it.

**Board.** `tasks.status` has the extra value `in_progress`. The board's columns are the status and nothing else: To do, Doing, Done.

**Logs** are one table, `notes`, with three kinds:

| Kind | What it is |
| :--- | :--- |
| `note` | Title, subtitle, text |
| `diary` | A book: name, subtitle, no text |
| `page` | One page of a diary (`book_id`) with a day (`page_date`). Follows its diary into a project, the Trash and back |

- **Text is Markdown** (`format = 'markdown'`), read and written by `core/rich-text.ts`. The dialect is small: paragraphs, three headings, lists, checklists, quotes, code, dividers, pictures, links, bold, italic, `++underline++`, strike, `==highlight==` and named styles `[text]{.glow}`. Raw HTML is text. Writing what was read gives the same Markdown, so opening a log changes nothing.
- **Older notes** keep `format = 'plain'` and show exactly as typed. They become Markdown on their first edit.
- The editor is ProseMirror (`ui/logs`), loaded when first needed. It never sees HTML from storage: Markdown becomes blocks, and blocks become its document.
- One log holds 100,000 characters of Markdown. The editor refuses a change that would not fit and says so, because the store would refuse it later.
- A log saves 700 ms after the last key, and when the screen closes. Repeated saves of one log keep one outbox entry.

**Files** (`attachments`, `attachment_chunks`) belong to a project (`file`, `cover`) or a log (`inline`).
- Limits (`ATTACHMENT` in core): 10 MB for one file, 60 MB for one profile. Above that the app asks for a link to Google Drive or another site. Pictures in logs are made at most 2048 px wide before they are stored, GIFs are kept.
- **The bytes are in the database**, in base64 parts of 256 KiB, not in the vault of §9.1. *Why:* backup, Trash and sync (with their encryption) then work for files with no second system. The size limits keep this reasonable; larger files need the vault. Like all data of a profile, files are not encrypted on the device itself.
- Every picture has a preview of at most 480 px in its row. Lists show only previews. The full picture is loaded when it comes near the screen and dropped later.
- A picture taken out of a text goes to the Trash with 30 days to come back. `purgeFiles` clears old ones and parts without a file at start-up.
- Only PNG, JPEG, WebP and GIF are shown. SVG and everything else can only be saved.

**Handwriting** **[v1.9 NEW]** is in notes and diary pages only. A sheet is a picture of the log: a PNG named `*.ink.png` whose strokes are in a private chunk (`azIk`, `core/ink.ts`).
- *Why:* the Trash, sync, backup and the size limits work for it with no new table, and beta 10 shows it as a picture.
- In the app a sheet is drawn from its strokes in the theme's colours. The picture itself has light paper, for other programs. Strokes that cannot be read, or are out of bounds, leave the plain picture.
- Files are immutable, so each time an open sheet is stored it is a new picture. It is stored on Done, when the log closes or the app is hidden, and every three minutes.
- **Handwriting to text** goes through `HandwritingApi`. On Android it is ML Kit's digital ink recognition: it runs on the device, and only its language model (about 20 MB) is downloaded on first use. Other platforms have no recognizer in the app; their own pen input writes text into any field.
- A task's notes are always text. A pen there opens a strip whose writing becomes text.
- Handwriting that is kept as it is cannot be searched.

**Links** (`project_links`) are `http:` or `https:` without credentials. They open in the browser, never in the app's window (`open_link` checks again in Rust).

**Project settings** (`projects.attachments_on`, `diaries_on`, `cover_id`) switch parts of a project off. Switching off hides; it deletes nothing. A project password was considered and dropped.

**Sync and backup.**
- The parts of files are immutable. The cloud outbox names them, and their bytes are added when a batch is sent. Downloads come in pages of a few megabytes, and parts go into the database at once instead of into memory. Over Wi-Fi each side asks only for the parts it lacks.
- **Mixed versions.** A device on beta 9 cannot read the new rows: its download waits until it is updated, then catches up, and its own changes still arrive. Merging over Wi-Fi needs both devices on beta 10. Beta 10 restores older backups; beta 9 refuses a beta 10 backup.
- **First use.** Since beta 20 the app records since when someone has used it: at every start, `keepFirstUse` takes the earliest time shown by the data, by an earlier record, or by the device (`azu.firstUse`, shared by its profiles). No screen shows it. It is a row of `xp_awards` worth 0 XP, so it is in backups and in both kinds of sync, and versions before beta 20 pass it on unchanged. Since beta 21 the Google Play version also keeps it in Google's Block Store, which survives a reinstall when Google backup is on ([GOOGLE_PLAY.md](GOOGLE_PLAY.md)). Otherwise it is lost when the app or its data is removed and nothing comes back from a backup or a sync. It is not proof: a wrong clock or edited data changes it, but never to before December 2026.

---

## 7. Dashboard, Search & Gamification Mechanics

### 7.1 Dashboard Layout & Cascading Filters
1. **Default View ("Today"):**
   - Displays all `recurring` tasks whose `weekdays` include Today's weekday (and whose `activeDateRange` includes Today **and whose status is `active`**), merged with `dated` tasks for Today **[v1.5]** (timed ones in time order, untimed ones in an "Anytime" group), `long_term` tasks spanning Today (`startDate <= today <= endDate`), **[v1.1 NEW] and overdue one-off tasks** (end date before today, **[v1.5.1 CHANGED]** status `pending` or `in_progress`; completed and cancelled tasks are never overdue) in a collapsible "Overdue" group. v1.0 would have silently dropped a long-term task from Today the day after its end date.
   - Top **Today Hero Card**: Live weighted progress bar, XP earned today, active streak flame, and quick-filter chips (`All`, `Recurring`, `Intraday`, `Long-Term`, **`Overdue`**).
   - **[v1.1 NEW]** "Today" is one SQL query with two `UNION ALL` branches (one-off by date index, recurring by `weekday_mask & ?`), left-joined to today's `task_occurrences`. No per-task queries (avoids N+1 on slow OPFS reads).
2. **Cascading Filter Bar:**
   - **Project Selector:** Selecting a Project switches or filters the view to that Project's tasks, progress ring, and global+milestone attachments.
   - **Milestone Selector (Conditional):** Hidden/disabled until a Project is selected; once a Project is active, populates with that Project's Milestones (`shortName` chips) and filters attachments strictly to that Milestone.
   - Switching Projects automatically clears the active Milestone selection (`milestoneId = null`).
   - **[v1.1 NEW]** Filter state lives in the URL (`?project=…&milestone=…`), so Back works, views can be bookmarked, and the Android back gesture behaves as expected.
3. **Instant Global Search (`Ctrl+K` / Search Input):**
   - Queries SQLite FTS5 across Tasks, Subtasks, Projects, Milestones, Notes, and Attachment labels, with jump-to-entity navigation.
   - **[v1.1 NEW]** The palette also runs commands ("new task", "go to project X", "start focus timer"), see §13.
4. **[v1.1 NEW] Rendering performance.** Long lists (project task list, notes timeline, search results) are virtualized. The UI subscribes to queries and re-runs them only when a write touches one of the tables they read (table-level invalidation after each commit). **[v1.5 CHANGED]** On Android and Windows, reads go through the Rust IPC commands (§10.2) and the storage adapter emits the invalidation after each commit; the Web Worker and `BroadcastChannel` version is for the Web app (Phase 8). Heavy screens (assistant, charts, markdown editor) are lazy-loaded so the first paint on Android stays fast.

### 7.2 Gamification Engine (Deterministic & Visual)
- **Progress Calculation:**
  - Task with `N > 0` live subtasks: `progress = completedSubtasks / N` (or `1.0` if task explicitly marked `completed`).
  - Task with `0` subtasks: `1.0` if completed, else `0.0`.
  - **[v1.1 CHANGED] Recurring tasks inside a project:** progress = `done occurrences / due occurrences` from the task's `activeDateRange.start` up to *yesterday* (today counts once done). v1.0 used "completed for target date", which made a project's progress bar jump between 0% and 100% every day.
  - `cancelled` tasks are excluded from progress.
  - Milestone progress = **[v1.1 CHANGED] effort-weighted** mean progress of its live tasks (`effort` defaults to 1 when null, so behaviour matches v1.0 until the user sets effort).
  - Project progress = effort-weighted mean across all its live tasks (milestone + direct).
- **[v1.1 CHANGED] XP rules (`xp_awards`, one row per source, revocable):**

  | Action | XP | Notes |
  | :--- | ---: | :--- |
  | Complete a one-off task | `+20` (`+10 × effort` if effort set, max 80) | Un-completing revokes; re-completing restores the same row. Can never be earned twice. |
  | Complete a recurring occurrence | `+15` | Only for today, or yesterday before `dayStartsAt`. Back-filling older days is allowed for the record but earns **0 XP** (stops backdating abuse). |
  | Complete a subtask | `+5`, **max 25 per task** | *Why:* v1.0 let a user create a task with 200 one-word subtasks for 1,000 XP. Subtask XP is also revoked if the parent task is deleted within 24 h of being created. |
  | Daily Sweep (all *due* recurring tasks done) | `+30` | **Requires at least 2 due recurring tasks.** v1.0 awarded it on days with zero due tasks (an empty list is "all done"). `skipped` counts as neither done nor due. |
  | Milestone completed | `+50` once per milestone, ever | Requires ≥ 3 tasks; adding a task later does not revoke it. |

  - **Anti-farming principle:** XP is capped by things that are hard to fake (scheduled habits, date-bounded tasks), and any single action can earn its XP only once (primary key on `source_key`). **[beta 16 CHANGED]** At most 100 XP counts per day, from 27 December 2026 on. Awards are stored in full and the cap is applied when they are added up, so undoing one never costs more than it gave. The app shows reaching the cap as the day's goal, not as an error.
  - XP is **never subtracted** for missing a day. Only un-doing an action removes the XP that the action gave.
- **[v1.1 NEW] Streak definition** (v1.0 mentioned a streak flame but never defined it):
  - **[v1.5 CHANGED]** A day *counts* if the user completed anything that day: a habit occurrence or a one-off task. In "strict mode" (for habit purists) it counts only if all due habits were done. *Why:* v1.4 counted only habits, so someone who uses Azu for tasks alone never built a streak, while the Phase 1 success test counts "a task or a habit".
  - Days with nothing due (no due habits and no dated tasks) **do not break** the streak. **[v1.5.1 CHANGED]** A `long_term` task counts as due only on its end date, not on every day it spans, and `unscheduled` tasks are never due. *Why:* v1.5 did not say, and counting a two-week task as due every day would make most days "due" and break streaks for users who only plan long tasks.
  - Days marked `skipped` do not break it either, up to 2 per week.
  - **Streak freezes:** earn one per 7-day streak (max 2 stored); a freeze is consumed automatically on a missed day. This is the most effective "don't make users quit after one bad day" mechanic in habit apps.
  - A **habit strength** score per recurring task (an exponential moving average of done/due, 0–100%) is shown alongside the streak. It drops gently instead of resetting to zero.
- **Level formula [beta 19 CHANGED]:** the XP to reach level `l` is `9000 × ((l − 1) / 69)^1.5`. With the daily cap reached every day that is level 10 in 5 days, 30 in 25 and 70, the highest, in 90; at 60 XP a day level 70 takes 5 months. No level costs more than on the earlier curve, so nobody goes down one. `user_stats.total_xp` is no longer read. What levels unlock is in [GOOGLE_PLAY.md](GOOGLE_PLAY.md#levels-and-what-they-unlock). Keep the formula in one function in `GamificationEngine` so it can be retuned without a migration (levels are derived, never stored).
- **Visuals:** Progress bars, animated SVG milestone rings, 52-week consistency heatmap, and a Project → Milestone → Task visual timeline bar showing containment bounds at a glance. **[v1.1 NEW]** Respect `prefers-reduced-motion`; never rely on colour alone (heatmap cells also have a tooltip / accessible label); the heatmap reads a pre-aggregated `GROUP BY occurrence_date` over the last 371 days, which is one indexed query.

---

## 8. Notifications, Alarms, AI Assistant & Workflow Automation

### 8.1 Notifications, Reminders & Alarms (`NotificationPort`)
- **[v1.1 NEW] Scheduling model (all platforms).** `ScheduleEngine` expands reminders into concrete `reminder_firings` rows for a **rolling window** (next 7 days, max ~100 entries). Only that window is handed to the OS. The window is recomputed on app start, after any task/reminder edit, on timezone change, and once a day. *Why:* the OS alarm APIs are not designed for unbounded recurring schedules (Android caps the number of pending alarms per app), and recomputation is the simplest correct way to handle DST and travel.
- **Cross-Platform Scheduling:**
  - **Android (Play Store):** **[v1.1 CHANGED]**
    - Request `POST_NOTIFICATIONS` at runtime (Android 13+) the first time the user creates a reminder, not on first launch.
    - Use **`SCHEDULE_EXACT_ALARM`** only, requested when the user first creates an **Alarm**. On Android 14+ it is **denied by default** for new installs, so check `AlarmManager.canScheduleExactAlarms()`, send the user to `ACTION_REQUEST_SCHEDULE_EXACT_ALARM` with an explanation screen, and listen for `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED`. If denied, fall back to `setAndAllowWhileIdle()` / `setWindow()` and show "alarms may be a few minutes late" in the alarm editor.
    - **Do not declare `USE_EXACT_ALARM`.** It is granted at install, but Google Play only allows it for apps whose *core* function is an alarm clock or calendar, and a task manager with reminders is commonly rejected under that policy.
    - Ordinary reminders do not need exact timing: use inexact `setAndAllowWhileIdle()` (or `WorkManager` for the daily window refresh). Exact alarms are reserved for `delivery = 'alarm'`. **[v1.4 CHANGED]** Once the user has granted exact alarms anyway (because they use an Alarm), ordinary reminders may also use `setExactAndAllowWhileIdle()`, because Doze lets an app's allow-while-idle alarms fire at most once per nine minutes, and two reminders a few minutes apart would otherwise arrive late (§8.1.1).
    - Full-screen "alarm clock" style UI needs `USE_FULL_SCREEN_INTENT`, which Android 14+ / Play also restricts to alarm and calling apps. Treat full-screen as a bonus that may be unavailable; a high-priority `task_alarms` channel with sound and vibration is the baseline.
    - **Reboot and clock changes:** a receiver for `BOOT_COMPLETED`, `LOCKED_BOOT_COMPLETED` (optional), `TIMEZONE_CHANGED`, `TIME_SET` and `MY_PACKAGE_REPLACED` re-schedules the window. **The receiver must not need the Rust/SQLite stack:** the app writes the current window to a small JSON file in `filesDir` every time it changes, and the Kotlin receiver reads that. **[v1.5.1 CHANGED]** The app hands the window to the Kotlin plugin, which is the only writer of the file (§8.1.1, "One writer for the mirror"). *Why:* starting the full Tauri runtime from a boot receiver is slow and can be killed by the OS.
    - The Tauri notification plugin covers basic notifications; exact alarms, channels, and the receivers above need the small Kotlin plugin listed in §2 (`android-plugin/`). Verify against the current plugin version before deciding.
    - Fill in the Play **Data safety** form: no data collected by the developer; data sent to an AI provider only when the user configures one (declare it as optional, user-initiated sharing).
  - **Windows (Tauri v2):** **[v1.1 CHANGED]** Use Windows **scheduled toast notifications** (`ScheduledToastNotification` via the WinRT `ToastNotifier`) for the rolling window. Windows shows them at the right time even when Azu Manager is closed, so the tray process and Task Scheduler hook from v1.0 are not required. Keep an optional "start with Windows, minimize to tray" setting (Tauri autostart plugin) for snooze actions and workflows.
  - **Web (SPA/PWA):** **[v1.1 CHANGED] Be explicit that Web reminders only fire while a tab or the installed PWA is open.** Service Workers cannot schedule a notification for a future time on their own (the Notification Triggers proposal was abandoned), and Periodic Background Sync is Chromium-only, needs an installed PWA, and has no timing guarantee. The UI shows "Reminders on the web work while Azu is open. Install the Android or Windows app for reliable alarms." Real push would need a server, which §1.5 rules out. **[v1.4 CHANGED]** This limit belongs to the bonus Web phase (Phase 8) only. It does not apply to the Phase 1 Android MVP, whose reminders fire with the app closed (§8.1.1).
- **Idempotency:** **[v1.1 CHANGED]** `reminder_firings` has one row per `(reminder_id, occurrence_key)` with a state machine `scheduled → fired → snoozed → fired → dismissed`. The occurrence key is civil (`taskId:2026-12-08:09:00`), so a timezone change re-computes `fire_at_utc` but never creates a second firing for the same occurrence. Firings that were due while the device was off are shown once as "missed" (single summary notification), not replayed one by one.
- **[v1.1 NEW] Multiple devices.** With sync on, the same reminder would ring on the phone *and* the PC. Add a per-reminder (and global) setting: "ring on all devices" or "ring on this device only". `reminder_firings` is device-local, so dismissing on one device does not dismiss the other unless the "dismiss everywhere" option syncs a dismissal record.

### 8.1.1 **[v1.4 NEW]** Android reminders and alarms in the Phase 1 MVP (checked December 2026)

*Why this section exists:* Phase 1 is now an Android app, and reminders that arrive late or not at all would sink the 30-day success test (§11.1). This section turns the Android bullets in §8.1 into concrete Phase 1 behaviour, with the platform and Google Play rules checked against current sources. Sources are listed at the end; items marked **Unverified** need checking before release.

**What the user gets.** Any task or habit can have one or more reminders (`Reminder` in §4.2, `targetType = 'task'` only in Phase 1, since milestones are not built and project reminders are not in scope). Each reminder is either:
- **Notification:** a normal notification at the chosen time on the `task_reminders` channel (default importance). Actions: *Open* and *Snooze*.
- **Alarm:** rings like an alarm clock. It posts on the `task_alarms` channel (high importance, the alarm sound played with `AudioAttributes.USAGE_ALARM`, vibration, `CATEGORY_ALARM`), and the sound **repeats until the user taps Stop or Snooze** (`FLAG_INSISTENT`). Where full-screen permission is available it also opens a full-screen Stop/Snooze screen over the lock screen.
- Every reminder is posted in a notification group of its own. *Why:* Android 16 bundles an app's ungrouped notifications from the second one on and marks the new one silent before it decides whether to ring, so an alarm stayed silent, without its full screen, while an older reminder was unread. An alarm's group also has a summary notification, removed with the alarm. *Why:* Android 16 bundles a group without one after three seconds, which closes the banner with Stop and Snooze while the alarm still rings.

**When it fires.** Trigger modes from §4.2: `at_start` and `minutes_before` (tasks and habits with a time), `at_due` (**[v1.5.1 CHANGED]** multi-day `long_term` tasks with a due time; was "dated tasks with a due time", which do not exist), and `custom_time`. For a habit, `custom_time` with `customDate = null` means "at this time on every day the habit is due", which is how a habit without a time (`flexible`) gets a reminder. A reminder on a task with no date (inbox) is rejected, as in §4.2.

**Scheduling, per delivery type.**
| Delivery | API | Needs exact-alarm access | If access is denied |
| :--- | :--- | :--- | :--- |
| Alarm | `AlarmManager.setAlarmClock()`: the system never shifts its time and leaves Doze to deliver it | Yes, a `SecurityException` is thrown without it | Falls back to `setAndAllowWhileIdle()`; the alarm editor shows "Alarms may be a few minutes late. Turn on *Alarms & reminders*" with a button |
| Notification | `setExactAndAllowWhileIdle()` when access is already granted, else `setAndAllowWhileIdle()` | No | Inexact delivery; in Doze, allow-while-idle alarms fire at most once per nine minutes per app |

The Kotlin plugin (§2, `android-plugin/`) sets **one OS alarm per distinct fire time** and posts every firing due at that minute, so several reminders at 09:00 cost one alarm, not several. The rolling 7-day window and `reminder_firings` state machine from §8.1 are unchanged.

**[v1.5 NEW] The JSON mirror's contents.** Kotlin posts notifications without the Rust/SQLite stack, so each mirror entry carries everything it needs: `firingKey` (`reminder_id` + occurrence key), `fireAtUtc`, `title` (the task title, or "Reminder" when the user hides content on the lock screen, §10.5), `delivery`, `snoozeMinutes`, and the `taskId` to open. The file has a `formatVersion` and is written to a temporary name and renamed, so a receiver never reads half a file.

**[v1.5 NEW] Done things never ring.** The Kotlin side cannot check the database at fire time, so the app keeps the mirror true instead: completing, skipping, cancelling, deleting, editing or rescheduling a task or habit, and Undo of any of these, rebuilds that target's firings and rewrites the mirror and its OS alarms in the same flow, after the database commit. A habit occurrence marked done or skipped before its reminder removes that day's firing. Tests cover each of these writes.

**[v1.5.1 NEW] One writer for the mirror.** The mirror file is written **only by the Kotlin plugin**. The app never writes it directly: after a commit it calls a plugin command (`setWindow`) with the new window, and the plugin, under one lock shared with its receivers and the Snooze action, merges in any snoozed firing the window does not know about yet, writes the file (temporary name, then rename) and re-arms the OS alarms. Before every rebuild of the window the app first applies the pending-events file to `reminder_firings` (not only on app start), so the window it sends already includes the latest snoozes and deliveries. *Why:* in v1.5 both Kotlin (on Snooze) and the app (after any write) rewrote the file, and the app read snooze events only on its next start. Snoozing an alarm and then editing any task would rewrite the mirror without the snooze, and the snoozed alarm would never ring again.

**[v1.5 NEW] Channels are fixed once created.** Android lets the app set a channel's sound, vibration and importance only when the channel is first created; after that only the user can change them. Settle the `task_alarms` and `task_reminders` channel settings in the M0 spike ([`PHASE1_PLAN.md`](PHASE1_PLAN.md)). A later change of design needs a new channel id (for example `task_alarms_v2`) and deleting the old one.

**[v1.5 NEW] Delivery is recorded.** When Kotlin posts a firing it appends `{firingKey, deliveredAtUtc}` to the pending-events file (the same file Snooze uses), and the app writes `reminder_firings.delivered_at_utc` on next start. The tester report (§11.1) shows each late (more than 2 minutes) or missed reminder from these rows.

**Permissions and Play policy.**
1. **`POST_NOTIFICATIONS` (Android 13+).** A runtime permission, asked the first time the user saves a reminder, after a one-line explanation. If denied, the reminder is still saved but shows "Off: notifications are blocked" with a button to the app's notification settings. On every app start the app checks `areNotificationsEnabled()` and each channel's importance, because the user can turn a channel off at any time.
2. **`SCHEDULE_EXACT_ALARM` ("Alarms & reminders" special access).** Declared and asked for the first time the user picks *Alarm*, through an explanation screen and then `ACTION_REQUEST_SCHEDULE_EXACT_ALARM`. On Android 14 and later it is **denied by default** for newly installed apps that target Android 13+ and are not calendar or alarm clock apps, and it is denied again after a backup-and-restore to a new device. The app calls `canScheduleExactAlarms()` before every scheduling pass, and reschedules the window as exact when `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` arrives (sent when access is granted). If the user revokes access, Android stops the app and cancels all its exact alarms, so the next app start rebuilds the window with the fallback.
3. **`USE_EXACT_ALARM`: not declared.** It is granted at install and cannot be revoked, but Google Play allows it only for apps whose core function is an alarm or timer app, or a calendar app that shows event notifications, and an app cannot publish with it in the manifest unless it qualifies. Azu is a task manager with reminders, so it stays on `SCHEDULE_EXACT_ALARM`. **[v1.4.1]** Decided: Azu is not presented as an alarm app; it offers an alarm-like reminder instead (§11.1, Decisions).
4. **`USE_FULL_SCREEN_INTENT`.** Since 22 January 2025, for apps targeting Android 14+, Google Play enables it by default only for apps whose core function is alarms or calling, and every app that declares it must complete the Play Console declaration (required since 31 May 2024). Other apps must ask the user and degrade gracefully when it is denied. Azu declares it, answers the declaration truthfully (not an alarm or calling app), checks `NotificationManager.canUseFullScreenIntent()`, and offers "Show alarms over the lock screen" in Settings, which opens `ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT`. Without it, an Alarm is a heads-up notification that keeps ringing until Stop or Snooze, which is the baseline. **Unverified:** whether Play review accepts a non-alarm app that declares the permission and asks the user for it. The declaration wording suggests yes; confirm on the first internal-test upload.
5. **`RECEIVE_BOOT_COMPLETED`.** A normal permission, needed for the receivers below.
6. **Battery optimisation.** The app does **not** request `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`: Google Play prohibits asking for a direct Doze/App Standby exemption unless the app's core function is adversely affected, and `setAlarmClock()` already leaves Doze on its own. Instead, Settings has a "Reminders not arriving?" screen that names the phone's maker (`Build.MANUFACTURER`), explains the maker's background-kill setting, links to the matching page on dontkillmyapp.com and opens the app's system settings page. That site ranks Huawei, Xiaomi, OnePlus and Samsung as the most aggressive at killing background apps, and Pixel/Android One as the least. Testers on those brands are asked during onboarding to set Azu's battery use to "Unrestricted".

**Rescheduling after reboot, update, time changes and force stop.**
- **Reboot:** Android cancels all alarms when the device shuts down. The `BOOT_COMPLETED` receiver re-arms the window from the JSON mirror in `filesDir` (§8.1), without starting the Rust/SQLite stack. It works only if the user has opened the app at least once since install, which onboarding guarantees.
- **Before the first unlock after a reboot:** Phase 1 does not handle `LOCKED_BOOT_COMPLETED` (the mirror lives in credential-protected storage), so an alarm due between a reboot and the first unlock is missed and shown in the "missed" summary. This is a known Phase 1 limit; device-protected storage for the mirror can lift it later.
- **App update:** the `MY_PACKAGE_REPLACED` receiver re-arms the window. **Unverified:** whether Android keeps pending alarms across an app update; re-arming is idempotent (one `PendingIntent` request code per fire time, replaced, never duplicated), so it is safe either way.
- **Time zone and clock changes:** `TIMEZONE_CHANGED` and `TIME_SET` re-arm the window; the occurrence keys in §8.1 stop duplicates.
- **Every app start** rebuilds the window too, so any missed re-arm heals the next time the app opens.
- **Force stop:** **Unverified from official docs this round,** but widely reported: a force stop (by the user or by some makers' "cleaners") cancels the app's alarms and blocks its receivers until the user opens the app again. Firings that passed meanwhile appear once in the "missed" summary (§8.1).

**Snooze.** The Kotlin plugin handles *Snooze* by itself: it re-arms the firing for `snoozeMinutes` later, updates the JSON mirror, and appends the event to a small pending-events file that the app applies to `reminder_firings` on next start **[v1.5.1 CHANGED]** and before every window rebuild (see "One writer for the mirror" above). A "Mark done" action on the notification needs a database write outside the app and comes after Phase 1.

**[v1.5 NEW] Build targets and Play build rules (checked 9 December 2026).** These apply from the first build, because sideloaded builds are not checked by Play and a mismatch would only surface at the first upload.
- **`targetSdk 36` (Android 16).** Since 31 August 2026, new apps and app updates on Google Play must target API 36.
- **[v1.5.2 CHANGED] `minSdk 29` (Android 10).** Decided by the owner on 9 December 2026 (§11.1, Decisions); was `minSdk 26` (Android 8.0), left open. Tauri v2's floor is 24, so this is well inside it. Below API 31 there is no exact-alarm special access (it is granted at install on Android 12 and not needed before), so the test matrix includes an Android 10 emulator, the oldest supported version. *Why:* dropping Android 8 and 9 removes the oldest WebView and background-limit behaviour from the test matrix at almost no cost in testers.
- **16 KB page size.** Apps targeting Android 15+ that ship native code must have 16 KB-aligned `.so` files, and from 1 February 2027 Play blocks updates that do not. Azu's Rust library is native code: build with NDK r28 or newer (aligned by default) and add a CI check (`zipalign -c -P 16 -v 4` on the APK and the ELF `LOAD` alignment check on `libazu*.so`).
- **Edge-to-edge.** Apps targeting Android 15+ draw behind the status and navigation bars. The WebView layout uses the safe-area insets (`env(safe-area-inset-*)` or insets passed from the Kotlin side); checked in the M0 spike.
- **Package name and signing key.** Choose the final `applicationId` before the first tester build; it can never change once published. **[v1.5.2 CHANGED] Decided: `com.azulul.azu`**, chosen 9 December 2026 (§11.1, Decisions; was open). **Changed 25 December 2026: the Google Play build is `com.azublaze.questline` and Google makes its signing key; only the GitHub betas keep `com.azulul.azu`. The rest of this point about sharing one key no longer applies, see [GOOGLE_PLAY.md](GOOGLE_PLAY.md).** Use it in `tauri.conf.json` (`identifier`) and the Android `applicationId` from the M0 spike on. Register the package name and the signing key's SHA-256 fingerprint for Android developer verification as soon as the key exists, and when the app is first uploaded to Play, enrol in Play App Signing **with this same key** (Play Console lets an app use its own existing key). Then a tester who sideloaded can move to the Play build by updating, not uninstalling, and keeps their data.

**How testers get the app.** **[v1.4.1 CHANGED]** The owner decided that Phase 1 testing uses a **sideloaded APK** (§11.1, Decisions). Play testing tracks are kept below for the release path.
- **Phase 1: sideloaded APK.** Build a release-signed APK (R8 on, `allowBackup="false"`) and share it directly; on the owner's own phone, `adb install` during development. Rules that follow from sideloading:
  - **Keep the signing key safe and use the same key for every build.** An update installs over the old version only if it is signed with the same key; a different key means uninstalling, which deletes the tester's data (export a `.azubackup` first). **[v1.5 CHANGED]** Use the same key for Play App Signing (build rules above). Keep the keystore and its passwords out of the repository (`.gitignore` covers `*.jks`, `*.keystore` and `key.properties`) and keep an offline copy: a lost key means no tester can ever update.
  - **No automatic updates.** Testers install each new APK by hand. Show the app version in Settings so tester reports name the build.
  - **Testers allow "Install unknown apps"** for the app they open the APK with (browser, file manager or messenger).
  - **Android developer verification.** It went live on 30 September 2026 for certified devices in Brazil, Indonesia, Singapore and Thailand, and Google plans to expand it worldwide in 2027. Testers there (and everyone once it goes worldwide) can only install an APK from an unregistered developer through the "advanced flow" (a one-time setup with a waiting period), unless the developer registers for **limited distribution**, which needs no identity verification but caps the number of devices. Register for limited distribution before the 30-day test if any tester is affected. **Unverified:** the device cap (Google's guide was read as 50 devices, one search summary said 20), and whether `adb install` stays exempt.
  - **Play policy is not exercised by a sideloaded build.** The exact-alarm and full-screen-intent declarations above are first checked at the first Play upload (the closed test below), so do that upload early enough to change the alarm design if Play objects.
- **Before public release: a Google Play closed test (still required).** The owner publishes from a **personal** developer account. Personal accounts created after 13 November 2023 must run a closed test with **at least 12 testers opted in for 14 continuous days** before they can apply for production access. The sideloaded Phase 1 test does **not** count toward this, so a closed test has to run before the Phase 5 public release (aim for 15 or more testers to allow for drop-outs). It can start any time after Phase 1 and run alongside Phases 2 to 4. **Unverified:** whether the owner's account was created before 13 November 2023, in which case the rule does not apply; check in Play Console.
- **Internal testing** (up to 100 testers by email, builds available within minutes, automatic updates from the Play Store) is an option for quick checks of Play-installed builds. One person cannot be in the internal test and a closed test of the same app at once.

**Test matrix for Phase 1.** Emulators for Android **[v1.5]** 10 **[v1.5.2]** (the minimum), 13, 14, 15, 16 and 17, plus at least one Samsung and one Xiaomi phone, covering: permission denied and granted mid-way, reboot with alarms pending, app update with alarms pending, time-zone change, Doze (`adb shell dumpsys deviceidle force-idle`), and do-not-disturb with alarms allowed. **Unverified:** whether an Alarm on the `task_alarms` channel with `CATEGORY_ALARM` rings through do-not-disturb on every maker's phone; test it on real devices.

**Sources (read 9 December 2026).** Android: [Schedule alarms](https://developer.android.com/training/scheduling/alarms), [Android 14: exact alarms denied by default](https://developer.android.com/about/versions/14/changes/schedule-exact-alarms), [Doze and App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby), [Developer verification](https://developer.android.com/developer-verification/guides). Google Play: [Permissions and APIs that access sensitive information](https://support.google.com/googleplay/android-developer/answer/9888170), [Foreground service and full-screen intent requirements](https://support.google.com/googleplay/android-developer/answer/13392821), [Set up an open, closed or internal test](https://support.google.com/googleplay/android-developer/answer/9845334), [App testing requirements for new personal developer accounts](https://support.google.com/googleplay/android-developer/answer/14151465). Makers: [dontkillmyapp.com](https://dontkillmyapp.com).

### 8.2 Personal AI Assistant (Capability-Scoped Agent)
- **How the Assistant Uses the App Safely:**
  - The AI assistant **never** accesses SQLite or the file vault directly. It interacts strictly through `AssistantToolRegistry`—a narrow, Zod/schema-validated set of tools wrapping the same `core` domain services (`listTodayTasks`, `searchEntities`, `createTask`, `addSubtask`, `createNote`, `scheduleReminder`, `getProjectProgress`).
  - **Invariant Enforcement:** Every AI-initiated write passes through the exact same hierarchical date bounds, timezone checks, and `SafeUrl` validation as user UI actions—returning structured errors to the assistant if a date exceeds a project's range.
  - **[v1.1 CHANGED] Human-in-the-Loop Confirmation:** Read tools run directly. **All writes are proposed, not executed**: the assistant returns a list of proposed changes that the user approves in one tap ("Create 3 tasks, add 1 reminder? Apply / Edit / Discard"). Destructive actions (deletes, parent-range clamping, bulk rescheduling) are additionally shown as a diff. *Why:* v1.0 let "low-risk drafts" execute directly, but prompt injection mostly abuses exactly those low-risk writes (e.g. creating a task or attachment containing an attacker's link). Every assistant write is also tagged `origin = 'assistant'` in the changelog and can be undone as a batch.
  - **Prompt-Injection Defense:** Task descriptions, markdown notes, and attachment labels/URLs are treated as **untrusted data** inside delimited tool outputs—never concatenated as system instructions. **[v1.1 CHANGED]** Delimiting reduces but does not prevent injection, so the design relies on *capability* limits instead:
    - The assistant has **no tool that reaches the network** (no "fetch URL", no "send email"), so injected text has no channel to exfiltrate data through except the provider itself.
    - The assistant cannot create `link` attachments or reminders with `delivery='alarm'` without confirmation (covered by the rule above).
    - **Unattended runs** (workflows, §8.3) get a read-only tool set. A morning briefing can read and summarize; it cannot write.
    - Assistant output is rendered as plain text / safe Markdown with links shown as text, never auto-linked or auto-opened.
- **Model & Secret Security:**
  - Supports BYOK cloud LLM providers (Gemini / OpenAI / Anthropic) or local models (Ollama on Windows) via `LlmProviderPort`.
  - **[v1.1 NEW] Model choice.** Do not hard-code model IDs; they change several times a year. Each provider adapter has a default model ID in a config file plus a user-editable "model" field. Use a small, fast, cheap model tier as the default (briefings and task parsing do not need a frontier model), and offer the larger tier as an option for planning/review conversations. Prefer each provider's native structured tool-calling API over parsing JSON from text. For Ollama, document a minimum model that supports tool calling, and degrade to "read-only summary" if the local model cannot call tools reliably.
  - **[v1.1 NEW] Browser calls.** On Web, the app calls the provider directly from the page. Check each provider's CORS rules: Anthropic, for example, requires the `anthropic-dangerous-direct-browser-access: true` header for browser calls, which it allows for BYOK apps like this one. Add each provider's API origin to CSP `connect-src` explicitly.
  - **[v1.1 CHANGED] API key storage.**
    - **Windows:** Windows Credential Manager (DPAPI) via the Rust `keyring` crate.
    - **Android:** Android Keystore-backed encryption. Note that `EncryptedSharedPreferences` (Jetpack Security) is deprecated; encrypt with a Keystore AES-GCM key directly, or use a maintained Tauri secure-storage plugin after reviewing it.
    - **Web:** v1.0 said "`HttpOnly` proxy cookie". That needs a server (only a server can set an `HttpOnly` cookie), which contradicts §1.5. Replace it with the user's choice of:
      1. **Session only (default):** key kept in worker memory, asked again each session.
      2. **Remember on this device:** key encrypted with AES-GCM under a key derived from a user passphrase (PBKDF2-SHA-256 with ≥ 600k iterations via WebCrypto, or Argon2id via WASM), or under a WebAuthn PRF-derived key where the browser supports it; ciphertext stored in IndexedDB.
      - State the residual risk plainly: on the Web, script running in the page (an XSS bug or a malicious extension) can use the key while it is unlocked. Strict CSP and no `innerHTML` are therefore the real protection, and users should be told to set a spending limit on BYOK keys.
  - **[v1.1 NEW] Privacy.** Before the first cloud call, show what is sent (task titles, notes, dates) and to which provider. A per-project "never send to AI" flag excludes a project's data from assistant context. Send only what the tool call needs (e.g. today's tasks, not the whole database).
  - **[v1.1 NEW] Cost and runaway limits.** Per-run token budget, max 5 tool steps per user turn, 30 s timeout, and a daily request cap (setting) for workflow-triggered runs.
  - Explicit request timeouts and `AbortSignal` cancellation, as in v1.0.

### 8.3 Event-Driven Workflow Engine (`WorkflowEngine`)
- **Domain Event Bus:** `ProjectService`, `TaskService`, and `ScheduleEngine` emit typed events (`task.created`, `task.completed`, `task.overdue`, `milestone.at_risk`, `daily.sweep_completed`).
  - **[v1.1 NEW] Events are emitted after commit**, never inside the transaction. A rolled-back write must not trigger a workflow.
  - **[v1.1 NEW] `milestone.at_risk` definition:** `progress < (elapsed days / total days) - 0.2` and fewer than 7 days to the milestone end. Evaluated once per day per milestone, so it cannot fire repeatedly.
  - **[v1.1 NEW] `task.overdue`** is evaluated by a daily sweep at `dayStartsAt`, once per task.
- **Rule Evaluation (Trigger → Condition → Action):**
  - Users can configure deterministic rules (e.g., *"Daily at 08:00, run AI morning briefing of Today's tasks and send a notification"* or *"When a Milestone is < 50% complete within 3 days of endDate, trigger an alarm/reminder"*).
  - **Loop & Spam Prevention:** Every workflow enforces `cooldownMinutes` (min 1), logs execution in `workflow_runs`, and caps automated assistant tool-call depth (e.g., max 5 steps per run, bounded timeout).
  - **[v1.1 NEW] Causation depth.** Every event carries `causationDepth`. A user action is depth 0; anything a workflow does produces events at depth + 1; events at depth ≥ 1 **do not trigger workflows at all**. *Why:* cooldown alone does not stop a `task.created → create_task_from_template` rule from creating one task per cooldown period forever.
  - **[v1.1 NEW] Exactly once per trigger.** `workflow_runs` has `UNIQUE (workflow_id, trigger_key)`, where the key is e.g. `schedule:2026-12-08` or `event:<eventId>`. With sync on, scheduled workflows run only on one device (the user picks a "primary device"), so a morning briefing is not generated on both phone and PC.
  - **[v1.1 NEW] Platform limits.** Scheduled workflows only run while the app (or its Android/Windows background component) is running. On the Web they run at the next app open ("catch-up", at most once per missed day).

---

## 9. Local Vault, Portable Save Files & Two-Way Cloud Sync

### 9.1 Sandboxed Attachment Vault (`VaultPort`)
> **[v1.8 CHANGED]** Not built. Files up to 10 MB are kept in the database (§6.6). The vault stays the plan for larger files.

- **Import Flow:**
  1. Boundary validation: enforce max file size (e.g., **25 MB** per file, **[v1.1 NEW]** plus a total vault quota shown in Settings), reject empty/corrupt streams, allowlist safe document/image/archive MIME types. **[v1.1 CHANGED]** Detect the type from the file's **magic bytes**, not from the extension or browser-reported MIME, and store the detected type.
  2. Compute `SHA-256` **while streaming** (no full-file buffering; on Web use a streaming hash in the worker since `crypto.subtle.digest` needs the whole buffer) and generate `vaultFileId = UUIDv7`. **[v1.1 NEW]** If a committed blob with the same `sha256` exists, reuse it (dedupe).
  3. **[v1.1 CHANGED] Two-phase write:** insert `vault_blobs(state='staged')`, write the file, `fsync`/close, then in one DB transaction mark it `committed` and insert the attachment row. On startup, staged rows older than 1 hour and files without a row are deleted. *Why:* v1.0 had no rule for a crash between "file written" and "row inserted", which leaves orphans or rows pointing to missing files.
  4. Store binary inside app-private sandboxed storage:
     - **Web:** Origin Private File System (`OPFS /azu-vault/<vaultFileId>`).
     - **Windows / Android (Tauri v2):** App private data directory (`$APPDATA/vault/<vaultFileId>` / Android `filesDir/vault/<vaultFileId>`) accessed **only** via Rust commands that validate `vaultFileId` is a strict UUID (preventing any `../` path traversal) **[v1.1]** and canonicalize the final path and check it is still inside the vault directory.
- **[v1.1 NEW] Opening and previewing files safely.** This is the largest gap in v1.0's vault design. A `blob:` URL created by the app has the **app's own origin**, so opening an uploaded `.html` or `.svg` file in a tab or iframe runs its scripts with full access to the app (database, API keys).
  - Images (PNG, JPEG, WebP, GIF) are shown with `<img>`. **SVG is shown only through `<img>`** (scripts do not run there), never inline, never in an iframe, never opened directly.
  - PDFs are rendered with a bundled PDF.js viewer, or in an `<iframe sandbox>` *without* `allow-scripts`/`allow-same-origin`.
  - Everything else (HTML, text, archives, office files) is **download-only**: served as `application/octet-stream` with a `download` filename on Web, and handed to the OS "open with" via the Tauri opener plugin on desktop/Android.
  - Archives are never extracted by the app.
- **Link Attachments:** Validated with `new URL(input)` requiring `protocol === 'https:' || protocol === 'http:'`—blocks `javascript:`, `data:`, and `file:` URI injection sinks. **[v1.1 NEW]** Also reject URLs with embedded credentials, show the full hostname (punycode-decoded with a warning for mixed scripts) before opening, open with `rel="noopener noreferrer"` on Web and through the opener plugin's URL scope on Tauri. `http:` links show a "not secure" badge.

### 9.2 Portable Local Save Files (`.azubackup` ZIP)
- Exports a versioned archive containing:
  - `manifest.json` (`formatVersion`, `schemaVersion`, `exportedAtUtc`, `appVersion`, `sha256` checksums)
  - **[v1.1 CHANGED]** `data/<table>.jsonl` (one JSON object per line per table). **[v1.5 NEW]** Device-local tables are **not exported**: `device_state` (this device's id and clock) and `reminder_firings` (§5). On a Replace restore the app keeps its own `device_id`, sets `last_hlc` to the newest HLC in the imported data if that is ahead, and rebuilds the reminder window. *Why:* restoring a backup onto a second phone would otherwise give two devices the same id, which breaks HLC ordering once sync exists (Phase 7). Prefer JSON over a raw SQLite snapshot: it is portable between schema versions, easy to validate row by row, and cannot carry malicious SQLite features (triggers, views, crafted pages) into the importer.
  - `vault/<vaultFileId>` blobs
- **[v1.1 NEW] Optional encryption.** "Protect with password" (on by default when exporting to cloud folders): the archive's contents are encrypted with AES-256-GCM under a key derived with Argon2id (or PBKDF2-SHA-256 ≥ 600k iterations where Argon2 is not available). The manifest's KDF parameters and salt are stored in clear; everything else is encrypted. *Why:* the backup is the entire database plus every file; unencrypted SHA-256 checksums detect corruption but not tampering.
- Import validates `manifest.json` schema, checks version compatibility, verifies blob checksums, and applies inside an atomic restore flow (backing up current DB before replacing). **[v1.1 NEW] Hostile-archive rules:**
  - Only accept the exact paths the format defines (`manifest.json`, `data/*.jsonl`, `vault/<uuid>`). Reject anything else, including `../`, absolute paths and symlinks (zip-slip).
  - Limit entry count, per-entry size and total uncompressed size, and stop if the compression ratio exceeds e.g. 100:1 (zip bomb).
  - Parse every row through the same domain constructors and invariants as UI input, then re-run all SQL `CHECK`s by inserting into a fresh database. Reject the whole import on any failure (with a report), never half-apply.
  - Recompute derived state (`user_stats`, FTS index) after import instead of trusting imported values.
- **[v1.1 NEW] Two import modes:** "Replace everything" (restore) and "Merge into current data" (uses the sync merge engine in §9.3, useful for moving from Web to Android before Drive sync exists). **[v1.2 CHANGED]** "Merge into current data" is for importing a **transfer** (a `.azubackup` made on another install). Restoring this install's own backup, including an auto-save snapshot (§10.4), uses "Replace everything" after the automatic pre-restore backup.
- **[v1.1 NEW] Scheduled local backups** on Windows/Android (keep last 7 daily + 4 weekly) and a periodic "you haven't exported in 30 days" prompt on Web (see §10.4 on browser storage eviction). **[v1.2 CHANGED]** On Web the prompt is stronger, and is replaced by automatic snapshots where an auto-save folder is set (§10.4, auto-save folder).
- **[v1.2 NEW] Readable export (JSON + CSV).** `.azubackup` stays the **full-fidelity transfer format**: it is the only format that can be imported, and the only one that carries vault blobs, HLCs and tombstones. Alongside it, "Export readable copy" writes a plain ZIP for viewing, sharing and moving data from a phone to a desktop by hand:
  - `azu-export.json`: one pretty-printed document with projects, milestones, tasks (with subtasks and occurrences), notes and attachment metadata, using display names and ISO dates instead of internal columns. Soft-deleted rows are left out.
  - `csv/<entity>.csv` (projects, milestones, tasks, occurrences, notes): UTF-8 with BOM so Excel opens it correctly, RFC 4180 quoting, and **spreadsheet-formula neutralisation** (a cell starting with `=`, `+`, `-`, `@`, tab or CR gets a leading `'`) so a task title cannot run as a formula when the file is opened.
  - Attachments are listed by name and size, not included, and the readable copy is never encrypted, so the export dialog says it is not a backup and is readable by anyone who gets the file.
  - It is a **one-off snapshot, not sync**: nothing reads it back, and it does not update when data changes. Ongoing transfer between devices is `.azubackup` import (Merge) or Drive sync (§9.3).

### 9.3 Phase 7 — Two-Way Cloud Sync (Google Drive) **[v1.4 CHANGED]** (was Phase 6 in v1.3, Phase 5 before that)

> **[v1.6 CHANGED]** For the closed beta, Drive sync is **deferred**. The beta transport is **QR + Wi-Fi** (§9.3.1, owner decision of 15 December 2026, [`docs/research/sync-options.md`](research/sync-options.md)). The op files, HLC, `MergeEngine`, conflict rules and "Connecting sync" screen below stay the protocol; only the transport changes. Drive returns later as a second transport.

> **[v1.7 NEW]** As built (17 December 2026), where it differs from or narrows the text below:
>
> - Every cloud backend sits behind one port: a store of opaque blobs (`crates/azu-cloud`, [`docs/research/byo-backend.md`](research/byo-backend.md) §2). Drive keeps one file per blob, named `azu1.<profileId>.<deviceId>.<kind>.<seq>`.
> - There is no separate sync passphrase. A random per-profile **data key** encrypts every blob. It is wrapped under the **sync key** (below) and stored as a `keyslot` blob.
> - **Folders.** Each profile's files live in a folder in `appDataFolder` named after its username and tagged with its `profileId`. A device that has the same username under another `profileId` finds the folder by name and takes that `profileId` when it joins (the account list as it was is kept as `accounts.json.before-cloud-join`).
> - **Adding a device.** A device that already syncs shows an **Add a device** code after the profile password: 16 characters (80 bits), valid for 10 minutes. The data key sits in the store wrapped under it as an `invite` blob. The expiry is enforced by the app; the code's length is what resists offline guessing. The sync key still works as a fallback. A Wi-Fi profile import carries the data key, the storage account and, for a project, its public values inside the Noise channel, never a token. The receiver shows the provider, project and account and keeps them only after a yes. Each side's person allows the other device before anything of the profile is sent to it.
> - **One Google account per profile.** The profile stores Drive's stable user id (`permissionId`). Every Drive operation checks it, and a sign-in with another account is refused. Without a sign-in on this device, nothing is read from or sent to Drive.
> - **When data moves.** Downloads run on app open and on return to the foreground. Uploads run from "Sync with Drive", or 30 seconds after the last change with **Auto-sync** on (off by default). There is no polling.
> - Cursors and the outbox of numbered batches are local tables (migration 004), not `cursors/` files. Snapshots and compaction are not built yet.
> - Windows seals the refresh token with DPAPI (the same `Seal` as the Wi-Fi device key) instead of the `keyring` crate.
> - OAuth client ids are build-time configuration (`apps/desktop-mobile/src-tauri/google-oauth.env.example`). A build without them hides Drive sync.

> **[v1.8 NEW]** Own storage and two keys (23 December 2026). Setup guide: [`BYO_STORAGE.md`](BYO_STORAGE.md). Windows and Android only.
>
> - **Three stores, one in use.** Google Drive, or the person's own **Supabase** (email one-time code) or **Firebase** (email and password) project, under **Settings → Developer options**. Each profile saves exactly one remote record, so two active remotes cannot be represented. Records from older builds have no provider and read as Drive. All HTTP, tokens and crypto are in Rust; only public project values reach the webview; `sb_secret_`/`service_role` keys are refused.
> - **Self-test.** After a project sign-in the app writes a test row and profile, reads them back, then tries to read, add and delete signed out, and to read and add under another account. If any of that works, sync is not enabled.
> - **Moving.** Sign in and self-test the new store, merge what the old one has, upload a full copy, then switch in one atomic save. A failure before the switch leaves the old store in use. A marker in the old store tells updated builds where the profile went. Old data is never deleted.
> - **Recovery key** resets the app password and opens backups. It has nothing to do with online storage.
> - **Sync key** (`SU-` and five groups of five, 125 bits): one per profile, the same for every device and store. It only wraps the data key, so changing it needs the profile password, not the old key, and other devices do nothing. The new slot is saved as pending, uploaded, read back, and only then are older slots deleted. Two changes at once have one winner (the higher slot generation is written once; `put` never overwrites) and the loser is told. Linked devices keep the data key sealed by DPAPI or the Android Keystore.
> - **Existing Drive copies** still open with the old recovery key until a linked device makes a sync key; sync keeps working meanwhile.
> - **Exposed key** is a separate action: new data key, wipe, upload again; other devices reconnect.
> - **Delete online data** (beta 22). Google Drive only, under **More** once sync is set up. It asks for the word DELETE and, on a locked profile, the profile password; Rust checks both again. It deletes every file tagged with this profile, key slots first so that no other device can join meanwhile, then disconnects. What is on the device stays. Another linked device finds its key slot gone at its next check, stops with a message, and uploads nothing. Data in a Supabase or Firebase project belongs to the person: the app only says that they manage and delete it there.
>
- **Transport:** Google Drive **`appDataFolder` (scope `drive.appdata`)**. **[v1.1 CHANGED]** For a user-visible folder, use scope `drive.file` (access only to files the app created or the user picked). **Never request the full `drive` scope**: it is a restricted scope that requires a paid third-party security assessment for public apps.
- **[v1.1 CHANGED] Sync protocol on a dumb file store.** Google Drive has no transactions or compare-and-swap across files, so v1.1 avoids shared mutable files:
  - Each device writes only **its own** append-only files: `ops/<deviceId>/<seqStart>-<seqEnd>.jsonl.enc`, containing its `sync_changelog` rows (entity, changed fields, HLC, device id).
  - Each device reads other devices' new files, applies them through the `MergeEngine`, and records how far it has read in a small `cursors/<deviceId>.json` (only that device writes it).
  - Periodically a device writes a compacted `snapshots/<deviceId>-<hlc>.jsonl.enc`, so a new device does not need to replay the whole history. Op files older than the oldest device cursor are deleted.
  - Vault blobs are uploaded once, content-addressed by `sha256` (`blobs/<sha256>.enc`), so duplicates are not uploaded twice.
  - *Why:* with one writer per file there are no write-write races on Drive, and no locking is needed.
- **[v1.1 NEW] End-to-end encryption (recommended default).** All files uploaded to Drive are encrypted with a random data key; the data key is wrapped with a key derived from a sync passphrase (Argon2id). Google, and anyone with access to the Google account, sees only ciphertext. Losing the passphrase means the cloud copy cannot be read, so the UI must say so and offer a printable recovery key.
- **[v1.2 NEW] Connecting sync (first connect and later connects).** Nothing is uploaded to Drive and nothing local is overwritten until the user has chosen what happens on this screen. *Why:* a device that has been used offline for months and a Drive folder filled by another device can both hold the "real" data, and only the user knows which.
  1. After sign-in (and after the sync passphrase is entered, if the Drive folder is already encrypted), the app reads the latest snapshot and op files **without applying them** and shows a consent screen with **record counts on each side** (projects, tasks, notes, attachments, and the date of the newest change on each side).
  2. **Both sides have data:** three choices.
     - **Merge** (recommended): apply Drive's data through the `MergeEngine` (§9.3 conflict rules, Conflict Inbox for invariant violations), then upload local data.
     - **Use Drive:** first write an automatic local backup (`.azubackup`, kept like a pre-restore backup), then replace local data with Drive's. Local data is not uploaded.
     - **Upload local:** replace the Drive copy with this device's data: write a new snapshot, and retire the other devices' op files and cursors so their next sync goes through this same screen. Shown with a warning and the counts that will be removed from Drive.
  3. **Local only (Drive empty):** one confirm, "Upload N items to Drive", or "Not now". **Drive only (local empty):** download and apply with no extra question, since nothing local can be lost.
  4. **Choosing "Not now"** leaves the account connected but sync paused; nothing moves in either direction. **Settings → Sync → "Upload local data to Drive"** opens the same screen later, for a user who connected on a fresh device first and wants to add an older install afterwards.
  5. **Changelog on connect.** Rows in `sync_changelog` with `synced_at_utc IS NULL` that were written **before** the first connect are not pushed automatically. "Merge" and "Upload local" upload them as part of the chosen action (Upload local as a fresh snapshot rather than replaying the rows); "Use Drive" marks them superseded after the local backup is written. Only after the user's choice does normal sync start uploading new changes.
- **Token Storage:**
  - **Web:** **[v1.1 CHANGED]** v1.0 used `HttpOnly` cookies via an OAuth relay, which is a server. Use Google Identity Services' **token model** (browser-only, short-lived access token, no refresh token), keep the token in worker memory only, and re-request silently when it expires. Long-lived refresh tokens on Web would require a backend and are out of scope.
  - **Android:** **[v1.6 CHANGED]** Google's Android `AuthorizationClient` (Google Play services) for the `drive.appdata` scope, called from the Kotlin plugin. It shows the phone's own account picker and returns a short-lived access token; when the token expires the app asks again silently. No refresh token is stored on the phone, so no Keystore key is needed for Drive. The OAuth client is an Android client registered with `com.azulul.azu` and the signing key's SHA-1 (one client for the debug key, one for the release or Play signing key). *Why:* v1.0 planned the system browser / Custom Tabs with PKCE; Google now blocks custom URI scheme redirects for Android clients and has deprecated loopback redirects for them. Owner decision, 15 December 2026.
  - **Windows:** OAuth via the system browser with PKCE and a loopback redirect; refresh token in Windows Credential Manager / DPAPI via the Rust `keyring` crate.
- **Conflict Resolution Strategy:**
  - **[v1.1 CHANGED] Field-level Last-Write-Wins ordered by HLC**, not entity-level LWW by `updatedAtUtc`. *Why:* (1) a device whose clock is 10 minutes fast would win every conflict for 10 minutes and can make other devices' newer edits disappear; an HLC never goes backwards and breaks ties by device id. (2) With entity-level LWW, renaming a task on the phone and completing it on the PC loses one of the two edits; field-level LWW keeps both.
    - The HLC is updated on every local write and on every remote op received (`max(local, remote, now)`), and stored in `device_state.last_hlc` so it survives restarts.
    - Remote ops with an HLC more than e.g. 24 h ahead of local wall time are still applied, but the device shows a "check your clock" warning.
  - **Occurrences and XP:** union merge by unique key (`task_id, occurrence_date` and `source_key`), **with tombstones** (`deleted_at_utc` / `revoked`) taking part in LWW. *Why:* in v1.0, completions had no tombstone, so a plain union would bring back a habit check that the user had removed on another device.
  - **Deletes vs edits:** a delete with a higher HLC wins over earlier edits. An edit with a higher HLC than the delete *does not* resurrect the row automatically; it marks the row as "edited after delete" in the conflict inbox. This prevents "I deleted the project on my phone but it came back".
  - **Ordering lists:** `sort_key` uses fractional indexing (string keys between neighbours), so two devices reordering different items both survive without renumbering every row.
  - **Long text (notes, descriptions):** LWW would drop one side's text. If both sides changed the same note since the last sync, keep the winner and save the loser as a "conflicted copy" note linked to it. (A CRDT such as Yjs can replace this later if real-time co-editing is ever needed; it is not worth the complexity for a single user.)
  - **[v1.1 CHANGED] Invariants after merge.** Merging can produce states that no single device created (phone shrinks a milestone, PC adds a task near its old end date). The `MergeEngine` applies remote ops *without* rejecting them, then runs `findOutOfBoundsChildren` on every touched parent and puts violations into a **Conflict Inbox** the user resolves (clamp / move / widen parent). Rejecting a remote op instead would make devices diverge permanently.
  - **Tombstone retention:** a tombstone may be purged only after every device cursor has passed it (§6.5.4). A device that has not synced for 90 days is treated as retired and must do a full re-sync from the snapshot. **[v1.2 NEW]** Edits made on that device which were never uploaded are **not** discarded by the re-sync: the device first writes an automatic local backup, then goes through the "Connecting sync" screen above with the default set to **Merge**, so the unsynced edits are merged as current changes (with fresh HLCs) rather than replayed as stale ops. Deletes that happened elsewhere and were purged while the device was away can come back this way; such rows are flagged in the Conflict Inbox as "restored from an old device" instead of reappearing silently.
  - Bounded exponential backoff with jitter (`maxRetries = 5`, `timeoutMs = 15000`, `AbortSignal` support). **[v1.1 NEW]** Respect Drive's `429`/`403 rateLimitExceeded` and `Retry-After`; batch uploads (one op file per sync, not per change); sync on app open, after 30 s of idle following a change, and on a manual "Sync now".

### 9.3.1 **[v1.6 NEW]** Beta transport — QR + Wi-Fi (direct LAN)
No Google, email, phone or internet. Two devices on the same Wi-Fi connect directly. The web build has no Wi-Fi sync (browsers cannot open direct connections) and keeps file backup only.

- **Who may sync.** Only **password-locked** profiles that have a saved **recovery key**. Each device asks its own profile password before it shows or scans a QR. *Why:* a QR on screen is an open door for a minute; the password proves the person at the device owns the profile.
- **Profile identity.** Each profile has a `profileId`: 128 random bits, made when the profile is created, stored in the accounts registry (version 2; older registries get a random one on first load). **Same profile = same `profileId` and same username.** Passwords are per device and never synced, so they are not part of the match. Rules (`matchProfile` in `core`):
  - same `profileId` and username → normal sync;
  - unknown `profileId` and username → import allowed;
  - same username, different `profileId` → refused: "A similar profile already exists on this device";
  - same `profileId`, different username → refused (registries disagree).
- **Device keys.** Each device has a long-term X25519 static key pair, made on first sync use. The private key lives in platform secret storage (Windows Credential Manager / DPAPI, Android Keystore-wrapped), never in the webview or SQLite. The public key's fingerprint is shown in Settings → Sync.
- **QR contents.** `azu-sync:1` + the showing device's **LAN address and port**, a **one-time code** (256 random bits, used directly as the Noise PSK, valid for one connection and at most 5 minutes) and its **static public key**. No profile data, password or recovery key is in the QR.
- **Handshake.** **Noise `XXpsk3`** (`Noise_XXpsk3_25519_ChaChaPoly_BLAKE2s`, Rust `snow` crate) with the one-time code as the pre-shared key. The scanner also checks that the responder's static key equals the one in the QR. *Why:* the PSK means only someone who saw the QR can finish the handshake; checking the key stops a device on the same Wi-Fi from answering in its place. A PAKE was considered; Noise with a 256-bit PSK gives the same guarantee with one well-reviewed library. After the handshake every frame is encrypted and authenticated; frames are length-prefixed and capped (16 MiB).
- **Approval.** A photo of the QR must not be enough to get a profile or a key, so the device that is already set up always asks its person first, naming the other device and showing its fingerprint (the other device shows the same one). This holds whichever side showed the code, and a scan never sends by itself. Until the yes, only the `Hello` has left (`profileId`, username, device name).
  - New device: **Send profile**. Protects the whole profile, its history and the sync key.
  - Same profile, showing side: **Allow**, before even the record counts go. A `profileId` is not a secret, so matching it does not prove the peer is the owner's device.
  - Same profile, scanning side: the consent screen choice. It also guards replacing data.
  - Online storage link: **Share online storage**. Protects the sync key, which outlives this session.
- **Copy frames.** When both builds say `copyReceipt`, the receiver sends `ready` before a whole-profile copy (its person may still be typing a password, longer than the 30 s frame timeout) and `saved` or `not saved` after it, so the sender never reports success for a copy that was lost.
- **Online storage link.** Sign-ins are never copied; the new device signs in to the same storage account itself. A new device gets the link with its import. Between two devices with the same profile, when both builds say `linkShare` and exactly one is `linked`, that one asks **Also let <device> use your online storage?** after the sync and sends the link or a refusal. An existing link is never replaced. Older builds send none of these capabilities and get none of these frames.
- **Every screen** says what is happening, which device to act on next and what to do there. Both devices end on what moved (tasks, habits, projects, notes) or why nothing did.
- **Session.** After the handshake both sides send a `Hello` (`profileId`, username, device name); `matchProfile` decides. Record counts follow for the consent screen. Then the §9.3 flow runs unchanged: counts → "Connecting sync" consent screen (**Merge** / **Use other device** / **Keep this device**; `consentPlan` in `core`) → op files or a full snapshot exchanged in both directions → `MergeEngine` (`mergeOps`) applies them. The Conflict Inbox and the automatic local backup before "Use other device" are the same as for Drive.
- **Beta data exchange.** "Merge" sends every synced row both ways and applies it with the storage merge (`applyRemoteChanges`: **last writer wins per field** by HLC, untrusted-input checks, one transaction per batch). Each column's clock lives in `field_clocks` (migration 003; a missing entry means the row's `hlc`), and every change carries its row's field clocks, so two devices that edit different fields of one task both keep their edit. A field clock newer than its row is refused. Columns tied by a `CHECK` (a reminder's trigger and its time) can disagree once mixed; that row then follows its newer side whole. Sending everything avoids per-peer cursors and is safe to repeat. "Use other device", "Keep this device" and imports move a whole `.azubackup` copy (Rust only, never through the webview) and restore it with the usual automatic pre-restore copy. Once the showing side has allowed the peer, the scanning side's person decides and the other device follows. Attachments are not counted or sent: none exist yet (Phase 5); the vault joins sync when it ships.
- **Import existing profile** (onboarding). The new device scans the QR from the device that has the profile, receives a **full snapshot**, creates the profile with the **same `profileId` and username**, and the user **sets a new password** and saves a new recovery key there.
- **Recovery key.** Shown once and must be saved before sync turns on. 25 characters (125 bits) in five groups, from an alphabet without look-alikes; only its Argon2id hash is stored, and wrong guesses share the password's lockout counter. It resets a forgotten profile password on that device and unlocks encrypted backups. It does not open online data (that is the sync key, §9.3).
- **Encrypted backups.** A password-locked profile has one random 256-bit **backup key**, wrapped (XChaCha20-Poly1305 under an Argon2id key) once by the password and once by the recovery key; the registry keeps both wraps, the open session holds the key in memory only. "Export backup" and the daily folder backup write `AZUBK1\n` + header (key id, both wraps) + the `.azubackup` encrypted with the header as AAD. Restoring a backup of the same profile needs nothing more; any other locked backup asks for the password or recovery key it was made with (kept in Rust for 5 minutes, never in the webview). Changing the password, or resetting it with the recovery key, rewraps the same key, so older backups still open. Profiles without a password, and Wi-Fi copies (already inside the Noise channel), stay plain. The web build cannot open locked backups and says so.
- **Limits and resilience.** Listener only while the QR screen is open, on the LAN interface, closed after one session or 5 minutes. Connect timeout 5 s, idle timeout 30 s per frame, at most 3 connection retries with backoff and jitter. A cut-off session applies nothing it has not fully received and verified; because `mergeOps` is idempotent, the next attempt starts over safely.
- **Platform edges.** Windows: the first listen triggers the firewall prompt for private networks; if blocked, the scanner shows "Allow Questline on private networks" instead of timing out silently. Android: camera QR scan (CameraX + ML Kit's bundled, offline model, in the Kotlin plugin; `CAMERA` asked at first scan, camera optional in the manifest) and the device key sealed by an AES-GCM key that never leaves the Android Keystore. LAN sockets need only `INTERNET` while `targetSdk` is 36; the local-network permission of newer Android versions must be added when `targetSdk` moves up.
- **Who scans.** Windows has no camera scanner: **a PC always shows the QR and a phone scans it.** Who shows and who scans does not decide which way data moves. For "Import existing profile" on a PC, the new PC shows a QR and the device that has the profile scans it and sends the snapshot; on a phone, the new phone scans.
- **IPC.** Only narrow commands cross the bridge (start/stop showing a QR, connect with scanned text, answer the consent screen). The webview never gets sockets, keys or raw files.

---

## 10. Security & Resilience Guardrails (`AGENTS.md` Compliance)

1. **No Injection Sinks:**
   - 100% parameterized SQLite queries.
   - Zero `innerHTML` or `dangerouslySetInnerHTML`; Markdown notes rendered through a safe AST renderer with raw HTML disabled. **[v1.1 NEW]** The renderer also filters link and image URLs through `SafeUrl` (a Markdown link `[x](javascript:…)` bypasses an HTML-only filter) and **does not load remote images** by default (they leak your IP and reading activity to the image host); show a "load image" placeholder instead.
   - **[v1.1 CHANGED] Content-Security-Policy.** v1.0's policy would break the app: WebAssembly compilation (wa-sqlite) is blocked by `script-src 'self'` without `'wasm-unsafe-eval'`, the SQLite worker needs `worker-src`, and AI/Drive calls need `connect-src`. Proposed baseline:
     ```text
     default-src 'self';
     script-src 'self' 'wasm-unsafe-eval';
     worker-src 'self';
     style-src 'self';                      -- add a nonce/hash only if a UI library injects styles
     img-src 'self' blob: data:;
     connect-src 'self' https://www.googleapis.com https://oauth2.googleapis.com <configured AI provider origins>;
     frame-src 'self';                      -- PDF viewer only
     object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none';
     ```
     On Web, deliver it as an HTTP header from the static host (a `<meta>` tag cannot set `frame-ancestors`). In Tauri, set it in `tauri.conf.json` (`app.security.csp`); Tauri adds its own IPC origins. Add `Trusted Types` (`require-trusted-types-for 'script'`) once the dependency tree allows it, which makes accidental `innerHTML` a hard error.
   - **[v1.1 NEW] Supply chain.** Lockfile committed, `npm ci` in CI, `npm audit`/`cargo audit` (or `cargo deny`) as CI gates, Dependabot/Renovate, and no install scripts from new dependencies without review. Self-host all fonts and assets (no third-party CDNs), which also keeps the strict CSP simple.
2. **Tauri v2 Capability Manifest:**
   - Expose only narrow, schema-validated IPC commands (`db_exec`, `db_query`, `vault_put`, `vault_read`, `vault_delete`, `backup_export`, `backup_import`, `secret_get`, `secret_set`).
   - **[v1.1 CHANGED] Raw SQL over IPC.** `db_exec`/`db_query` take a SQL string from the webview, so "parameterized only" is a convention the Rust side cannot check: any script running in the webview can send any SQL. That is acceptable (the webview already owns the data) only if the Rust side also: disables `load_extension`, enables `SQLITE_DBCONFIG_DEFENSIVE`, installs an authorizer that denies `ATTACH`, `DETACH`, `VACUUM INTO` and PRAGMA writes, and rejects multi-statement strings. The stronger option is to replace raw SQL with named repository commands (e.g. `task_upsert`, `today_query`) generated from the `storage-sqlite` package; consider it once the schema is stable.
   - **[v1.5 NEW] Transactions across IPC calls.** `runInTransaction()` runs in TypeScript, but each statement is a separate IPC call, so the Rust side owns the transaction: one SQLite connection behind a lock; `tx_begin` returns a handle that every call inside the transaction must carry; calls without that handle wait for the lock (with a timeout); `tx_commit`/`tx_rollback` end it; a transaction idle for more than 5 seconds is rolled back and its handle rejected (AGENTS.md §4: bound everything). *Why:* without this, a reminder-window read or a second screen's write could run inside another flow's half-finished transaction.
   - **[v1.5.1 CHANGED] A second, read-only connection for reads.** The lock above guards the **write** connection only. `db_query` calls without a transaction handle run on a separate connection opened with `SQLITE_OPEN_READONLY` (WAL lets it read the last committed state while a write is open), with the same pragmas and authorizer. Reads inside a transaction carry the handle and use the write connection. *Why:* with one connection, the Today screen and every list waited behind any open write, for up to 5 seconds if a flow stalled; a reader that sees only committed data is also what the UI should show.
   - **[v1.5.1 NEW] No schema changes from the webview.** After start-up migrations (§5), the authorizer also denies `CREATE`, `DROP` and `ALTER` of tables, indexes, triggers and views on both connections. *Why:* the webview never needs DDL once migrations run in Rust, and denying it means a script injected into the webview cannot drop tables or add a trigger.
   - **[v1.1 CHANGED]** `secret_get` must not return arbitrary keys: secrets are named (`llm.anthropic`, `drive.refresh`), and only the Rust side uses the Drive refresh token (the webview gets short-lived access tokens). **[v1.6 CHANGED]** This applies to Windows; Android keeps no Drive refresh token (§9.3 Token Storage).
   - Disable arbitrary shell execution and broad filesystem scopes. **[v1.1 CHANGED]** Since the vault is reached only through the Rust vault commands, **do not enable the `fs` plugin at all.** Backup export/import goes through the dialog plugin's user-picked path, handed to a Rust command. **[v1.5.1 CHANGED]** That works on Windows only. On Android the system pickers return `content://` URIs, not file paths, so the **Kotlin plugin** owns file access there: it runs the pickers (`ACTION_CREATE_DOCUMENT`, `ACTION_OPEN_DOCUMENT`, and `ACTION_OPEN_DOCUMENT_TREE` for the backup folder, calling `takePersistableUriPermission` so the folder survives restarts), opens the chosen document through `ContentResolver`, and hands Rust a file descriptor (`ParcelFileDescriptor.detachFd()`) for that one read or write. Rust never receives a path or URI it could widen. If passing a descriptor proves awkward in Tauri, the fallback is that Kotlin copies between the document and a temporary file in the app's cache directory, which Rust then reads or writes. Proven in the M0 spike ([`PHASE1_PLAN.md`](PHASE1_PLAN.md)). *Why:* v1.5 assumed a path everywhere; Rust cannot open a `content://` URI, and the Tauri dialog plugin's Android folder-picker support is not confirmed.
   - **[v1.1 NEW]** Opener plugin scoped to `https:`/`http:` URLs and vault files only; updater plugin with signature verification (`tauri signer`) for Windows; Android release builds with R8 and `android:allowBackup="false"`. **[v1.5 CHANGED]** *Why:* Android auto-backup is end-to-end encrypted on Android 9+ when the phone has a screen lock, so encryption is not the reason. The reasons are that a restored database would clone `device_state.device_id` onto a new phone (§9.2) and arrive without the exact-alarm grant (§8.1.1), and that `.azubackup` gives the user a copy they control. Revisit with a backup rule that excludes `device_state` if users ask for automatic phone-to-phone restore.
3. **Resilience & Migrations:**
   - Migrations run sequentially in transactions with automatic pre-migration snapshot backup. **[v1.5.1 CHANGED]** On Android and Windows both run in Rust at start-up; the snapshot is a raw SQLite copy (§5, migration rules).
   - All async I/O (DB, Vault, future Drive HTTP) accepts an `AbortSignal` and enforces bounded timeouts.
   - **[v1.1 NEW]** A "Repair" command rebuilds FTS and `user_stats`, runs `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, and removes orphan vault files.
4. **[v1.1 NEW] Web storage specifics (OPFS + wa-sqlite).** **[v1.4 CHANGED]** Everything in this item (storage warnings, `storage.persist()`, the Safari Home Screen prompt, tab coordination and the auto-save folder) belongs to the bonus Web phase (Phase 8). None of it is built in the Android MVP, where the database lives in the app's private storage.
   - Run SQLite in a **dedicated Web Worker** with **`OPFSCoopSyncVFS`** (works in current Chrome, Edge, Firefox and Safari 16.4+, needs no SharedArrayBuffer/COOP/COEP headers and no Asyncify build). Use `IDBBatchAtomicVFS` as the fallback where OPFS sync access handles are unavailable (notably Safari private browsing).
   - **Multiple tabs:** elect one leader tab with the Web Locks API (`navigator.locks.request('azu-db', …)`); other tabs send queries to it over `BroadcastChannel`, and leadership moves when the tab closes. Alternatively show "Azu is open in another tab". Do not use a SharedWorker for the database (OPFS sync access handles are not available there).
   - **Eviction:** call `navigator.storage.persist()` and show the result. **Safari's tracking prevention can delete script-writable storage (including OPFS) for a site the user has not interacted with during 7 days of Safari use**, unless the site is added to the Home Screen as a web app (re-check WebKit's current storage policy before launch; it has changed between Safari versions). For a local-first app that is data loss, so on Safari the app strongly prompts "Add to Home Screen", and on all browsers shows "last backup: N days ago".
   - Check `navigator.storage.estimate()` before large vault imports and show quota in Settings.
   - **[v1.2 NEW] The Web app stays local-first.** There is still no Azu server (§1, principle 5). Browser storage is the working copy, and it is the **least durable** of the three installs (eviction, "clear site data", private windows, a reinstalled browser). So the Web app nags hardest about backups: "last backup: N days ago" is always visible in Settings and turns into a banner after 7 days without a backup (Windows/Android keep their own scheduled backups, §9.2), and the 30-day export prompt cannot be turned off, only snoozed, unless an auto-save folder is set.
   - **[v1.2 NEW] Optional auto-save folder.** Where the browser supports picking a folder (`window.showDirectoryPicker`, detected at runtime, not by browser name; today this is Chromium-based browsers, chiefly on desktop), Settings offers "Save backups to a folder automatically":
     - The user picks a folder once. The `FileSystemDirectoryHandle` is kept in IndexedDB (handles cannot be stored anywhere else and contain no secret), and the app checks `queryPermission({ mode: 'readwrite' })` on start. When the browser has dropped the permission, as it does after a restart, the app shows a one-click "Resume auto-save" button that calls `requestPermission` (it needs a user gesture), and the backup age banner applies until it is granted.
     - It saves **backup snapshots only**, never the live database: a complete `.azubackup` (§9.2, encrypted if the user set a backup password), written in the background a short debounce after changes stop (e.g. 2 minutes idle, at most every 10 minutes), plus on app close where the browser allows it. Each snapshot is written to a temporary name and renamed when complete, so a half-written file is never the newest. The folder keeps the same retention as scheduled backups (last 7 daily + 4 weekly). Nothing has to be saved by hand per change.
     - **Restore:** if browser data is lost, "Restore from folder" lists the snapshots in the picked folder and restores one with "Replace everything" (§9.2).
     - **Fallback:** Firefox, Safari and all iPhone/iPad browsers (which all use WebKit) do not offer folder picking, so they keep the normal export download and the reminders above. The option is hidden there, not shown disabled.
5. **[v1.1 NEW] App lock (optional).** PIN / biometric lock on Android and Windows Hello on Windows, gating the UI (not a substitute for OS disk encryption). Notification content can be set to "hidden on lock screen".
6. **[v1.1 NEW] Threat model summary.** In scope: malicious content inside user data (pasted links, imported backups, attachments, prompt injection via notes), XSS in the webview, stolen backup or cloud copy, a lost unlocked device (partially, via app lock). Out of scope: a compromised OS or malicious browser extension with full page access, and an attacker with the user's unlocked OS account.

---

## 11. Phased Implementation & Verification Plan

> **[v1.4 CHANGED] Roadmap order.** Android and Windows are the main platforms and Web is a bonus, so the roadmap now runs: **Phase 1 Android MVP** (§11.1), **Phase 2 Windows MVP**, then the foundation and full-app phases for the two native apps, and **Web last as a bonus (Phase 8)**. *Why:* reliable reminders and alarms need a native app (§8.1), and building Android first puts the riskiest platform work (§8.1.1) in front of real users from the start.
>
> **[v1.5 NEW] Build order.** [`docs/PHASE1_PLAN.md`](PHASE1_PLAN.md) breaks Phase 1 into milestones M0 to M8, each with a definition of done. **M0 is a go/no-go spike** that proves Tauri v2 on Android with the Kotlin alarm plugin, Rust SQLite and edge-to-edge layout on real phones before any feature work depends on them.
>
> **Mapping from v1.3.** v1.3 Phase 1 (Installable Web MVP) → Phase 1 Android MVP (the same eight feature areas plus reminders and alarms; its Web-only items move to Phase 8). Phase 2 (Windows MVP) is new. v1.3 Phase 2 → Phase 3. v1.3 Phase 3 → Phase 4. v1.3 Phase 4 ("`apps/web` full app") is split: its screens and features become Phase 5 "Full app on Android and Windows", and its Web-only adapters become Phase 8. v1.3 Phase 5 (Tauri + AI) is split: its Android and Windows platform work moves into Phases 1, 2 and 5, and the AI assistant and workflows become Phase 6. v1.3 Phase 6 (sync) → Phase 7. Nothing from Phase 1 is thrown away: Phases 2 to 5 extend the same `core`, `storage-sqlite`, `ui` and `desktop-mobile` packages.

| Phase | Deliverables | Verification Gate |
| :--- | :--- | :--- |
| **[v1.4 CHANGED] Phase 1: Android MVP** (was "Installable Web MVP") | The scope in §11.1: tasks, inbox, subtasks, weekday habits, Today with Overdue and "day starts at", flat projects with progress, XP/levels/forgiving streaks with anti-farming caps, quick-add text, `.azubackup` export and Replace import with the export reminder, delete with Undo, onboarding, **reminders (notifications) and alarms**. Thin `core` + `storage-sqlite` + `ui` slice with the full sync columns; Tauri v2 Android app on native SQLite behind the hardened IPC (§10.2); Kotlin plugin for channels, permissions, `AlarmManager`, receivers and the JSON mirror (§8.1.1). | Typecheck, lint, Vitest unit tests for the parts in scope (date validation, weekday recurrence, Today/Overdue with `dayStartsAt`, XP caps and revocation, streaks and freezes, quick-add parser, **reminder window expansion including DST gaps/overlaps and occurrence-key idempotency**), integration tests on real SQLite for the tables in scope, hostile-archive tests for import (§9.2), `cargo test` for the SQL authorizer and IPC validation, Kotlin tests for the receivers, snooze and the exact-alarm-denied fallback, the device test matrix in §8.1.1, and an accessibility pass (TalkBack, Accessibility Scanner). Then the success test in §11.1. |
| **[v1.4 NEW] Phase 2: Windows MVP** | The Phase 1 feature set on Windows from the same codebase: Tauri v2 Windows build (MSI/EXE with the signed updater, §10.2), reminders as **Windows scheduled toast notifications** (§8.1) so they fire with the app closed, Alarms as toasts that keep ringing with Stop/Snooze buttons, backup export/import through the dialog plugin, and scheduled local backups (§9.2). | The shared unit and integration suites, `cargo test`, and a smoke test on Windows 10 and 11: reminders with the app closed, after sleep and after a reboot, time-zone change, and do-not-disturb (Focus) with an alarm. **Unverified:** how a toast with the alarm scenario behaves today (looping sound, staying on screen), and whether an unpackaged MSI install needs an app user model ID / Start-menu shortcut for scheduled toasts. Check both before building this phase. |
| **Phase 3: Complete the core domain** **[v1.5 CHANGED]** (was "Monorepo & `packages/core`"; the monorepo, `core` and its Phase 1 slice already exist after Phase 1) | The rest of `packages/core`: milestones, attachments and their scope rules, notes, `TrashService` with restore/purge, effort weights, pinned timezones, the shrink/clamp/shift operations (§6.1), the full `DomainEvent` bus. **[v1.1]** + `Hlc` hardening, anti-farming and streak/freeze rules for the new entities. **[v1.5]** `WorkflowEngine` and `AssistantToolRegistry` moved to Phase 6, where they are used. | 100% Vitest coverage on invariants (boundary dates, shrinking parent conflicts, timezone DST/travel, attachment scopes, daily streaks/XP). **[v1.1]** + property-based tests (fast-check) for date containment, clamping and HLC ordering. |
| **Phase 4: Complete storage** **[v1.5 CHANGED]** (was "`packages/storage-sqlite`"; the package, migration runner and Phase 1 tables already exist) | Migrations for the Phase 3 entities, FTS5 search, the vault tables, `automation_workflows`, Merge import, encrypted backups, scheduled local backups. **[v1.1]** + composite FKs, trigger-maintained FTS, cascading soft delete/restore/purge, backup encryption, hostile-archive tests. | Integration tests running real SQLite queries, **[v1.1 CHANGED]** soft-delete subtree/restore/purge (instead of cascade deletes), FTS5 search, and rollback on invariant failure. Fuzz the backup importer with malformed archives. |
| **[v1.4 CHANGED] Phase 5: Full app on Android and Windows** (was v1.3 Phase 4 "`apps/web` full app", retargeted to the native apps) | All Today quick-filter chips, Project/Milestone/Task/Note flows, Search (`Ctrl+K` on Windows, a search field on Android), gamification visuals (rings, heatmap, timeline), attachments and the vault with safe file preview (§9.1), the Trash screen, readable export, encrypted backups, Merge import, app lock (§10.5), quick-add `#project` and `!alarm` tokens, global quick-add (§13.1), "Mark done" from a notification, and the first **public releases**: Google Play production and a Windows release. **[v1.4.1]** Play production needs the personal-account closed test (12+ testers, 14 continuous days, §8.1.1) to have passed first. | Component tests, typecheck (`tsc --noEmit`), lint, CSP verification in Tauri, E2E smoke tests on Android emulators and Windows, FTS5 availability test, accessibility check, performance budget (Today view < 100 ms from database ready on a mid-range Android device with 5k tasks), clean Play pre-launch report. |
| **[v1.4 CHANGED] Phase 6: AI Assistant & Workflows** (was the AI part of v1.3 Phase 5) | Personal AI Assistant (§8.2) with `AssistantToolRegistry` **[v1.5]** (moved from Phase 3) and API keys in Android Keystore / Windows Credential Manager, and `WorkflowEngine` **[v1.5]** (moved from Phase 3) with its UI (§8.3). | AI tool-sandbox and confirmation tests, prompt-injection test corpus (notes containing instructions must not cause writes), workflow cooldown, causation-depth loop and exactly-once tests. |
| **Phase 7: Two-Way Cloud Sync** **[v1.4 CHANGED]** (was Phase 6 in v1.3, Phase 5 before that) | Google Drive sync adapter, OAuth PKCE + secure token storage, offline queue, conflict resolution tests. **[v1.1]** + per-device op logs, snapshots, E2E encryption, Conflict Inbox, tombstone retention. Multi-device ringing setting (§8.1). | Simulated dual-client offline/online sync & conflict test suite. **[v1.1]** + clock-skew tests (one client ±1 h), randomized multi-device convergence test (N clients, random ops, random sync order → identical final state), un-complete/re-complete across devices. |
| **[v1.4 NEW] Phase 8: Web app (bonus)** (collects the Web-only work of v1.3 Phases 1 and 4) | `apps/web`: React + Vite PWA reusing `packages/ui`, `wa-sqlite` OPFS and OPFS vault adapters, keep-my-data prompt and Safari "Add to Home Screen" prompt, the one-open-tab guard and then Web Locks leader election, the backup age banner and auto-save folder (§10.4), Web Notification reminders with the foreground-only limit (§8.1), Web API-key and Drive token handling (§8.2, §9.3), CSP as an HTTP header, PWA install. | E2E on Chromium, Firefox **and WebKit** (Playwright), including a two-tab test and an FTS5 availability test; PWA installability check; axe accessibility check; CSP verification. |

> **[v1.1 NEW] Scope note.** **[v1.4 CHANGED]** (phase numbers and platforms updated) Phases 1–5 are a complete, useful product on Android and Windows. Consider shipping Phase 5 publicly before starting the AI assistant: real usage will show which gamification rules need tuning. Phase 1 goes to testers first, and its success test (§11.1) decides whether Phases 2 onward are worth building. Phase 8 (Web) is optional; it can start earlier only if it does not delay the native phases.

### 11.1 **[v1.4 CHANGED]** Phase 1 — Android MVP (was "Installable Web MVP" in v1.3)

The smallest version of Azu Manager that someone can use every day. **[v1.4 CHANGED]** It is an **Android app** built with Tauri v2 (`apps/desktop-mobile`, §2), with the database in native SQLite inside the app's private storage, and **[v1.4.1 CHANGED]** it reaches testers as a sideloaded APK (§8.1.1, Decisions below). It follows every rule in this spec for the features it includes; the rest of the spec is simply not built yet. Everything stays local-first: no server, no account, no analytics.

**In scope**
1. **Tasks:** a date with an optional time (`dated` horizon, §4.2), an **undated inbox** (`unscheduled` horizon), and **subtasks**. **[v1.5 CHANGED]** A single time such as "7am" is stored as a start time with no end time; v1.4 stored it as a 30-minute block. Multi-day `long_term` tasks are in scope too (they are what makes Overdue useful), entered from the task editor rather than quick-add.
2. **Recurring habits** on chosen weekdays, with a time (`recurring` + `intraday`; **[v1.5.1]** a start time with an optional end time) or without one (`recurring` + `flexible`). Done and skipped are recorded as `TaskOccurrence` rows.
3. **Today screen** (§7.1) with the **Overdue** group and a **"day starts at"** setting (§6.2). No quick-filter chips beyond what these need.
4. **Flat projects with a progress bar:** projects own tasks directly, with no milestones. Progress is the plain mean from §7.2 (effort weights are out, so every task weighs 1). The project's dates from §4.2 still apply; **[v1.5]** the end date is optional, so ongoing projects need none.
5. **Gamification core** (§7.2): XP, levels, **forgiving streaks with freezes**, no XP ever taken away for a missed day, and the **anti-farming caps from day one** (one award per `source_key`, subtask cap, no XP for back-fill, Daily Sweep needs at least 2 due habits, soft daily cap). Milestone XP waits for milestones.
6. **Quick-add text** such as "gym mon wed fri 7am": weekdays, times and dates parsed locally in `core` (§13.1), with a preview of what will be created before saving. **[v1.5.1]** Numeric dates follow the phone's locale order (§2).
7. **Backups:** `.azubackup` export and import with **"Replace everything" only** (§9.2, including the automatic pre-restore backup and the hostile-archive rules), saved to and opened from a place the user picks with Android's system file picker (**[v1.5.1 CHANGED]** run by the Kotlin plugin, §10.2; was the Tauri dialog plugin), and the **export reminder** ("last backup: N days ago", banner after 7 days, 30-day prompt). **[v1.4 CHANGED]** The browser keep-my-data prompt and the Safari "Add to Home Screen" prompt are Web-only and move to Phase 8. The export reminder stays: Android auto-backup is turned off for the database (§10.2), so an exported file is the only copy that survives a lost or reset phone. **[v1.5 NEW]** Onboarding offers "Pick a backup folder" (Android's folder picker, with a persisted permission). When one is set, the app writes a `.azubackup` there automatically when it starts on a new app version and at most once a day after changes, keeping the last 7. **[v1.5.1 CHANGED]** The new-version backup is written right after migrations succeed (was "before running migrations"); the safety copy before a migration is Rust's raw snapshot (§5), because the exporter cannot read the old schema. *Why:* testers install each APK by hand, and an update with the wrong key or an uninstall would otherwise wipe their data.
8. **Delete with an Undo toast** (§6.5.7) and a **30-second onboarding** that offers a few sample habits the user can keep or remove. **[v1.4 CHANGED]** The one-open-tab guard moves to Phase 8 (an Android app has one database owner). On phones from makers known to kill background apps, onboarding also shows the battery tip from §8.1.1. Since beta 22 the Drive step of onboarding also finishes the sync setup, and a new profile then gets a short **tour of Today**: one popup at a time, its arrow on the real part of the screen (`packages/ui/src/tour`). It can be skipped, comes once per profile, and never comes for a profile from before it.
9. **[v1.4 NEW] Reminders:** any task with a date or time, and any habit, can have reminders that post a **notification at the chosen time** (at start, N minutes before, at the due time, or at a custom time; §8.1.1), even when the app is closed. Snooze from the notification.
10. **[v1.4 NEW] Alarms:** a reminder can instead be an **Alarm** that rings like an alarm clock: alarm sound and vibration repeating until Stop or Snooze, over the lock screen where the user allows it, using exact timing when the user grants *Alarms & reminders*. Permissions are asked only when first needed, with the fallbacks in §8.1.1.

**[v1.4 NEW] Built for Android now.** The §5 connection setup (WAL, `foreign_keys`, `trusted_schema = OFF`), the Rust IPC hardening in §10.2 (authorizer, defensive mode, no `load_extension`, no `fs` plugin, named secrets only), `android:allowBackup="false"` and R8 in release builds, the Kotlin plugin with its receivers and the JSON mirror (§8.1), and the `reminders` and `reminder_firings` tables from §5 (now in scope).

**Out of Phase 1** (each stays in the spec for a later phase): the Windows app (Phase 2), the Web app (Phase 8), Drive sync, the AI assistant, workflows, attachments and the vault, notes, themes, readable export, encrypted backups, scheduled local backups, Merge import, milestones, search (FTS5 can be added by a later migration because it is a derived index), the Trash screen, effort weights, the heatmap, reminders on projects, "Mark done" from a notification, ringing before the first unlock after a reboot (§8.1.1), the multi-device ringing setting (no sync yet), and a public Play Store release.

**Kept for later, built now.** Every table in scope keeps its full sync columns from §5 (UUIDv7 `id`, `hlc`, `created_at_utc`/`updated_at_utc`, `deleted_at_utc`, `deleted_by_cascade_of`), `device_state` and `ClockPort` create and advance the HLC, and every write still adds its `sync_changelog` row in the same transaction. This is cheap now and means Phase 7 **[v1.4 CHANGED]** (was Phase 6) sync needs no data migration. The `MergeEngine` and everything else in §9.3 is **not** built in Phase 1. Deleted rows are soft-deleted as in §6.5; with no Trash screen, Undo is the only way to restore, and the purge job still removes them after 30 days. `reminder_firings` stays device-local, as §5 already says.

**Success test (decides whether to continue to Phase 2).** Give the MVP to **[v1.5 CHANGED] at least 10 testers** for 30 days (with 5, 40% would be 2 people and the result would mean little). **[v1.4.1 CHANGED]** Testers install a sideloaded APK (§8.1.1). This test does not satisfy Play's closed-test rule for personal developer accounts (at least 12 testers for 14 continuous days), so that closed test is still needed before the Phase 5 public release.
- **Continue** if **at least 40% of testers are still active in days 22 to 30**, where **[v1.5 CHANGED]** "active" means completing something (a task or a habit) on at least 3 of those 9 days, not just once.
- At **day 30**, ask each tester: *"How disappointed would you be if you could no longer use Azu Manager?"* (Very / Somewhat / Not disappointed). Read the answers alongside the 40% figure, especially what the "Very disappointed" testers say they use it for.
- **[v1.4 NEW]** Ask testers to report any reminder or alarm that came late or not at all, with their phone maker and Android version. These reports feed the maker notes in §8.1.1.
- **The app collects no data** (no analytics, no server, §1 principle 5), so these numbers come only from testers sharing them. **[v1.5 NEW]** Settings has a **"Share tester report"** button that builds plain text through the Android share sheet: app version, phone maker and Android version, the days in the last 30 on which something was completed, and each late (over 2 minutes, from `delivered_at_utc`) or missed reminder with its scheduled time. No task titles are included. The tester chooses whether and where to send it, and answers the day-30 question by message or form.

**[v1.4.1 CHANGED] Decisions for Phase 1** (were open questions in v1.4; decided by the owner on 8 December 2026).
1. **Azu is not presented as an alarm app on Google Play.** It offers an alarm-like reminder (the Alarm delivery in §8.1.1) on `SCHEDULE_EXACT_ALARM` with the user's grant and the fallbacks in §8.1.1. No `USE_EXACT_ALARM`, and no claim of alarm-app status in the full-screen-intent declaration.
2. **Publishing uses the owner's personal Google Play developer account.** Play's closed-test rule for personal accounts (at least 12 testers opted in for 14 continuous days before production access) therefore still applies before the Phase 5 public release (§8.1.1).
3. **Phase 1 testing uses a sideloaded APK**, not a Play testing track. §8.1.1 lists what follows: one signing key for every build, manual updates, "Install unknown apps", developer verification in the countries where it is live, and an early Play upload to check the alarm declarations.
4. **[v1.5.2 NEW] Android 10 or newer** (`minSdk 29`), decided by the owner on 9 December 2026 (§8.1.1, build rules).
5. **[v1.5.2 NEW] Package name `com.azulul.azu`**, chosen 9 December 2026 under the owner's `com.azulul.` prefix (§8.1.1, build rules). It can never change once published. Since 25 December 2026 this is the name of the GitHub betas only; on Google Play the app is `com.azublaze.questline`.

### 11.2 **[v1.5 NEW]** Phase 1 screens and visual design

*Why this section exists:* the spec defined data and rules in depth but never the screens, and in a Tauri app the difference between "feels native" and "feels like a web page" is decided by a short list of Android rules. These are part of Phase 1's definition of done.

**Navigation.** A bottom bar with three tabs, **Today**, **Habits** and **Projects**, and a raised centre **+** button that opens quick-add. The level and XP badge sits at the top right of Today and opens **Profile** (level, streak, freezes, backups, reminders help, tester report, about).

**Screens and their empty states.**
| Screen | Shows | Empty state |
| :--- | :--- | :--- |
| Today | Hero card (progress, XP today, streak), Overdue (collapsed), timed items in time order, Anytime, Done today (collapsed) | "Nothing due today" with a button to add a task or habit |
| Habits | Every habit with this week's dots and habit strength (§7.2); tap to edit days, time and reminders | The onboarding sample habits offer |
| Projects | Project cards with progress bars; open one for its task list | "Group tasks into a project" with one example |
| Inbox | Undated tasks, reachable from Today's header | "Capture now, plan later" |
| Task editor (bottom sheet) | Title, date and time, repeat days, project, subtasks, reminders and alarm | n/a |
| Quick-add (bottom sheet) | Text field with a live preview of what will be created (§11.1 item 6) | Example phrases |

**Design tokens, light and dark from day one.** One token file in `packages/ui` (colour roles, type scale, spacing on a 4 dp grid, corner radii, elevation, motion durations) with light and dark values, following the system theme. A theme picker and extra themes stay out of Phase 1, but building every screen on tokens now is what makes dark mode free. Text contrast meets WCAG AA (4.5:1) in both themes; XP, streak and progress never rely on colour alone.

**[v1.6 CHANGED] Neon is the only style.** The app has one look, Neon, in a dark and a light variant that follow the system theme (Settings can force either): cyan and magenta accents, cut corners, and two bundled fonts: Orbitron for headings, Oxanium for everything else (SIL OFL, `packages/ui/src/fonts`). The accent picker is removed, and accent colours are no longer a level unlock. *Why:* owner decision, 14 December 2026.

**[v1.7 CHANGED] The quest line (beta 9).** Where this block and the table above differ, this block is current. The mockups are in the [Questline app redesign](https://claude.ai/artifact/JzMv5XyPUvzQgsQk4X2jn1) canvas.
- **Signature.** Tasks are stops on a vertical line. Finishing one lights its node and its stretch of the line. The first open item of the day is the raised "Up next" row. Finished items stay where they were, so the list never jumps; there is no separate "Done today" group.
- **Navigation.** The bottom bar is Today, Habits, a raised **+**, Projects, Notes. **+** adds what the open tab lists. A lit shape slides to the chosen tab. Wide screens show the same bar as a sidebar, with the level at its foot. Every tab shows the level ring at the top right on phones; it opens the account menu.
- **Today.** A dial with one part per task, the level bar and today's XP. From 1100 px wide these move to a side panel with the activity heatmap. Inbox is a chip beside the filters.
- **Habits.** One tap on a card's large tick finishes today's habit. The week is a line of seven stops; a rest day is a small diamond, so it never looks missed.
- **Colour roles.** Cyan is progress and the main action, magenta is XP, level and **+**, gold (`--azu-gold`) is only for a finished day and for goals.
- **Motion.** XP rises from the tick that earned it and shows the real change in the total. Tabs slide from the side their button is on, screens come from the right, sheets from below, and each leaves the way it came in about 200 ms. A sheet can be pulled down by its head. The opening, a level-up and an unlock fly through a 3D world that each style draws its own way (`packages/ui/src/motion/`), and a ticked task sends a line to the next one. The world is drawn only during the flight; without a real GPU, or after two failed starts, a flat line is drawn instead, and with reduced motion everything stays still. Nothing loops while the app is idle, and nothing blurs what is behind it. Level-up and Daily Sweep are the only full-screen moments, last 2.6 seconds and never take input.
- *Why:* owner request, 23 December 2026: more engaging and easier to use on both platforms.

**[v1.8 CHANGED] Logs and project pages (beta 10).** Where this block and the ones above differ, this block is current. The mockups are in the same canvas.
- **Logs** replaces Notes in the bar. Diaries stand on a shelf as books in their own colour, with the days of this week that have a page. Notes are cards with a cut-off preview. **+** asks: note or diary.
- **Writing** shows formatted text, never Markdown signs. The tools are 48 px, above the keyboard on a phone and at the top on a wide screen.
- **A diary** is read page by page; a page turns around the spine in 380 ms (no turn with reduced motion). From 1100 px two pages lie open. The list button shows all pages as one scroll.
- **A project** has a cover (its picture, or a drawn landscape in its colour) and the tabs Overview, Tasks, Logs, Files, Links. The road shows the milestones as stops up to the goal. It is lit only as far as the stops are reached in order.
- **The board** has three columns. A card is dragged after a long press on touch, or with its menu, which does the same for keyboards and screen readers.
- **Habits** that rest today say "Not due today" in a quiet red (`--azu-soft-red`) and name the next day.
- **Dialogs** are drawn over the whole window, never inside a panel: a parent with a `clip-path` or `transform` would trap them.

**[v1.9 NEW] Logo (beta 13).** A Q whose tail is a trail of light ending in a star. `scripts/make-icons.mjs` holds its shapes and colours and writes every icon: Windows, Android (adaptive, themed, status bar), web, website, and the store pictures in `brand/`. Change the logo there and run `npm run icons`. At 32 px and below a heavier drawing is used. Since beta 25 the opening animation (`components/Intro.tsx`) shows the name over the style's 3D world instead of the logo.

**[v1.9 CHANGED] Tablets and the pen (beta 11).**
- **From 600 px, when at least 480 px high,** a slim rail stands on the left in place of the tab bar: **+**, the tabs, the level. From 1100 px it is the full sidebar. Phones keep the tab bar, except on their side from 840 px, where a lower rail fits better.
- The wide layout (sheets as dialogs, tools at the top) starts with the rail. Today has its side panel from 960 px, a diary its two pages from 1100 px. The three columns of the board fit an upright tablet.
- **The pen** button in the editor asks: keep my handwriting, or turn it into text. A sheet has pen, marker and eraser, four colours of the theme, three widths, lined, dotted or plain paper, and grows with the writing.
- A pen always writes. A finger scrolls, unless its button is on, so a resting hand leaves no marks. The eraser end and the side button of a pen erase.
- *Why:* owner request, 24 December 2026: Samsung tablets and iPads, with handwriting.

**Android rules inside the WebView.**
- Edge-to-edge with safe-area insets (§8.1.1 build rules); content never sits under the status or navigation bar.
- Touch targets at least 48 × 48 dp; the checkbox on a task row is the whole left edge of the row, not the 20 dp box.
- The system back gesture closes an open sheet or dialog first, then goes back a screen, then leaves the app from a top-level tab.
- The keyboard never covers the quick-add field or the editor's focused field (resize the WebView on IME insets).
- A short haptic tick on check-off; a brief celebration on Daily Sweep and level-up, replaced by a simple fade when the system's reduce-motion setting is on.
- Uses the bundled fonts (system fallback) and respects the user's font-size setting up to 200% without clipping.
- Cold start to an interactive Today screen under 2 seconds on a mid-range phone (measured in M8, [`PHASE1_PLAN.md`](PHASE1_PLAN.md)).

**[v2.0 CHANGED] Five styles.** Where this block and the ones above differ, this block is current. The first run asks for a style on its first page and Settings can change it; each has a light and a dark variant. The list is `packages/ui/src/looks.ts`.
- **Handheld.** A handheld console: Jersey 15 for headings, Atkinson Hyperlegible Next for text, hard edges, and a project drawn as a board with one square a day.
- **The Line.** A transit map: Overpass, petrol, and signal yellow that only ever means "now".
- **Squared Paper.** An exercise book: Grandstander and Andika, ink on a squared page, hatched bars.
- **Neon** (the default). Tilt Neon for headings, Atkinson Hyperlegible Next for text. Its dark variant is coal with blue and orange, no longer violet with cyan and magenta; the light one is neutral grey with a darker blue and orange.
- **Minimal.** The system font, neutral grey and one green, in place of indigo.
- **Shared rules.** `azu.css` is the base (Neon and Minimal), `themes/drawn.css` holds what the three new styles share, and each has its own file for the rest. No gradients, glows or landscapes in the three; a project without a picture shows its first letter. Text contrast is at least 4.5:1 in all five, checked in `packages/ui/tests/tokens.test.ts`.
- **Words.** Plain statements in the app and the store texts: what a thing does, no slogans, no praise, no lists of three.
- A profile made before this version keeps its style.
- *Why:* owner decision, 28 December 2026, after testers said that the look and the words seemed AI-made.

---

## 12. Verification Checklist for External Reviewers / Other Models

When reviewing this design document, please audit and stress-test the items below. **[v1.1 NEW]** Each item now has the v1.0 review finding and where v1.1 addresses it.

1. **Temporal & Recurrence Edge Cases:** Are there any gaps in how `daily` tasks inside a `Project` or `Milestone` interact with `activeDateRange` and `TaskCompletion` history?
   > **Finding:** Yes. (a) `kind` mixed recurrence and ownership, and the SQL `CHECK` did not cover recurring tasks in projects. (b) A null `activeDateRange` that "defaults to parent" would silently rewrite history when the parent shrinks. (c) There was no way to record a deliberate skip, and no tombstone for un-checking. (d) `status` was undefined for daily tasks. (e) Task timezone vs device timezone was contradictory, and DST gaps were unspecified. (f) Completing after midnight counted for the wrong day.
   > **v1.1:** §4.2 (`recurring`/`once`, `TaskOccurrence` with `done`/`skipped` + tombstone, split status), §6.1.3 (copy parent range), §6.1.4 (clamp never touches past occurrences), §6.2 (floating time, DST rules, `dayStartsAt`), §7.2 (progress over time).
2. **Parent Shrink / Delete Semantics:** When a `Project` or `Milestone` is soft-deleted (`deletedAtUtc`) vs. hard-deleted, do child tasks, attachments, and historical `TaskCompletion` / `xp_ledger` entries behave consistently?
   > **Finding:** No. `ON DELETE CASCADE` only fires on hard delete, so soft-deleted parents left live-looking children (and their attachments kept appearing in project views), while a hard delete removed completions but left XP ledger rows referencing them. Reminders (no FK) would become orphans.
   > **v1.1:** §6.5 (cascading soft delete with `deleted_by_cascade_of`, restore as a unit, Trash, purge job), FKs changed to `RESTRICT` (§5), XP awards survive purge by design, reminders soft-deleted with their target.
3. **Attachment Visibility & Vault Integrity:** Does the `CHECK` constraint on `attachments` plus query filters guarantee that Milestone view never leaks Project-global attachments while Project view surfaces both?
   > **Finding:** Milestone view: yes for scope filtering. Gaps: nothing stopped a milestone attachment's `project_id` from differing from its milestone's project, or a task attachment from carrying an unrelated `project_id`; soft-deleted milestones' attachments still showed in project view; uploaded HTML/SVG could run scripts in the app origin; and a crash between file write and row insert left orphans.
   > **v1.1:** composite FK `(milestone_id, project_id)`, task scope stores only `task_id` (§5), visibility queries join and filter deleted parents (§6.3), safe preview rules, magic-byte typing, two-phase vault writes, dedupe by hash (§9.1).
4. **Alarms, Notifications & Reboot Recovery:** Are `NotificationPort` and `lastFiredOccurrenceKey` sufficient for Android exact-alarm permissions (`SCHEDULE_EXACT_ALARM` Play Store policy) and timezone changes?
   > **Finding:** Not sufficient. A single "last fired key" cannot represent snoozes or multiple pending occurrences. `SCHEDULE_EXACT_ALARM` is denied by default on Android 14+ for new installs. `USE_EXACT_ALARM` is not appropriate for this app under Play policy. Boot receivers were expected to read SQLite through the Rust stack. Web cannot schedule notifications in the background at all.
   > **v1.1:** `reminder_firings` state machine with civil occurrence keys, rolling 7-day window, `SCHEDULE_EXACT_ALARM` with runtime check and inexact fallback, receivers for boot/timezone/time-set/package-replaced reading a JSON mirror, Windows scheduled toasts, honest Web limitation, multi-device ringing setting (§8.1).
5. **AI Assistant & Workflow Safety:** Does routing all AI actions through `AssistantToolRegistry` + `core` invariants + explicit confirmation for destructive writes prevent prompt injection and runaway workflow loops?
   > **Finding:** It prevents *invalid* writes, not *unwanted* ones. Injection mostly abuses allowed low-risk writes, which v1.0 executed without confirmation; unattended workflow runs had write access; cooldown alone does not stop event→action→event loops; `conditionJson` was untyped.
   > **v1.1:** all assistant writes are proposals the user applies, no network tools, read-only tools for unattended runs, batch undo (§8.2); causation depth, `UNIQUE(workflow_id, trigger_key)`, typed condition DSL, primary device for scheduled runs, events after commit (§8.3).
6. **Offline Two-Way Sync Safety:** Will LWW by `updatedAtUtc` + `TaskCompletion` union merge + `sync_changelog` handle clock skew or parent-child date invariant conflicts when two devices edit offline?
   > **Finding:** No on all three. Wall-clock LWW loses newer edits under skew; entity-level LWW loses concurrent edits to different fields; union merge without tombstones resurrects un-checked completions; the changelog had no payload or device id; subtasks had no timestamps; rejecting invariant-violating remote ops would make devices diverge; Drive has no atomic multi-file updates.
   > **v1.1:** HLC, field-level LWW, tombstoned occurrences/XP, changelog with fields + HLC + device, per-device append-only op files, snapshots, Conflict Inbox for post-merge invariant violations, tombstone retention, E2E encryption, `drive.appdata`/`drive.file` scopes only (§9.3).
7. **Cross-Platform SQLite on Web:** Are OPFS persistence (`wa-sqlite` + Web Worker) and Safari/Chromium compatibility pitfalls addressed cleanly behind `StoragePort`?
   > **Finding:** Not yet specified. Missing: VFS choice, multi-tab coordination, Safari's 7-day storage eviction for non-installed sites, private-browsing fallback, FTS5 availability in the chosen WASM build, the CSP change WebAssembly needs, and WebKit in E2E tests.
   > **v1.1:** §10.4 (OPFSCoopSyncVFS in a dedicated worker, IDB fallback, Web Locks leader tab, `storage.persist()`, Home Screen prompt on Safari, quota checks), §5 FTS5 self-test + `LIKE` fallback, §10.1 CSP with `'wasm-unsafe-eval'`, §11 WebKit in Playwright.
8. **[v1.1 NEW] Gamification integrity:** Can XP be farmed, and does the system ever punish the user?
   > **Finding (v1.0):** subtask spam, check/uncheck cycling (and an unclear revoke path under a `UNIQUE` key), backdated completions, and a free Daily Sweep on days with nothing due. Streaks were undefined.
   > **v1.1:** §7.2 (`xp_awards` revocable rows, subtask cap, back-fill earns 0 XP, sweep needs ≥ 2 due tasks, soft daily cap, streak definition with rest days and freezes, habit strength).

---

## 13. **[v1.1 NEW] Optional Feature Ideas (not required for MVP)**

These are suggestions to make Azu Manager more pleasant and more distinctive for a single user. None of them changes the architecture above; each lists the phase where it fits naturally. Pick freely.

### 13.1 Faster capture (biggest everyday win)
- **Natural-language quick add, no AI needed:** "gym mon wed fri 7am #health !alarm" → recurring intraday task, project tag, alarm. A small local parser (e.g. `chrono-node` for dates plus a few token rules) runs offline in `core`. *Phase 1* **[v1.3 CHANGED]** (was Phase 3): the MVP parses days, times and dates; `#project` and `!alarm` tokens come later with projects in quick-add and with reminders. **[v1.4 CHANGED]** Reminders and alarms are in the Phase 1 MVP, set in the task editor; the `!alarm` token still waits for Phase 5.
- **Inbox / unscheduled tasks** (added to the model in §4.2): capture now, schedule during planning.
- **Global quick-add:** Windows global hotkey + tray menu; Android home-screen widget and a "share to Azu" target (share a link from the browser → link attachment or task). *Phase 5* **[v1.3 CHANGED]** (was Phase 4). **[v1.4]** Still Phase 5, now "Full app on Android and Windows".

### 13.2 Rituals that keep people coming back
- **Plan my day (morning, 2 minutes):** shows overdue + today, lets the user drag tasks into time slots, sets an intention. Optional AI suggestion: "you have 6 hours of tasks and 4 hours free".
- **Weekly review (Sunday):** guided steps: celebrate done items, carry over or drop stale tasks, check milestones at risk, pick 3 priorities for next week. Awards a small "review" XP bonus. This is the single feature most associated with people sticking with a task system.
- **End-of-day shutdown:** quick check-off, one-line journal entry into today's daily note, mood/energy slider (feeds stats).

### 13.3 Gamification with more depth (still kind)
- **Achievements:** first 7-day streak, 100 habits done, first project completed, "night owl", "comeback" (returned after 7+ days away, which rewards returning instead of punishing absence).
- **Cosmetic unlocks by level:** themes, accent colours, icon packs, celebratory animations. No gameplay advantages, so no pressure.
- **A growing visual:** a small garden, city or constellation that grows as habits are kept, with one element per project. Gives the 52-week heatmap a friendlier companion.
- **Seasonal quests:** optional monthly challenges the user opts into ("complete 20 focus sessions in December").
- **Year in review:** a local, shareable-as-image summary each December (tasks done, best streak, most active project).

### 13.4 Focus and time
- **Focus timer (Pomodoro or free-form)** attached to a task. Logs time spent, which powers "estimated vs actual" stats and an optional XP bonus per completed session (capped).
- **Timeline / calendar view** of intraday tasks with drag-to-reschedule, and a **Kanban board** view for project tasks (status columns already exist).
- **Read-only calendar export** (`.ics` file) of tasks and milestones, so they appear in the user's calendar app without any server.

### 13.5 Projects
- **Project templates** ("Launch a side project", "Study for exam"), including milestones with relative dates ("milestone 1 = start + 14 days").
- **Task dependencies** ("blocked by"), shown on the timeline; blocked tasks are dimmed in Today.
- **Milestone burn-down mini chart** using the at-risk formula from §8.3.

### 13.6 Notes
- **Backlinks and `[[wiki links]]`** between notes, tasks and projects, resolved through the search index.
- **Markdown export as an Obsidian-compatible folder**, which reassures users that their notes are never locked in.

### 13.7 AI assistant ideas that respect the safety model
- "Break this task into subtasks" (proposal the user edits and applies).
- "Reschedule my overdue tasks across this week" (shown as a diff).
- Weekly review summary and "what slipped and why" from notes.
- Voice capture on Android (speech-to-text → quick-add parser, optionally refined by the assistant).

### 13.8 Comfort and reach
- First day of the week, 12/24 h clock, and locale-aware dates from day one (cheap now, expensive later).
- Dark mode, high-contrast theme, font scaling, full keyboard navigation (with a shortcuts cheat sheet on `?`).
- "Low-energy mode": a filter that hides long tasks and shows only quick wins (tasks marked effort 1).
- Vacation mode: pauses recurring tasks and streaks for a date range.

---

## Appendix A — **[v1.1 NEW]** Change Log from v1.0

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Security | Web API-key storage no longer relies on an `HttpOnly` proxy cookie (needs a server). Session-only by default, or passphrase/WebAuthn-PRF encrypted in IndexedDB. | §8.2 |
| 2 | Security | Web OAuth uses Google Identity Services token model, in-memory only; Android/Windows use system-browser PKCE. | §9.3 |
| 3 | Security | Safe file preview: uploaded HTML/SVG never rendered in app origin; magic-byte MIME detection. | §9.1 |
| 4 | Security | CSP corrected (`'wasm-unsafe-eval'`, `worker-src`, `connect-src`, `frame-ancestors`), Trusted Types later. | §10.1 |
| 5 | Security | Markdown link/image URL filtering; no remote images by default. | §10.1 |
| 6 | Security | Raw-SQL IPC hardened (authorizer, defensive mode, no `load_extension`/`ATTACH`); `fs` plugin removed. | §10.2 |
| 7 | Security | Optional encrypted backups (AES-GCM + Argon2id); hostile-archive import rules (zip-slip, zip bomb, re-validation). | §9.2 |
| 8 | Security | E2E-encrypted Drive sync; `drive.appdata`/`drive.file` scopes only. | §9.3 |
| 9 | Security | Assistant writes become proposals; no network tools; unattended runs read-only; privacy notice and per-project AI opt-out. | §8.2 |
| 10 | Security | Android `allowBackup` rule, signed updater, supply-chain gates, threat model. | §10 |
| 11 | Correctness | Soft delete cascades in a transaction with `deleted_by_cascade_of`; Trash + Restore + Purge; FKs `RESTRICT`. | §6.5, §5 |
| 12 | Correctness | `kind` split into recurrence (`recurring`/`once`) vs ownership (`projectId`); full `(kind, horizon)` CHECKs; `unscheduled` horizon. | §4.2, §5 |
| 13 | Correctness | Composite FK keeps task/milestone and attachment/milestone in the same project; task-scoped attachments store only `task_id`. | §5, §6.3 |
| 14 | Correctness | `TaskOccurrence` with `done`/`skipped` and tombstones; status semantics per kind; `completedAtUtc`. | §4.2 |
| 15 | Correctness | Floating vs pinned timezone; DST gap/overlap rules; `dayStartsAt`. | §6.2 |
| 16 | Correctness | Recurring task progress over time; effort weighting; overdue group in Today. | §7.1, §7.2 |
| 17 | Correctness | `reminder_firings` replaces `lastFiredOccurrenceKey`; reminder/horizon validation. | §4.2, §8.1 |
| 18 | Correctness | Branded value types; SQL `date()` / `json_valid()` checks; length limits. | §4.1, §5 |
| 19 | Sync | HLC + field-level LWW; changelog with fields/HLC/device; subtasks get sync metadata; per-device op files; Conflict Inbox; tombstone retention. | §9.3 |
| 20 | Gamification | Revocable `xp_awards`; subtask cap; no XP for back-fill; sweep needs ≥ 2 tasks; soft daily cap; streak, freezes, habit strength defined. | §7.2 |
| 21 | Platform | Android: `SCHEDULE_EXACT_ALARM` only (not `USE_EXACT_ALARM`), denied-by-default handling, `POST_NOTIFICATIONS`, full-screen-intent caveat, extra receivers, JSON mirror, Kotlin plugin. | §8.1 |
| 22 | Platform | Windows scheduled toasts instead of tray timer/Task Scheduler. Web reminders documented as foreground-only. | §8.1 |
| 23 | Platform | Web: OPFSCoopSyncVFS + IDB fallback, Web Locks leader tab, `storage.persist()`, Safari 7-day eviction mitigation, FTS5 availability check. | §10.4, §5 |
| 24 | Workflows | Causation depth; unique trigger key; typed condition DSL; events after commit; `milestone.at_risk` defined; primary device. | §8.3 |
| 25 | Performance | `weekday_mask` integer; split task indexes; single Today query; trigger-maintained FTS with prefix index; `user_stats` cache; virtualized lists; lazy loading; streaming hash; blob dedupe. | §5, §7.1, §9.1 |
| 26 | Process | Mechanical dependency-rule check; property-based tests; WebKit E2E; convergence tests; performance budget. | §2, §11 |
| 27 | Product | Optional feature ideas section. | §13 |
| 28 | AI | Model IDs configurable, not hard-coded; small model tier by default; CORS notes for browser calls. | §8.2 |

---

## Appendix B — **[v1.2 NEW]** Change Log from v1.1

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Platform | Web stays local-first with no Azu server; browser storage is treated as the least durable copy and gets the strongest backup reminders. | §10.4 |
| 2 | Resilience | Optional auto-save folder on browsers with folder picking: debounced background `.azubackup` snapshots, permission re-request, restore from folder; download fallback on Firefox, Safari and iPhone browsers. | §10.4, §9.2 |
| 3 | Portability | Readable export (JSON + CSV, formula-neutralised) alongside `.azubackup`; `.azubackup` stays the full-fidelity transfer format. "Merge into current data" applies to importing transfers. | §9.2 |
| 4 | Sync | "Connecting sync" consent screen with record counts; Merge / Use Drive (after local backup) / Upload local; local-only and Drive-only cases; Settings action to upload local data later; pre-connect changelog never pushed silently. | §9.3 |
| 5 | Sync | Never-synced local edits survive the 90-day full re-sync: local backup, then Merge, with resurrected rows flagged in the Conflict Inbox. | §9.3 |

---

## Appendix C — **[v1.3 NEW]** Change Log from v1.2

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Roadmap | An installable Web MVP (PWA) is the new Phase 1, with its in-scope and out-of-scope lists; it keeps the full sync columns and changelog but does not build the merge engine. | §11, §11.1 |
| 2 | Roadmap | The v1.2 phases are renumbered 2 to 6 with unchanged content; the old "`apps/web` MVP" phase becomes "`apps/web` full app" and builds on what Phase 1 shipped. | §11 |
| 3 | Process | Success test for the MVP: continue if at least 40% of testers still complete something in days 22 to 30, plus the "how disappointed would you be" question at day 30; stats come only from testers sharing them, since the app collects no data. | §11.1 |
| 4 | Consistency | Phase cross-references updated: sync is Phase 6, `ClockPort` tests are Phase 2, quick-add is Phase 1, global quick-add is Phase 5, and the scope note. | §1, §2, §9.3, §11, §13.1 |

---

## Appendix D — **[v1.4 NEW]** Change Log from v1.3

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Platforms | Android and Windows are the primary platforms (Android first); Web is a bonus for a later phase. Header targets and stack updated. | Header |
| 2 | Roadmap | Phase 1 is now an Android MVP (Tauri v2, native SQLite, Kotlin plugin) with the same eight feature areas plus reminders (notification at the chosen time) and alarms (rings like an alarm clock). | §11, §11.1 |
| 3 | Roadmap | New Phase 2 Windows MVP. v1.3 Phases 2 and 3 become 3 and 4; v1.3 Phase 4 becomes Phase 5 "Full app on Android and Windows"; the AI assistant and workflows become Phase 6; sync becomes Phase 7; Web becomes bonus Phase 8. | §11 |
| 4 | Roadmap | Web-only Phase 1 items moved to Phase 8: keep-my-data and Safari prompts, the one-open-tab guard, PWA install, Playwright on three browsers. The "web reminders only fire while open" limit no longer applies to Phase 1. | §8.1, §10.4, §11.1 |
| 5 | Architecture | Shared React screens move to a new `packages/ui`, used by the Tauri app now and the web app later; dependency diagram updated. | §2 |
| 6 | Platform | Android reminders and alarms specified for Phase 1: `POST_NOTIFICATIONS`, `SCHEDULE_EXACT_ALARM` (denied by default on Android 14+) with `setAlarmClock()` and an inexact fallback, no `USE_EXACT_ALARM` (Play policy), full-screen intent only with the user's grant, no battery-exemption request, maker-specific help, reboot/update/time-change rescheduling, force-stop and pre-unlock limits, snooze, device test matrix, with sources and items marked Unverified. | §8.1, §8.1.1 |
| 7 | Process | *(Superseded by row 9.)* How testers get the app: Play internal or closed testing recommended; the 30-day success test runs as a closed test with 15+ testers to also meet Play's 12-tester rule; sideloading caveats under Android developer verification. The 40% success test is unchanged; testers also report late or missing reminders. | §8.1.1, §11.1 |
| 8 | Consistency | Cross-references updated: sync is Phase 7, `ClockPort` tests are Phase 3, `!alarm` token is Phase 5, and the scope note. Open questions for Phase 1 listed. | §1, §2, §9.3, §11, §13.1 |
| 9 | Decisions (v1.4.1) | The owner's answers recorded: not an alarm app on Play (alarm-like reminder instead), personal Play developer account, sideloaded APK for Phase 1 testing. Tester distribution rewritten for sideloading (signing key, manual updates, developer verification, early Play upload); the success test no longer runs as a Play closed test, and the personal-account closed test (12+ testers, 14 days) is still required before the Phase 5 public release. | §8.1.1, §11, §11.1 |

---

## Appendix E — **[v1.5 NEW]** Change Log from v1.4.1

From the pre-build audit of 9 December 2026.

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Process | New `docs/PHASE1_PLAN.md`: milestones M0 to M8 with definitions of done; M0 is a go/no-go spike for Tauri on Android with the Kotlin alarm plugin. | §11, PHASE1_PLAN.md |
| 2 | Roadmap | Phases 3 and 4 renamed "Complete the core domain" and "Complete storage", since Phase 1 already builds both packages; `WorkflowEngine` and `AssistantToolRegistry` moved to Phase 6. | §11 |
| 3 | Platform | Play build rules: `targetSdk 36`, `minSdk 26` (open), NDK r28+ and a 16 KB alignment check, edge-to-edge, final `applicationId` before the first build, package and key registration, Play App Signing with the same key, keystore kept out of the repo. Android 10/11 added to the test matrix. | §8.1.1 |
| 4 | Data model | One-off tasks use a `dated` horizon with optional start and end times (was a required time block); recurring `intraday` unchanged. | §4.2, §5, §6.1, §7.1, §11.1 |
| 5 | Data model | Project end date is optional (ongoing projects). | §4.2, §5, §6.1 |
| 6 | Architecture | `IdPort` for randomness in `core`; quick-add parser written without a date library. | §2 |
| 7 | Architecture | Rust-owned transactions across IPC calls with a handle, a lock and a 5-second idle rollback. | §3, §10.2 |
| 8 | Reminders | JSON mirror fields specified; done, skipped, deleted or rescheduled items never ring; notification channels are fixed once created; `delivered_at_utc` records actual delivery. | §5, §8.1.1 |
| 9 | Backups | `device_state` and `reminder_firings` are not exported; restore keeps the device id and advances the HLC. Backup folder with automatic backups on app update. `allowBackup` reasoning corrected. | §9.2, §10.2, §11.1 |
| 10 | Gamification | Streak counts any completion (task or habit); strict mode keeps the habit-only rule. | §7.2 |
| 11 | Process | Success test: at least 10 testers; "active" means something completed on 3 of days 22 to 30; "Share tester report" button with no task titles. | §11.1 |
| 12 | Design | New Phase 1 screens and visual design section: navigation, screens and empty states, light and dark tokens, Android WebView rules, cold-start budget. | §11.2 |
| 13 | Consistency | Web Worker wording in §5 and §7.1 scoped to Phase 8; Appendix D row 7 marked superseded. | §5, §7.1, Appendix D |

### Appendix E, v1.5.1 additions

From the final pre-build review of 9 December 2026.

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 14 | Reminders | The Kotlin plugin is the only writer of the JSON mirror (`setWindow` command, one lock with receivers and Snooze); the app applies pending events before every window rebuild. Fixes a lost snooze after any edit. | §8.1, §8.1.1 |
| 15 | Platform | Android file access through the Kotlin plugin: system pickers, persisted backup-folder permission, a file descriptor (or a cache-file copy) handed to Rust. Added to the M0 spike. | §10.2, §11.1, PHASE1_PLAN.md |
| 16 | Storage | Migrations embedded in and run by Rust at start-up; pre-migration snapshot is a raw SQLite copy; the new-version `.azubackup` is written after migrations succeed. | §5, §10.3, §11.1 |
| 17 | Security | The authorizer denies DDL (`CREATE`/`DROP`/`ALTER`) from the webview. | §10.2 |
| 18 | Data model | Timed habits (`recurring` + `intraday`) have a start time and an optional end time. | §4.2, §5, §11.1 |
| 19 | Reminders | `at_due` only for `long_term` tasks with a due time; `due_time` format-checked and limited to `long_term`. | §4.2, §5, §8.1.1 |
| 20 | Performance | A second, read-only connection serves reads outside transactions, so screens never wait behind a write. | §10.2 |
| 21 | Quick-add | Numeric date order follows the phone's locale (`dateOrder` passed in from `ui`); preview writes the date out. | §2, §11.1 |
| 22 | Consistency | Overdue excludes cancelled tasks; a `long_term` task is due for streaks only on its end date; `xp_awards` comment matches the `revoked` column; build plan dependencies corrected. | §5, §7.1, §7.2, PHASE1_PLAN.md |
| 23 | Decision (v1.5.2) | `minSdk 29` (Android 10 or newer), decided by the owner; Android 10 is the oldest emulator in the test matrix. | §8.1.1, §11.1 |
| 24 | Decision (v1.5.2) | Package name (`applicationId`) is `com.azulul.azu` for the GitHub betas, and since 25 December 2026 `com.azublaze.questline` on Google Play. | §8.1.1, §11.1 |

## Appendix F — **[v1.6 NEW]** Change Log from v1.5.2

Owner decisions of 15 December 2026 ([`docs/research/sync-options.md`](research/sync-options.md)).

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Sync | Beta transport is QR + Wi-Fi (direct LAN); Drive sync deferred to a later second transport. No Google, email or phone sign-in for the beta. | §9.3, §9.3.1 |
| 2 | Accounts | `profileId` (random, shared across devices) on every profile; registry version 2 fills it for older profiles. Match = `profileId` + username. | §9.3.1 |
| 3 | Security | Device static X25519 keys in platform secret storage; QR carries LAN address, one-time code and public key; Noise `XXpsk3` handshake. | §9.3.1 |
| 4 | Accounts | Mandatory recovery key before sync; resets a forgotten password, shares the password lockout counter. | §9.3.1 |
| 5 | Onboarding | "Import existing profile": scan, full snapshot, same `profileId` and username, new password; refused when a similar profile exists. | §9.3.1 |
| 6 | Web | No Wi-Fi sync on the web build; file backup only. | §9.3.1 |
| 7 | Sync | Merge is last-writer-wins per field (`field_clocks`, migration 003). Attachments left out until the vault exists. | §9.3.1 |
| 8 | Security | Backups of password-locked profiles are encrypted; the password or the recovery key opens them. | §9.3.1 |

---

## Appendix G — **[v1.8 NEW]** Change Log from v1.7

Owner requests of 23 December 2026, built for beta 10.

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Tasks | A task is done only when its subtasks are; new status `in_progress`. | §6.6 |
| 2 | Logs | Notes became notes and diaries with pages, Markdown inside, pictures. | §6.4, §6.6 |
| 3 | Files | Files, covers and pictures in the database, with limits; links for anything larger. | §6.3, §6.6, §9.1 |
| 4 | Projects | Tabs, road, board, links, settings. Everything in a project goes to the Trash with it. | §6.5, §6.6, §11.2 |
| 5 | Sync | Paged downloads; parts of files are sent once. | §6.6 |

## Appendix H — **[v1.9 NEW]** Change Log from v1.8

Owner requests of 24 December 2026, built for beta 11.

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Layout | Tablet layout with a rail, upright and on its side. | §11.2 |
| 2 | Logs | Handwritten sheets in notes and diaries. | §6.6, §11.2 |
| 3 | Text | Handwriting to text on Android, in logs and in a task's notes. | §6.6 |

## Appendix I: Change Log for beta 23

Tester feedback and owner requests of 28 December 2026.

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Adding | The plus button follows the page, the chosen project and the day in view. Forms start with the basics; the rest is under Advanced. A repeating title offers a habit and never makes one by itself. | §11.2 |
| 2 | Inbox | Also lists open tasks planned for a later day. The assistant's `list_inbox` still means tasks without a date. | §11.2 |
| 3 | Tasks | Start and end time in the form and on the row. | §11.2 |
| 4 | Projects | On phones the board shows one stage at a time, with a button for the next stage. | §11.2 |
| 5 | Logs | Done saves and goes back; a diary has its own button for the next page; a handwritten sheet opens at half the screen. | §11.2 |
| 6 | Android | The ringing alarm is a card over a dimmed screen. The status bar's icons follow the app's theme. | §8.1.1 |
| 7 | Safety | Closing the editor saves, with Undo. Settings has its own page, backups first. One search covers tasks, habits, projects, notes and diaries. | §11.2 |
| 8 | Rewards | What a level unlocked stays when XP is taken back, and each level is celebrated once. A daily sweep needs something finished. | §7.2 |
| 9 | Setup | Asks for a name; the username is made from it and can be changed. | §11.2 |

## Appendix J: Change Log for beta 24

Owner requests of 28 and 29 December 2026.

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Styles | Handheld (the default), The Line and Squared Paper join Neon and Minimal, which have new colours. New profiles see all five; existing ones keep theirs. | §11.2 |
| 2 | Words | Plainer texts in setup, the tour, empty screens and the store listings. | §11.2 |
| 3 | Projects | A project without a picture shows its first letter. The percentage says that it counts tasks. | §11.2 |

## Appendix K: Change Log for beta 25

Owner requests of 29 December 2026.

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Motion | 3D flights at the opening, a level-up and an unlock, a line from a ticked task to the next, and tick, tab and sheet effects, drawn differently in each of the five styles. | §11.2 |
| 2 | Trash | The buttons that move something to Trash carry a trash can. | §11.2 |
| 3 | Android | Bottom bar labels fit at large text sizes. Status bar icons follow the app's light or dark mode on every screen. | §11.2 |

## Appendix L: Change Log for beta 26

Owner requests of 29 December 2026.

| # | Area | Change | Section |
| :-- | :-- | :-- | :-- |
| 1 | Setup | The style is the first page, before the name. On a phone the styles are a list. Next stays in sight on every page, above the keyboard too, with Import profile beside it on the first. | §11.2 |
| 2 | Styles | Neon is the default in place of Handheld. Existing profiles keep their style. Each style says in a few words how it feels and moves. | §11.2 |
| 3 | Android | The keyboard lies over the page, so every screen scrolls the field being typed in above it. | §11.2 |
| 4 | Android | Back closes a menu or a question before the page under it. Each adds an entry of its own when it opens. While anything is open the app hears Back itself (`android-back.ts`), because the web view's `canGoBack` leaves out entries added without a tap and Android then leaves the app. | §11.2 |
