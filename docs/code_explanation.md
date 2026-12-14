# Azu Manager — Code Architecture & Design Flow

This document explains how the Azu Manager codebase is structured, the design patterns it uses, the key modules and functions, and how data flows across TypeScript, Rust, and Android Kotlin.

---

## 1. Monorepo Structure & Dependency Boundaries

Azu Manager is an npm workspaces monorepo (`packages/*`, `apps/*`) built with strict TypeScript (`tsconfig.base.json`), ESLint boundary rules, and Tauri v2.

```text
Azu_Manager/
├── packages/
│   ├── core/             # Pure TypeScript domain logic (0 runtime dependencies)
│   ├── storage-sqlite/   # SQLite schema, migrations, parameterized repositories, reminder window
│   ├── app-shell/        # Composition root wiring core services + storage into AzuApi
│   └── ui/               # Shared React screens, bottom sheets, tokens, and CSS
└── apps/
    ├── desktop-mobile/   # Tauri v2 shell (Windows desktop + Android APK)
    │   ├── src/          # Platform adapters (tauri-executor, native, windows-reminders, backups)
    │   ├── src-tauri/    # Rust IPC host, azu-db hardened SQLite crate, backup ZIP engine
    │   └── android-plugin/ # Kotlin plugin (AlarmManager, receivers, AlarmActivity, SAF pickers)
    └── web/              # Bonus PWA shell using sqlite-wasm over OPFS
```

**Dependency Rule:** `packages/core` never imports React, DOM, Tauri, Android, or Windows APIs. `packages/ui` depends on `@azu/core` and renders through the injected `AzuApi` port interface—never calling `@tauri-apps/*` or browser storage directly. Platform shells (`apps/desktop-mobile` and `apps/web`) inject concrete adapters at startup.

---

## 2. Core Design Patterns

1. **Hexagonal Architecture (Ports & Adapters):**
   - `packages/core` defines ports (`ClockPort`, `IdPort`, `StoragePort`, etc.) and `packages/ui` defines UI-facing API interfaces (`AzuApi`, `NotificationsApi`, `DeviceApi`).
   - `apps/desktop-mobile/src/main.tsx` injects Tauri SQLite (`tauriExecutor`), Rust backups (`tauriBackups`), and either Android (`native`, `androidNotifications`, `androidDevice`) or Windows (`createWindowsReminderPlugin`, `windowsNotifications`) adapters.
2. **Coalescing Single-Flight Sync (`createReminderSync`):**
   - Located in `apps/desktop-mobile/src/app/reminder-sync.ts`.
   - Rapid bursts of task/habit edits coalesce into at most one extra rebuild after the in-flight run completes (`running` promise + `again` flag), bounded by a 10-second IPC timeout (`withTimeout`).
3. **One Writer for the Alarm Mirror (Android):**
   - On Android, the Kotlin plugin owns the JSON alarm mirror file so background receivers (`BOOT_COMPLETED`, `TIME_SET`, `TIMEZONE_CHANGED`, `MY_PACKAGE_REPLACED`) can re-arm `AlarmManager` without booting Rust or the WebView.
   - The WebView reads pending events (`takePendingEvents`) before recomputing the 7-day window (`buildReminderWindow`) and handing the full window back (`setWindow`).
4. **Hardened Local-First SQLite (`azu-db`):**
   - Opened in Rust (`Db::open_app`) *before* the WebView mounts.
   - Runs embedded SQL migrations after taking a raw pre-migration SQLite snapshot; if a migration fails or the database has a newer schema version, the database opens read-only instead of corrupting user data.
   - Enforces a SQLite authorizer (denying `ATTACH`, `VACUUM INTO`, DDL, `PRAGMA` writes, `load_extension`), explicit transaction handles (`tx_begin` / `tx_commit` / `tx_rollback`) with a 5-second idle reaper, and a separate read-only connection so reads never block on open write transactions.
5. **Capability-Gated IPC & No WebView File/Dialog Access:**
   - `apps/desktop-mobile/src-tauri/capabilities/default.json` grants only `core:default` and `azu-native:default`—no `fs`, `shell`, `opener`, or `dialog` permissions for the WebView.
   - Desktop file dialogs and Android SAF file descriptors are handled entirely inside Rust (`backup.rs`, `crates/tauri-plugin-azu-native`), keeping raw file descriptors and paths out of JavaScript.
6. **History-Backed Navigation Stack (`NavigationProvider`):**
   - Located in `packages/ui/src/navigation.tsx`.
   - Each opened sheet or sub-screen pushes a browser history entry (`window.history.pushState`), so Android's system back gesture (`popstate`) closes overlays first, then returns to the `Today` tab, and finally exits the app.

