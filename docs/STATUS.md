# Build status

Last updated 2026-12-12. Branch: `claude/project-thread-hc3dpi`.

## Built and checked

| Area | What works | How it was checked |
| :--- | :--- | :--- |
| Phase 1, Android | Every Phase 1 screen, reminders and alarms, backups, onboarding | Android 16 emulator: an alarm rang with the app closed, snooze, re-arm after a reboot, 16 KB pages |
| Android release | Signed APK and AAB (`npm run android:release`), R8 on | The release APK runs on the emulator; the Kotlin plugin still answers |
| Phase 2, Windows | Reminders as scheduled toasts (they show with the app closed); alarms loop with Snooze and Dismiss; backups through the file dialog | Real toasts scheduled through the app's Rust code left the schedule on time |
| Web (Phase 8) | The same screens on SQLite in the browser, backups, reminders while a tab is open, installable PWA | Browser checks: export, restore, upgrade of an existing database |
| Design | Card layout, icons, sidebar, sticky header, sheet motion, themes and accents, Escape and Ctrl+K / Ctrl+F | Screenshots on desktop and phone sizes, light and dark |
| Later phases | Trash, search, activity heatmap, milestones, notes, quick-add `#project` and `!alarm` | Unit and SQLite integration tests |
| Sync (Phase 7) | Outbox reader and a last-writer-wins merge, ready for a transport | Two simulated devices converge in tests |

Not built: the AI assistant (Phase 6, skipped on purpose), attachments and the vault, encrypted backups, Merge import, app lock, Windows MSI and updater.

## Placeholders the owner must replace

1. **Android upload key.** `scripts/android-placeholder-key.sh` made a throwaway key in `~/.azu-keys`. `gen/android/keystore.properties` points at it and git ignores the file. Make the real upload key, point `keystore.properties` at it, and keep a safe copy. Play ties the app to this key for good.
2. **Google Drive sync.** Sync needs a Google OAuth client ID for Android, Windows and the web. Until there is one, Settings shows "Connect Google Drive (coming soon)".
3. **Windows signing.** The exe is unsigned. A code-signing certificate is needed before an MSI or the updater can ship.

## Needs a real device

- Alarms on a Xiaomi or Samsung phone, which stop background apps.
- How a Windows alarm toast looks and sounds, and whether Focus mode lets it through.
