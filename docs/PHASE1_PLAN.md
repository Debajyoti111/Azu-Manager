# Azu Manager — Phase 1 Build Plan (Android MVP)

> **Status:** v1.0.1, 9 December 2026 (v1.0.1: final pre-build review, see DESIGN.md Appendix E rows 14 to 22; minSdk and applicationId decided, rows 23 and 24). Companion to [`DESIGN.md`](DESIGN.md) v1.5.2, which says *what* Phase 1 contains (§11.1, §11.2) and the rules it follows. This file says *in what order* to build it and *how to know each step is done*.
>
> **Branching:** from M1 on, all work happens on feature branches with pull requests; nothing is committed straight to `main` (project rule).

## How to read this plan

Phase 1 is split into nine milestones. Each one ends with a **definition of done (DoD)** that can be checked, not judged. A milestone is finished only when its DoD passes; the next one may start earlier only where it does not depend on the unfinished part.

```text
M0 spike (go/no-go) ─▶ M1 scaffold & CI ─┬─▶ M2 core slice ──────┐
                                          └─▶ M3 storage & IPC ───┤
                                                                  ├─▶ M4 screens ───────────┐
                                                                  ├─▶ M5 reminders & alarms ─┼─▶ M7 onboarding & polish ─▶ M8 tester build
                                                                  └─▶ M6 backups ───────────┘
```

**[v1.0.1 CHANGED]** Dependencies, spelled out (the v1.0 diagram drew them ambiguously):
- M2 and M3 run side by side once M1 is done.
- M4, M5 and M6 each need both M2 and M3 (M5 needs `ScheduleEngine` from M2 for the reminder window; M6 needs the repositories from M3). They can run side by side.
- M4's task editor shows the reminders and alarm section with saving only; scheduling is wired in when M5 lands, and the reminders part of M4's DoD is checked then.
- M7 needs M4 (screens), M5 (permission tips, `delivered_at_utc` for the tester report) and M6 (the "Pick a backup folder" onboarding step).

---

## M0 — Platform spike (go/no-go gate)

**Why first:** Tauri v2 on Android with a custom Kotlin plugin is the least proven part of the stack, and every later milestone depends on it. One to two weeks here can save months.

**Build a throwaway release-signed APK** (not on `main`; a `spike/` branch) that:
1. Opens SQLite through a Rust command using `rusqlite`, with the §5 connection pragmas and the §10.2 authorizer that denies `ATTACH`.
2. Runs a two-statement transaction across two IPC calls using a transaction handle (§10.2 transaction rule).
3. From a Kotlin plugin: asks for `POST_NOTIFICATIONS`, opens the *Alarms & reminders* settings screen, schedules one `setAlarmClock()` alarm and one inexact reminder from a JSON mirror file, and posts them with the app swiped away.
4. Rings an Alarm on the `task_alarms` channel (alarm audio usage, insistent, Stop/Snooze actions) and lets Snooze re-arm it without opening the app. **[v1.0.1]** Then the app sends a new window through the plugin's `setWindow` command, and the snoozed alarm still rings (the plugin is the only writer of the mirror, DESIGN.md §8.1.1).
5. Re-arms the alarm after a reboot from the JSON mirror via the `BOOT_COMPLETED` receiver, without starting the Rust stack.
6. Draws a page edge-to-edge with correct safe-area insets, and resizes when the keyboard opens.
7. **[v1.0.1 NEW]** From the Kotlin plugin: saves a file with `ACTION_CREATE_DOCUMENT` and reads it back with `ACTION_OPEN_DOCUMENT`, with Rust doing the read and write through a file descriptor handed over by Kotlin (or the cache-file fallback); picks a folder with `ACTION_OPEN_DOCUMENT_TREE`, keeps its permission across an app restart, and writes a file into it (DESIGN.md §10.2).
8. **[v1.0.1 NEW]** Rust applies an embedded migration at start-up, after taking a raw snapshot with SQLite's backup API, before the webview can query (DESIGN.md §5).

**DoD (go):**
- [ ] All eight work on an Android 15+ emulator **and** on one real Samsung or Xiaomi phone.
- [ ] `targetSdk 36`, NDK r28+, and the APK passes `zipalign -c -P 16 -v 4` and the ELF alignment check.
- [ ] Release APK size and cold start to first paint recorded (baseline for M8).
- [ ] The final `task_alarms` and `task_reminders` channel settings are written down (they cannot change later, DESIGN.md §8.1.1).
- [ ] The spike APK is built with the final `applicationId`, `com.azulul.azu` (decided 9 Dec 2026).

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
- [ ] Unit tests for: calendar validation, weekday recurrence, Today/Overdue across `dayStartsAt`, XP caps and revoke/restore, streak rest days, skips and freezes, quick-add phrases (numeric dates in each `dateOrder`, and a timed habit with no end time such as "gym mon wed fri 7am"), reminder window expansion with DST gap/overlap in the four zones of §6.2, occurrence-key idempotency.
- [ ] Property tests for date containment and HLC ordering.
- [ ] `packages/core` has no runtime dependencies.