---

## 3. Important Files & Functions

| Layer | File | Key Symbols & Responsibility |
| :--- | :--- | :--- |
| **App Entry** | `apps/desktop-mobile/src/main.tsx` | `start()`: opens DB state, calls `ensureDeviceState`, wires `createReminderSync`, `createAzuApi`, `autoBackupIfDue`, and renders `<AzuApp />`. |
| **Reminder Sync** | `apps/desktop-mobile/src/app/reminder-sync.ts` | `createReminderSync()`: pulls `takePendingEvents()`, calls `applyFiringEvents()`, computes `buildReminderWindow()`, and pushes `setWindow()`. |
| **Android Bridge** | `apps/desktop-mobile/src/adapters/native.ts` | `native`, `androidNotifications`, `androidDevice`: invokes `plugin:azu-native\|*` commands for alarms, permissions, and tester share sheet. |
| **Windows Reminders** | `apps/desktop-mobile/src/adapters/windows-reminders.ts` | `createWindowsReminderPlugin()`, `windowsNotifications`: schedules 24h in-process timers and WebView2 `Notification` alerts, recording `delivered` events. |
| **UI Shell & Nav** | `packages/ui/src/App.tsx`, `navigation.tsx` | `Shell`, `OverlayView`, `NavigationProvider`: renders `Today`/`Habits`/`Projects`, floating Quick Add `+` button, `Ctrl+K` shortcut, and overlay stack. |
| **Design Tokens** | `packages/ui/src/tokens.ts`, `azu.css` | `tokens`, `--azu-*`: light and midnight-dark palettes (verified >= 4.5:1 WCAG AA by `tokens.test.ts`), mobile bottom bar + `@media (min-width: 840px)` desktop rail. |
| **Reminder Storage** | `packages/storage-sqlite/src/repositories/reminder-window.ts` | `applyFiringEvents()`, `buildReminderWindow()`: idempotently applies delivered/snoozed/dismissed/missed events and expands upcoming firings. |
| **Rust Host** | `apps/desktop-mobile/src-tauri/src/lib.rs` | `run()`, `db_query`, `db_exec`, `tx_begin`, `tx_commit`, `tx_rollback`, `db_status`: initializes `DbState` and registers IPC + backup commands. |
| **Native Plugin** | `apps/desktop-mobile/src-tauri/crates/tauri-plugin-azu-native/src/lib.rs` | `AzuNative`, `init()`: Rust bridge to Kotlin `AzuNativePlugin` for Android SAF descriptors (`createDocument`, `openDocument`, `pickFolder`, `createInFolder`). |

---

## 4. End-to-End Runtime Flows

### Startup & Migration Flow
1. Rust `azu_manager_lib::run()` resolves `app_data_dir()` and calls `Db::open_app("azu.sqlite", "snapshots", now_ms())`.
2. `azu-db` snapshots the existing database and runs embedded migrations before the WebView can issue queries.
3. Frontend `start()` calls `ensureDeviceState()`, triggers `autoBackupIfDue()`, runs initial `reminders.request()`, and mounts `<AzuApp />`.

### Task / Habit Write & Reminder Rebuild Flow
1. User adds or edits a task/habit in `QuickAddSheet` or `TaskEditorSheet` (or toggles completion in `TodayScreen` / `HabitsScreen`).
2. `createAzuApi` executes domain validation in `@azu/core` and writes the entity + `sync_changelog` row inside a Rust `tx_begin` -> `db_exec` -> `tx_commit` transaction.
3. `onRemindersMayChange` triggers `reminders.request()`:
   - On **Android**, Kotlin returns pending deliveries/snoozes (`takePendingEvents`), TypeScript updates `reminder_firings`, recomputes the 7-day window, and sends `setWindow` to Kotlin to re-arm `AlarmManager` and update the JSON mirror.
   - On **Windows**, `createWindowsReminderPlugin` clears old timers, schedules `setTimeout` timers for the next 24 hours, and dispatches OS notifications when `Notification.permission === 'granted'`.

### Backup Export / Import Flow
- **Android:** Rust calls `AzuNative` -> Kotlin `ACTION_CREATE_DOCUMENT` / `ACTION_OPEN_DOCUMENT` / `ACTION_OPEN_DOCUMENT_TREE` and streams `.azubackup` archives over detached file descriptors.
- **Windows:** Rust `backup.rs` opens the native system file dialog via `tauri_plugin_dialog` directly from Rust, validates archives against zip-slip/zip-bomb/schema rules, and retains the last 7 automatic folder backups.
