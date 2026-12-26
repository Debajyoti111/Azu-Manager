# Questline Plus

One paid tier, bought once for life ($9.99, no subscription), sold through Google Play in the Android app. There is no Questline server: Google Play knows which Google account bought it, signs that answer, and the app checks the signature. The free limits hold only in store versions: Google Play now, the Microsoft Store later. The apps from the website (GitHub releases) and the web app have everything and no limits, for good. Paying is a way to support Questline. A store version for Windows sells nothing itself; the phone brings Plus over (see [Plus on Windows](#plus-on-windows)).

## What is in it

`packages/core/src/engines/plus-engine.ts` holds the whole table (`FREE_LIMITS`, `PLUS_LIMITS`, `REWARD_LEVELS`). Change a limit there and the checks follow. The list on the Plus screen is in `packages/ui/src/plus/PlusScreen.tsx`.

| | Free | Plus |
| :--- | :--- | :--- |
| Profiles on a device | 1 | No limit |
| Projects | 2, and one more at levels 10, 20 and 30 | No limit |
| Diaries | 1, and one more at levels 10, 20 and 30 | No limit |
| Avatars | 3, and 12 more by level 50 | All 22 at once, 7 of them only in Plus |
| Picture frames | 9 by level 50 | All 14 at once, 5 of them only in Plus |
| Your own profile picture | No | Yes |
| Online sync (Drive, Supabase, Firebase) | No | Yes |
| Handwriting into text | No | Yes |
| Styles | Neon, light and dark | Neon and Minimal, light and dark |
| Activity history | 14 weeks | A year, longest run, best day |
| Files and pictures | 20 MB | 60 MB |
| AI assistants (Windows app) | No | Yes |
| Tasks, habits, notes, reminders, Wi-Fi sync, backups, export | Yes | Yes |

- **What is over a limit stays.** Someone with 8 projects and no Plus keeps and edits all 8, but cannot add a ninth. Extra profiles stay open, and a picture, avatar or frame someone already wears stays until they change it. Restoring from Trash, a backup or a sync is never refused. The same goes for files over 20 MB, and a profile that has the Minimal style keeps it until its owner switches away.
- **When Plus goes away**, by a refund or because the phone uses another Google account, everything works for 7 more days, and each start uploads what is waiting. Then online sync pauses. Nothing is deleted, here or online, and it goes on where it stopped when Plus is back.
- **Every version with limits has the same ones**, on Android and on Windows. Projects and diaries that arrive by sync or from a backup stay and can be edited; only adding more is refused.
- **AI assistants** connect only to the Windows app, so a store version for Windows needs Plus for them. Without it every request is refused. The connections people made are kept, and they can still remove them or turn access off. The Plus screen on Android does not mention assistants.
- **Offline** the last answer from Google Play counts, for as long as the phone is offline.
- **A free phone and a Windows PC** can still sync over Wi-Fi. The phone does not take part in online sync.

## Plus on Windows

This is for a Microsoft Store version, which does not exist yet. The Windows app from the website is free, has no limits and asks for no sign-in.

One purchase on Android covers any number of the buyer's PCs, without a server.

1. **On the phone**, someone with Plus opens the Plus screen or Settings, taps **Use Plus on Windows** and picks a Google account. The app saves the receipt that Google Play signed in its own hidden folder in that account's Drive (`appDataFolder`).
2. **On Windows**, they open **Already have Plus?** in the same places and sign in with that account. The app finds the receipt, checks Google's signature with the public licence key, and turns Plus on. The answer is kept, so Plus also works offline.
3. **After a refund** the phone removes the receipt the next time it is opened. The PC looks again when it is started or returned to, at most every 6 hours, and Plus ends 7 days after it finds the receipt gone. Signing out on the PC ends Plus there at once.

- This sign-in is optional and has nothing to do with online sync. People can sync with any other account or service. The sign-in works without Plus and never turns sync on.
- Google Play never tells an app which address bought something, so the app cannot refuse a wrong choice on the phone. What counts is that the phone and the PC use the same account.
- The licence key is the switch, as on Android. Built with `AZU_PLAY_LICENSE_KEY`, the Windows app has the free limits and accepts real receipts. Without it, everything is open. The release run builds the website's installer without the key, and builds the program again with the key for the Store package, once the Partner Center variables exist.
- The sign-in is sealed by Windows (DPAPI) or the Android Keystore, once for the device, not for each profile.

**A pretend purchase** takes the same way under its own label (`test`), so that people can try all of it. It counts only in the [Experimental build](#three-kinds-of-build), while **Preview the paid version** is on there. That build has everything anyway, so there is nothing to protect. The apps from the website contain no Plus screens and read no receipt. A build with the licence key never accepts a pretend one, and the Google Play build never reads any receipt.

## Levels and rewards

A day counts for 100 XP at most. Someone who reaches that every day gets to level 10 in 7 days, level 20 in 23 and level 30 in 45. Level 50 takes about 104 such days, and 100 is the highest level. The cap counts from 27 December 2026; XP from earlier days counts in full, and nobody goes down a level because of the new curve.

| Level | Reward |
| ---: | :--- |
| 10, 20, 30 | One more project and one more diary each |
| 30 | 30% off Plus, if the offer below exists |
| 2 to 50 | Avatars and frames at uneven levels. The list is in `packages/core/src/engines/looks-engine.ts`; it is the same for everyone, so synced devices agree |
| 50 | Ember and Orbit, the only animated avatar and frame without Plus |

Where nothing is limited (GitHub betas for Android, the web), every avatar and frame is open and levels earn ranks only.

The same art as separate files is in `brand/avatars/`. After changing a drawing, run `node scripts/export-avatars.mjs`.

A check inside an app can be removed by someone who rebuilds it. That is accepted: the alternative is a server.

## Three kinds of build

| | Website (GitHub, Questline) | Store | Experimental (GitHub, Azu-Manager) |
| :--- | :--- | :--- | :--- |
| Android command | `npm run android:release:apk` | `npm run android:release:play` | `npm run android:release:apk` |
| `AZU_PLAY_LICENSE_KEY` | Not set | Set | Not set |
| `AZU_EXPERIMENTAL` | Not set | Not set | `1` |
| Android package name | `com.azulul.azu` | `com.azublaze.questline` | `com.azulul.azu` |
| Plus | Everything is free, and Plus is not mentioned | On sale on Android; Windows takes it from the phone | Everything is free. **Preview the paid version** shows the paid one with pretend payments |

The build stops if both variables are set, so an app that sells Plus can never accept a pretend purchase.

**The Experimental build** is for testing, on Android and Windows. Push a tag such as `experimental-v0.1.0-beta.18` on the same commit as the normal release. The release run then makes a pre-release in this repository. The website reads only the latest release of the Questline repository, so it never offers this one. The build has the same package name and signing key as the normal app, so Google sign-in works without more setup. It therefore replaces the normal app and uses its data. To go back, install the normal app over it.

## Set up Google Play (once)

The store text, pictures and form answers are in [brand/google-play/listing.md](../brand/google-play/listing.md).

1. In [Play Console](https://play.google.com/console), create the app, and set up a payments profile so that Google can pay you. The first upload fixes the package name `com.azublaze.questline` for good.
2. Copy the licence key: **Monetize with Play**, **Monetization setup**, **Licensing**. It is public, not a secret. In GitHub add it as a repository *variable* named `PLAY_LICENSE_KEY` (Settings, Secrets and variables, Actions, Variables). Without it the release run makes no Google Play file.
3. Push a version tag. The release run then also makes `google-play-bundle`, an `.aab` file. If the tag came before the key, open **Actions**, **Release**, **Run workflow** instead: that makes only this file. Upload it to **Internal testing** and accept Play App Signing with a key made by Google.
4. Create one product: a **one-time product** with the id `questline_plus_lifetime`, $9.99, and activate it. The id must match exactly, and Google never lets you reuse or rename one. There is no subscription.
5. For the level 30 reward, open that product's buy purchase option and choose **Add offer**, **Discount**. Offer id `level-30`, 30% off, all regions, no end date. Save and activate it. Google cannot check a level, so the app picks this offer by its id and shows it only from level 30. Without the offer the app shows the full price and promises no discount.
6. Google signs the Play version with its own key, so Google Drive sign-in needs one more Android OAuth client in Google Cloud, in the same project as the others: package `com.azublaze.questline`, with the SHA-1 of the **app signing key** shown in Play Console.
7. Buy Plus once as a license tester, then promote the same build to **Closed testing**. A new personal developer account needs at least 12 testers who stay opted in for [14 days in a row](https://support.google.com/googleplay/android-developer/answer/14151465) before it can apply for production.

The limits are on in this build, so they are on for the closed test too. Give testers a promo code (below) if they should have Plus.

**Two keys.** The key in the GitHub secrets signs what you upload (the upload key). Google's key signs what people install. If the upload key is lost, Google can reset it, but the GitHub betas can then never be updated again. Keep a copy of the `.jks` file and its passwords outside this computer.

**Moving from a GitHub beta.** The Play version has its own package name, so a phone treats it as another app and installs it beside the beta. In the beta, make a backup (Profile, **Backups**) and save it outside the app. Install from Google Play, create a profile, restore the backup and check it. Then uninstall the beta, or every reminder rings twice. Drive sync finds the same online copy from both, because they share one Google Cloud project.

## Test without paying

**Without Google Play:** install the [Experimental build](#three-kinds-of-build) on the phone, open Profile, turn on **Preview the paid version** and buy Plus. No money moves. The buttons there show the app on the free version, on the day of a refund and a week later. To try Plus on Windows too, tap **Use Plus on Windows** on the phone after the pretend purchase. In the Experimental build for Windows, turn on **Preview the paid version** in Settings, then sign in with the same Google account under **Already have Plus?**.

**The real purchase, as yourself:** in Play Console open **Settings**, **License testing**, and add your own Gmail address. On a phone signed in with that address, Google's payment sheet offers a "Test card, always approves". Nothing is charged. To buy it again, refund and revoke the test order in Play Console first.

**Beta testers:** give them Plus for free with promo codes. In Play Console create a promotion for `questline_plus_lifetime`, up to 500 codes every quarter. They open the Plus screen, choose **Use a gift code** and enter it. The code gives them the real product, so it comes back on every device they sign in to.

## Where the code is

- `packages/core/src/engines/plus-engine.ts`: limits, what levels add, and the 7 days after a refund.
- `packages/core/src/engines/looks-engine.ts`: avatars and frames, and what unlocks each.
- `packages/core/src/engines/gamification-engine.ts`: the daily XP cap and the level curve.
- `packages/app-shell/src/plus.ts`: keeps the last answer from the store; the pretend shop of the Experimental build.
- `packages/app-shell/src/create-api.ts`, `cloud-sync.ts`: where limits are enforced.
- `packages/app-shell/src/plus-from-phone.ts`: Plus on Windows. `plus-receipt.ts` checks what the phone left.
- `apps/desktop-mobile/src-tauri/src/cloud/plus.rs`: the Google sign-in that carries the receipt.
- `packages/ui/src/plus/`: the Plus screen, the profile card and "this needs Plus".
- `apps/desktop-mobile/android-plugin/.../Billing.kt`: Google Play Billing.