## M3 — Storage and IPC

- `001_initial.sql` for the Phase 1 tables with all sync columns (§5, §11.1 "Kept for later").
- Migration runner with checksums and the "newer schema" read-only rule. **[v1.0.1 CHANGED]** Runs in Rust at start-up from SQL embedded in the binary, after a raw pre-migration snapshot (DESIGN.md §5); a small TypeScript runner applies the same files in the Node integration tests.
- Rust commands: `db_query`, `db_exec`, `tx_begin`/`tx_commit`/`tx_rollback` with handles, lock and 5-second idle rollback; **[v1.0.1]** a read-only second connection for reads outside a transaction; authorizer (also denying DDL), defensive mode, no `load_extension`; no `fs` plugin.
- Repositories for the Phase 1 entities, each write adding its `sync_changelog` row in the same transaction; soft delete with `deleted_by_cascade_of`; purge job.

**DoD:**
- [ ] Integration tests on real SQLite: every `CHECK` rejects a bad row, soft delete and restore of a project subtree, purge order, changelog row per write.
- [ ] `cargo test`: authorizer denies `ATTACH`, `VACUUM INTO`, PRAGMA writes, **[v1.0.1]** `CREATE`/`DROP`/`ALTER`, and multi-statement strings; a second writer waits during an open transaction while **[v1.0.1]** a read without a handle returns at once with the last committed data; an idle transaction rolls back.
- [ ] **[v1.0.1 NEW]** A migration that fails part-way leaves the database unchanged, the snapshot present, and the app read-only.
- [ ] Today query for 5,000 tasks under 100 ms through IPC on the M0 phone.

## M4 — Screens (`packages/ui`)

Design tokens (light and dark), bottom navigation, Today, Habits, Projects, Inbox, task editor sheet, quick-add sheet, Progress & Settings, Undo toast (DESIGN.md §11.2).

**DoD:**
- [ ] Every screen in §11.2 works with real data, in light and dark, at 100% and 200% font size.
- [ ] Back gesture, keyboard and edge-to-edge rules in §11.2 pass by hand on the M0 phone.
- [ ] TalkBack can complete: add a task, check off a habit, undo a delete.

## M5 — Reminders and alarms

Kotlin plugin for real: channels, permissions with explanation screens, `setAlarmClock()` / exact / inexact scheduling with fallbacks, JSON mirror with the §8.1.1 fields **[v1.0.1]** written only by the plugin (`setWindow`, one lock), receivers (boot, package replaced, time zone, time set), Snooze and Stop, pending-events file with `delivered_at_utc`, "Reminders not arriving?" screen, full-screen intent setting. App side: rebuild the window on start, daily, and after every write that can change a firing (complete, skip, delete, edit, Undo).

**DoD:**
- [ ] Kotlin tests (Robolectric) for receivers, Snooze, and the exact-alarm-denied fallback.
- [ ] The §8.1.1 device test matrix run and recorded, including Android 10/11, Doze, reboot, update, time-zone change and do-not-disturb.
- [ ] Completing a task before its reminder means it never rings (tested for each write in §8.1.1).
- [ ] **[v1.0.1 NEW]** Snooze, then edit an unrelated task: the snoozed alarm still rings at the snoozed time.

## M6 — Backups

`.azubackup` export and Replace import through the system file picker **[v1.0.1]** (run by the Kotlin plugin, proven in M0 step 7); pre-restore backup; hostile-archive rules; device-local tables excluded; backup folder with automatic backup on new app version and daily after changes; "last backup N days ago" banner.

**DoD:**
- [ ] Round trip: export, wipe, import gives identical data (except device-local tables).
- [ ] Hostile-archive test set rejected with nothing half-applied (zip-slip, zip bomb, bad rows, unknown paths).
- [ ] **[v1.0.1 CHANGED]** Installing a new APK version takes the raw snapshot before migrations run and, with a backup folder set, writes a `.azubackup` there once they succeed.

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
| ~~Final `applicationId`~~ | M0 | **Decided 9 Dec 2026: `com.azulul.azu`** |
| ~~`minSdk` 26 or 29~~ | M1 | **Decided 9 Dec 2026: 29 (Android 10 or newer)** |
| Native UI fallback if M0 fails | End of M0 | Owner decides |
