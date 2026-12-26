<p align="center">
  <img src="brand/google-play/feature-graphic-1024x500.png" alt="Questline: level up your day" width="820">
</p>

# Questline (Azu Manager)

The source code of Questline, a planner by AzuBlazeStudios that puts tasks, habits, projects and diaries on one line and gives XP for finishing them. "Azu Manager" is the older working name. It lives on in this repository, the `@azu/*` packages and the app id.

- **Website:** <https://questline.azublazestudios.com/>
- **Downloads:** [Questline releases](https://github.com/Debajyoti111/Questline/releases/latest), for Windows 10 or 11 (64-bit) and Android 10 or newer
- **Bug reports:** [Questline issues](https://github.com/Debajyoti111/Questline/issues)

The website and the installers are in the public [Questline](https://github.com/Debajyoti111/Questline) repository. The `site/` folder here only forwards the old address.

## Where things stand

| Target | State |
| :--- | :--- |
| Android | Public beta, installed from an APK. The Google Play version is being prepared and is not available yet |
| Windows | Public beta. The installer is not code-signed yet |
| Web | The same screens in a browser, for development. Not published, and without sync or assistant access |

The current version is in [package.json](package.json).

## What the app does

- **Today and habits:** one timeline for the day, reminders and alarms, planned days off, XP, levels and streaks.
- **Projects:** a page for each project with a board, milestones, files, links and logs.
- **Logs:** notes and diaries with formatting, pictures and handwriting. On Android, handwriting can be turned into text on the device.
- **Phones, tablets and PCs:** the layout adapts to the screen.
- **Wi-Fi sync:** scan a QR code to sync two devices directly, with no server.
- **Online sync:** end-to-end encrypted, through the user's own Google Drive, Supabase or Firebase ([setup](docs/BYO_STORAGE.md)).
- **AI assistants, Windows only:** a local MCP server that is off until the user turns it on ([details](docs/AGENT_ACCESS.md)).

Data is stored on the device in SQLite. There is no Questline server.

**Questline Plus** will be a single $9.99 purchase for life, with no subscription. It is not on sale yet. The apps from the website have everything for free and stay that way; Plus is for the store versions. The limits are in [plus-engine.ts](packages/core/src/engines/plus-engine.ts) and the setup is in [docs/PLUS.md](docs/PLUS.md).

## How the code is laid out

An npm workspace in strict TypeScript, with React for the screens, and Tauri 2 (Rust, plus a Kotlin plugin on Android) around them.

| Folder | What it holds |
| :--- | :--- |
| `packages/core` | The rules of the app: entities, services, XP, scheduling, Plus limits. No runtime dependencies |
| `packages/storage-sqlite` | Database schema, migrations and repositories |
| `packages/ui` | The React screens. They reach data only through interfaces |
| `packages/app-shell` | Connects core, storage and screens for both apps |
| `apps/desktop-mobile` | The Windows and Android app |
| `apps/desktop-mobile/src-tauri/crates` | Rust parts: `azu-db` (SQLite), `azu-sync` (Wi-Fi sync), `azu-cloud` (online sync), `azu-agents` (assistant access) and `tauri-plugin-azu-native` (Android reminders and files) |
| `apps/desktop-mobile/android-plugin` | The Kotlin side of the Android plugin |
| `apps/web` | The browser version |
| `brand` | Logo files and store pictures. `npm run icons` makes the logos and app icons |

Dependencies point inward: `core` never imports React, the browser or Tauri. ESLint enforces this.

## Run it

You need Node.js 24 or newer. The browser version needs nothing else:

```sh
npm ci
npm run dev --workspace apps/web
```

Open <http://localhost:5180>.

For the Windows app, also install stable Rust and the [Tauri requirements](https://v2.tauri.app/start/prerequisites/). Then run this in Git Bash (Windows PowerShell drops the inner quotes):

```sh
npm run tauri --workspace apps/desktop-mobile -- dev --config '{"identifier":"com.azulul.azu.dev"}'
```

> [!WARNING]
> Keep the `--config` part. Without it, a local build has the same app id as an installed Questline and opens your real data.

For Android, also install JDK 21, Android SDK platform 36 with build tools 36.0.0, NDK 29.0.14206865 and the Rust Android targets, and set `ANDROID_HOME` and `NDK_HOME`. [ci.yml](.github/workflows/ci.yml) shows the exact setup.

Google Drive sync stays hidden in local builds until you add OAuth client ids. See [google-oauth.env.example](apps/desktop-mobile/src-tauri/google-oauth.env.example).

## Commands

| Command | What it does |
| :--- | :--- |
| `npm run check` | Type check, lint and tests. Run it before you push |
| `npm run test:rust` | Tests of the Rust crates |
| `npm run android:build` | Debug APK |
| `npm run android:release:apk` | Signed APK. Needs a signing key |
| `npm run android:release:play` | The bundle for Google Play ([docs/PLUS.md](docs/PLUS.md)) |
| `npm run desktop:build:gnullvm` | Windows build on a PC without Microsoft's C++ tools |

## Branches and releases

Work on a branch and open a pull request. CI runs the checks and builds the Windows and Android apps.

Pushing a version tag such as `v0.1.0-beta.18` builds both installers and publishes them on the Questline releases page. [docs/BETA.md](docs/BETA.md) has the steps and the signing setup.

There are two Android package names. The GitHub betas are `com.azulul.azu`, and the Google Play version will be `com.azublaze.questline`. A phone treats them as two separate apps.

## Read more

- [AGENTS.md](AGENTS.md): the engineering rules for people and AI agents
- [docs/DESIGN.md](docs/DESIGN.md): the full design, with the reasons behind it
- [docs/AGENT_ACCESS.md](docs/AGENT_ACCESS.md): assistant access, its tools and its limits
- [docs/BYO_STORAGE.md](docs/BYO_STORAGE.md): sync through Supabase or Firebase
- [docs/PLUS.md](docs/PLUS.md): Questline Plus and Google Play
- [docs/BETA.md](docs/BETA.md): installing, signing and releasing

## Licence

Copyright (C) 2026 AzuBlazeStudios

Questline is free software. You can use, change and share it under the GNU General Public License, version 3 only (`GPL-3.0-only`). If you distribute the app or a changed version, you must pass on the source code under the same licence. It comes with no warranty. The full text is in [LICENSE](LICENSE).

These files come from other projects and keep their own licences:

| Files | Licence |
| :--- | :--- |
| Orbitron and Oxanium fonts, in `packages/ui/src/fonts` | SIL Open Font License 1.1, with the texts beside them |
| Gradle wrapper, in `apps/desktop-mobile/src-tauri/gen/android` | Apache-2.0 |
| Other generated Android project files in that folder, from the Tauri template | Apache-2.0 or MIT |
| `frontend-design`, in `.agents/skills` | Apache-2.0, text in its folder |
| `animate`, `animation-performance`, `find-animation-opportunities`, `gestures`, `mobile-native` and `review-animations`, in `.agents/skills` | MIT, texts in their folders |
| `vercel-react-best-practices`, `vercel-react-view-transitions` and `web-design-guidelines`, in `.agents/skills` | MIT, by Vercel |

The npm, Rust and Android libraries that the build downloads also keep their own licences. On Android, some of them are not open source: Google Play Billing, Google Play services and ML Kit.
