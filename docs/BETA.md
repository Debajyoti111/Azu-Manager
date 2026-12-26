# Questline closed beta

Version `0.1.0-beta.1`. Thank you for testing. Your data stays on your device.

## Install on Windows (10 or 11)

1. Download `Questline-Setup.exe` from the latest GitHub Release.
2. Run it. The installer is not code-signed yet, so Windows SmartScreen shows "Windows protected your PC".
3. Select **More info**, then **Run anyway**.
4. Follow the installer. Questline appears in the Start menu.

To update, run the new installer. Your data is kept.

## Install on Android (10 or newer)

1. On the phone, download `Questline.apk` from the latest GitHub Release.
2. Open the file. Android asks to allow installs from this source (your browser or file manager).
3. Turn on **Allow from this source**, go back, and select **Install**.
4. If Play Protect warns about an unknown app, select **More details**, then **Install anyway**.
5. Allow notifications and alarms when the app asks, so reminders ring.

Each update is signed with the same key, so it installs over the old version and keeps your data.

## Known limits

- Not in the Play Store or Microsoft Store. Updates are manual: download the new file.
- The Windows installer is unsigned, so SmartScreen warns on each new version.
- Google Drive sync is not ready ("coming soon" in Settings). Use backups to move data.
- Files in a project and pictures in logs: 10 MB each, 60 MB for one profile. Add a link for anything larger.
- Beta 10 stores new kinds of data. Update all your devices: one on beta 9 stops downloading until it is updated, and cannot open a beta 10 backup. Nothing is lost while it waits.
- Handwriting: turning it into text inside the app works on Android only and downloads about 20 MB the first time. Kept handwriting cannot be searched. Beta 10 shows it as a picture.
- There is no iPad app yet.
- No app lock yet.
- Some phones (Xiaomi, Samsung and others) stop background apps. If reminders are late, allow Questline to run in the background in the phone's battery settings.
- If you forget an account password, that account's data cannot be recovered. Make backups.
- Beta data formats can change. Keep a backup before you install a new beta.

## Report a bug

Open an issue at <https://github.com/Debajyoti111/Questline/issues>. Include:

- The app version (Settings → About) and your device: Windows version, or phone model and Android version.
- What you did, what you expected, and what happened.
- A screenshot if it helps.

Do not attach backups or other files that hold your personal data.

## For the owner: release signing

The Google Play build and Questline Plus are in [PLUS.md](PLUS.md).

### Android key

Make the upload key once and keep a safe copy. Every later update must use the same key.

```sh
keytool -genkeypair -keystore azu-release.jks -storetype PKCS12 -alias azu \
  -keyalg RSA -keysize 4096 -validity 10000
```

Local builds read `apps/desktop-mobile/src-tauri/gen/android/keystore.properties` (git ignores it):

```properties
storeFile=C:/path/outside/repo/azu-release.jks
storePassword=...
keyAlias=azu
keyPassword=...
```

Environment variables override the file: `AZU_KEYSTORE_FILE`, `AZU_KEYSTORE_PASSWORD`, `AZU_KEY_ALIAS`, `AZU_KEY_PASSWORD`. Then run `npm run android:release:apk`. Never commit a keystore or its passwords.

### GitHub secrets

Add these in the repository under Settings → Secrets and variables → Actions:

| Secret | Value |
| :--- | :--- |
| `ANDROID_KEYSTORE_BASE64` | The `.jks` file as base64 (`base64 -w0 azu-release.jks`, or `[Convert]::ToBase64String([IO.File]::ReadAllBytes("azu-release.jks"))` in PowerShell) |
| `ANDROID_KEYSTORE_PASSWORD` | Store password |
| `ANDROID_KEY_ALIAS` | Key alias, for example `azu` |
| `ANDROID_KEY_PASSWORD` | Key password |
| `QUESTLINE_RELEASE_TOKEN` | Fine-grained personal access token for the `Questline` repository only, with **Contents: Read and write**. It publishes the installers there. Make a new one before it expires. |

### Publish a release

1. Set the version in `package.json`, `apps/*/package.json`, `tauri.conf.json` and `src-tauri/Cargo.toml`. Raise `bundle.android.versionCode` in `tauri.conf.json` by 1.
2. Push a tag such as `v0.1.0-beta.1`. `.github/workflows/release.yml` builds both files and makes a GitHub Release in the public [Questline](https://github.com/Debajyoti111/Questline/releases) repository, which also holds the website. Every release, beta tags included, is marked as the latest release, so the install site's download links always get the newest build.

The release keeps stable asset names: `Questline-Setup.exe` and `Questline.apk`.

A tag such as `experimental-v0.1.0-beta.18` makes the Experimental build instead: a pre-release in this repository, for testing Questline Plus with pretend purchases ([PLUS.md](PLUS.md#three-kinds-of-build)).
