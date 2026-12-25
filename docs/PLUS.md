# Questline Plus

One paid tier, sold through Google Play in the Android app. There is no Questline server: Google Play knows which Google account bought it, signs that answer, and the app checks the signature. Windows and the web have nothing to buy and no limits.

## What is in it

`packages/core/src/engines/plus-engine.ts` holds the whole table (`FREE_LIMITS`, `PLUS_LIMITS`). Change a limit there and the checks follow. The list on the Plus screen is in `packages/ui/src/plus/PlusScreen.tsx`.

| | Free | Plus |
| :--- | :--- | :--- |
| Projects | 5 | No limit |
| Diaries | 1 | No limit |
| Online sync (Drive, Supabase, Firebase) | No | Yes |
| Handwriting into text | No | Yes |
| Styles | Neon, light and dark | Neon and Minimal, light and dark |
| Activity history | 14 weeks | A year, longest run, best day |
| Files and pictures | 20 MB | 60 MB |
| AI assistants (Windows app) | No, once Plus is sold on Windows | Yes |
| Tasks, habits, notes, reminders, Wi-Fi sync, backups, export | Yes | Yes |

- **What is over a limit stays.** Someone with 8 projects and no Plus keeps and edits all 8, but cannot add a ninth. Restoring from Trash, a backup or a sync is never refused. The same goes for files over 20 MB, and a profile that has the Minimal style keeps it until its owner switches away.
- **When Plus ends** everything works for 7 more days, and each start uploads what is waiting. Then online sync pauses. Nothing is deleted, here or online, and it goes on where it stopped when Plus is back.
- **AI assistants** connect only to the Windows app, which does not sell Plus, so they are free there today. The Plus screen on Android does not mention them. The check (`agentAccess`) is in place for when Windows sells Plus.
- **Offline** the last answer from Google Play counts: always for lifetime, 30 days for a subscription.
- **A free phone and a Windows PC** can still sync over Wi-Fi. The phone does not take part in online sync.

A check inside an app can be removed by someone who rebuilds it. That is accepted: the alternative is a server.

## Two kinds of Android build

| | Beta (GitHub) | Google Play |
| :--- | :--- | :--- |
| Command | `npm run android:release:apk` | `npm run android:release:play` |
| `AZU_PLAY_LICENSE_KEY` | Not set | Set |
| Plus | Everything is free. Profile, **Try Questline Plus** shows the paid version with pretend payments | On sale |

## Set up Google Play (once)

The store text, pictures and form answers are in [brand/google-play/listing.md](../brand/google-play/listing.md).

1. In [Play Console](https://play.google.com/console), create the app, and set up a payments profile so that Google can pay you. The first upload fixes the package name `com.azulul.azu` for good.
2. Copy the licence key: **Monetize with Play**, **Monetization setup**, **Licensing**. It is public, not a secret. In GitHub add it as a repository *variable* named `PLAY_LICENSE_KEY` (Settings, Secrets and variables, Actions, Variables). Do this before the tag: without it the release run makes no Google Play file.
3. Push a version tag. The release run then also makes `google-play-bundle`, an `.aab` file. Upload it to **Internal testing** and accept Play App Signing with a key made by Google.
4. Create the products. The ids must match exactly, and Google never lets you reuse or rename one.
   - **Subscription** `questline_plus`, with two auto-renewing base plans: `monthly` (1 month, $2.99) and `quarterly` (3 months, $5.99).
   - **One-time product** `questline_plus_lifetime`, $9.99.
   - Activate each of them.
5. Google signs the Play version with its own key, so Google Drive sign-in needs one more Android OAuth client in Google Cloud: package `com.azulul.azu`, with the SHA-1 of the **app signing key** shown in Play Console.
6. Buy each plan once as a license tester, then promote the same build to **Closed testing**. A new personal developer account needs at least 12 testers who stay opted in for [14 days in a row](https://support.google.com/googleplay/android-developer/answer/14151465) before it can apply for production.

The limits are on in this build, so they are on for the closed test too. Give testers a promo code (below) if they should have Plus.

**Two keys.** The key in the GitHub secrets signs what you upload (the upload key). Google's key signs what people install. If the upload key is lost, Google can reset it, but the GitHub betas can then never be updated again. Keep a copy of the `.jks` file and its passwords outside this computer.

**Moving from a GitHub beta.** The two versions have different signatures, so the Play version cannot install over a beta. In the beta, make a backup (Profile, **Backups**) and save it outside the app. Uninstall the beta, install from Google Play, create a profile, then restore the backup. Uninstalling without a backup erases everything on that phone.

## Test without paying

**Without Google Play:** in any beta, open Profile, turn on **Preview the paid version** and buy a plan. No money moves. The buttons there show the app on the free version, on the day a plan ends and a week later.

**The real purchase, as yourself:** in Play Console open **Settings**, **License testing**, and add your own Gmail address. On a phone signed in with that address, Google's payment sheet offers a "Test card, always approves". Nothing is charged. A monthly plan then renews every 5 minutes and a 3-month plan every 10, six times at most, so you can watch one end. To buy lifetime again, refund and revoke the test order in Play Console first.

**Beta testers:** give them lifetime for free with promo codes. In Play Console create a promotion for `questline_plus_lifetime`, up to 500 codes every quarter. They open the Plus screen, choose **Use a gift code** and enter it. The code gives them the real product, so it comes back on every device they sign in to.

## Where the code is

- `packages/core/src/engines/plus-engine.ts`: limits, the 7 days, offline rules.
- `packages/app-shell/src/plus.ts`: keeps the last answer from the store; the pretend shop.
- `packages/app-shell/src/create-api.ts`, `cloud-sync.ts`: where limits are enforced.
- `packages/ui/src/plus/`: the Plus screen, the profile card and "this needs Plus".
- `apps/desktop-mobile/android-plugin/.../Billing.kt`: Google Play Billing.
