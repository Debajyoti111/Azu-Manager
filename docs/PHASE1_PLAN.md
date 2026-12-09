# Azu Manager — Phase 1 Build Plan (Android MVP)

> **Status:** v1.0, 9 December 2026. Companion to [`DESIGN.md`](DESIGN.md) v1.5, which says *what* Phase 1 contains (§11.1, §11.2) and the rules it follows. This file says *in what order* to build it and *how to know each step is done*.
>
> **Branching:** from M1 on, all work happens on feature branches with pull requests; nothing is committed straight to `main` (project rule).

## How to read this plan

Phase 1 is split into nine milestones. Each one ends with a **definition of done (DoD)** that can be checked, not judged. A milestone is finished only when its DoD passes; the next one may start earlier only where it does not depend on the unfinished part.

```text
M0 spike (go/no-go) ─▶ M1 scaffold & CI ─▶ M2 core slice ─┬─▶ M4 screens ─┬─▶ M7 onboarding & polish ─▶ M8 tester build
                                         M3 storage & IPC ─┤               │
                                                           └─▶ M5 reminders & alarms
                                                               M6 backups ─┘
```

M2 and M3 can run side by side once M1 is done. M5 and M6 can start as soon as M3's IPC layer works.

---

## M0 — Platform spike (go/no-go gate)

**Why first:** Tauri v2 on Android with a custom Kotlin plugin is the least proven part of the stack, and every later milestone depends on it. One to two weeks here can save months.

**Build a throwaway release-signed APK** (not on `main`; a `spike/` branch) that:
1. Opens SQLite through a Rust command using `rusqlite`, with the §5 connection pragmas and the §10.2 authorizer that denies `ATTACH`.
2. Runs a two-statement transaction across two IPC calls using a transaction handle (§10.2 transaction rule).
3. From a Kotlin plugin: asks for `POST_NOTIFICATIONS`, opens the *Alarms & reminders* settings screen, schedules one `setAlarmClock()` alarm and one inexact reminder from a JSON mirror file, and posts them with the app swiped away.
4. Rings an Alarm on the `task_alarms` channel (alarm audio usage, insistent, Stop/Snooze actions) and lets Snooze re-arm it without opening the app.
5. Re-arms the alarm after a reboot from the JSON mirror via the `BOOT_COMPLETED` receiver, without starting the Rust stack.
6. Draws a page edge-to-edge with correct safe-area insets, and resizes when the keyboard opens.

**DoD (go):**
- [ ] All six work on an Android 15+ emulator **and** on one real Samsung or Xiaomi phone.
- [ ] `targetSdk 36`, NDK r28+, and the APK passes `zipalign -c -P 16 -v 4` and the ELF alignment check.
- [ ] Release APK size and cold start to first paint recorded (baseline for M8).
- [ ] The final `task_alarms` and `task_reminders` channel settings are written down (they cannot change later, DESIGN.md §8.1.1).
- [ ] The final `applicationId` is chosen.

**If it fails:** stop and decide before M1. The fallback is a native Kotlin + Jetpack Compose UI on the same SQLite schema, with `core` rules ported or run through a JS engine; that is a large change and goes back to the owner.

## M1 — Repository scaffold and CI

- npm workspaces: `packages/core`, `packages/storage-sqlite`, `packages/ui`, `apps/desktop-mobile` (DESIGN.md §2).
- Strict `tsconfig.base.json`, ESLint with the `no-restricted-imports` dependency rule, Prettier, Vitest.
- `apps/desktop-mobile`: Tauri v2 app with Android target and the empty `android-plugin/` Kotlin module.
- `.gitignore`: `node_modules/`, `target/`, `gen/`, `dist/`, `*.jks`, `*.keystore`, `key.properties`.
- GitHub Actions: `npm ci`, typecheck, lint, unit tests, `cargo test`, `cargo deny`, Android debug APK build with the 16 KB check.
- Fill in the Build / Test / Lint line in `AGENTS.md`.

**DoD:**
- [ ] One command each for typecheck, lint, test and Android build, documented in `AGENTS.md`.
- [ ] CI green on a pull request; an import of `react` inside `packages/core` fails CI.
- [ ] Signing keystore created, stored outside the repo with an offline copy; package name and key fingerprint registered for Android developer verification.

## M2 — Core domain slice (`packages/core`)

Only what Phase 1 uses: value objects (`CivilDate`, `WallTime`, `DateRange`, `WeekdayMask`, `EntityId`, `Hlc`), `ClockPort` and `IdPort` with fakes, `Task` (all horizons in §4.2), `Subtask`, `TaskOccurrence`, flat `Project` (optional end date), `Reminder`, `ScheduleEngine` (Today, Overdue, `dayStartsAt`, reminder window expansion with DST rules), `GamificationEngine` (XP table, caps, revocation, streak with freezes, habit strength, levels), the quick-add parser, and the services that use them.

**DoD:**
- [ ] Unit tests for: calendar validation, weekday recurrence, Today/Overdue across `dayStartsAt`, XP caps and revoke/restore, streak rest days, skips and freezes, quick-add phrases (including day-month dates), reminder window expansion with DST gap/overlap in the four zones of §6.2, occurrence-key idempotency.
- [ ] Property tests for date containment and HLC ordering.
- [ ] `packages/core` has no runtime dependencies.

## M3 — Storage and IPC

- `001_initial.sql` for the Phase 1 tables with all sync columns (§5, §11.1 "Kept for later").
- Migration runner with checksums and the "newer schema" read-only rule.
- Rust commands: `db_query`, `db_exec`, `tx_begin`/`tx_commit`/`tx_rollback` with handles, lock and 5-second idle rollback; authorizer, defensive mode, no `load_extension`; no `fs` plugin.
- Repositories for the Phase 1 entities, each write adding its `sync_changelog` row in the same transaction; soft delete with `deleted_by_cascade_of`; purge job.

**DoD:**
- [ ] Integration tests on real SQLite: every `CHECK` rejects a bad row, soft delete and restore of a project subtree, purge order, changelog row per write.
- [ ] `cargo test`: authorizer denies `ATTACH`, `VACUUM INTO`, PRAGMA writes and multi-statement strings; a second caller waits during an open transaction; an idle transaction rolls back.
- [ ] Today query for 5,000 tasks under 100 ms through IPC on the M0 phone.

## M4 — Screens (`packages/ui`)

Design tokens (light and dark), bottom navigation, Today, Habits, Projects, Inbox, task editor sheet, quick-add sheet, Progress & Settings, Undo toast (DESIGN.md §11.2).

**DoD:**
- [ ] Every screen in §11.2 works with real data, in light and dark, at 100% and 200% font size.
- [ ] Back gesture, keyboard and edge-to-edge rules in §11.2 pass by hand on the M0 phone.
- [ ] TalkBack can complete: add a task, check off a habit, undo a delete.

## M5 — Reminders and alarms

Kotlin plugin for real: channels, permissions with explanation screens, `setAlarmClock()` / exact / inexact scheduling with fallbacks, JSON mirror with the §8.1.1 fields, receivers (boot, package replaced, time zone, time set), Snooze and Stop, pending-events file with `delivered_at_utc`, "Reminders not arriving?" screen, full-screen intent setting. App side: rebuild the window on start, daily, and after every write that can change a firing (complete, skip, delete, edit, Undo).

**DoD:**
- [ ] Kotlin tests (Robolectric) for receivers, Snooze, and the exact-alarm-denied fallback.
- [ ] The §8.1.1 device test matrix run and recorded, including Android 10/11, Doze, reboot, update, time-zone change and do-not-disturb.
- [ ] Completing a task before its reminder means it never rings (tested for each write in §8.1.1).

## M6 — Backups

`.azubackup` export and Replace import through the system file picker; pre-restore backup; hostile-archive rules; device-local tables excluded; backup folder with automatic backup on new app version and daily after changes; "last backup N days ago" banner.

**DoD:**
- [ ] Round trip: export, wipe, import gives identical data (except device-local tables).
- [ ] Hostile-archive test set rejected with nothing half-applied (zip-slip, zip bomb, bad rows, unknown paths).
- [ ] Installing a new APK version writes a backup before migrations run.

## M7 — Onboarding and polish

30-second onboarding with sample habits, permission and battery tips on aggressive makers, "Share tester report", empty states, haptics and celebrations with reduced-motion fallback, app version in Settings.

**DoD:**
- [ ] A new user reaches a checked-off first habit in under 60 seconds without help.
- [ ] Tester report text contains no task titles.

## M8 — Tester build

Release-signed APK with R8 and `allowBackup="false"`; tester guide (install, "Install unknown apps", battery settings, how to send the report); first internal Play upload to check the exact-alarm and full-screen-intent declarations (§8.1.1).

**DoD:**
- [ ] Cold start to interactive Today under 2 seconds on a mid-range phone.
- [ ] Accessibility Scanner shows no errors on the main screens.
- [ ] The Play upload is accepted, or its objections are recorded and the alarm design adjusted.
- [ ] At least 10 testers have installed it; the 30-day success test (§11.1) starts.

## Open decisions

| Decision | Needed by | Default if not decided |
| :--- | :--- | :--- |
| Final `applicationId` | M0 | none: must be decided |
| `minSdk` 26 or 29 | M1 | 26 |
| Native UI fallback if M0 fails | End of M0 | Owner decides |
