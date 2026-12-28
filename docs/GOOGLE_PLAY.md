# Google Play

Questline is free on every platform, with everything in it and nothing to unlock with money. The Google Play version is the same app as the one from the website. Three things differ, and one build switch, `AZU_GOOGLE_PLAY=1`, sets them all:

| | Website (GitHub, Questline) | Google Play |
| :--- | :--- | :--- |
| Command | `npm run android:release:apk` | `npm run android:release:play` |
| Package name | `com.azulul.azu` | `com.azublaze.questline` |
| A tip goes through | The tip box on the website, any amount | Google Play, $1, $5 or $10 |
| The date of the first use | In the app's data, backups and sync | Also in Google's Block Store |

Google Play does not allow an app to lead people to another way to pay, directly or through a link to a page that does. So the Play version never opens the website's home page, and it opens the privacy policy and the terms with `?from=play`, which leaves out their links to the rest of the site. Keep it that way when you add a link to the app.

## Tips

A tip is a thank you. It unlocks nothing, and the app keeps nothing about it except, on the device, that there was one.

- The **Tip** button is at the top of each tab on a phone and in the sidebar on a wide screen. There is also a card on Profile.
- A small card on Today asks for a tip. It first shows when someone opens the app at least a day after the first time (or after the update that brought tips), then at most once every 30 days, and never again after a tip. The app cannot see tips given on the website, so the card has an **I already did** button. `packages/app-shell/src/tips.ts` holds these rules.
- In the Play version all of this stays hidden until Google Play offers at least one of the products below. The app can therefore be published before payments are approved.

## The first use

The app records since when someone has used it (DESIGN.md, "First use"). This version also hands that date, and nothing else, to Google's [Block Store](https://developer.android.com/identity/block-store) at every start, and asks for it back. The earliest date wins.

- It survives uninstalling when Google backup is on (**Settings**, **Google**, **Backup**), and can come back on a new phone that is set up from a backup of the old one.
- The copy in Google's cloud is made only when it is end-to-end encrypted, which needs a screen lock. Without one the date stays on the phone. The privacy policy and the Data safety answers rely on this, so keep it.
- It fails without a message to the person when Google Play services is missing, and is tried again at the next start.

To test it, install the app, open a profile, uninstall, install again and look at the `xp_awards` rows whose `source_key` starts with `first-use:`.

## Set up Google Play (once)

The store text, pictures and form answers are in [brand/google-play/listing.md](../brand/google-play/listing.md).

1. In [Play Console](https://play.google.com/console), create the app. The first upload fixes the package name `com.azublaze.questline` for good.
2. Push a version tag. The release run also makes `google-play-bundle`, an `.aab` file. To make only this file, open **Actions**, **Release**, **Run workflow**. Upload it to **Internal testing** and accept Play App Signing with a key made by Google.
3. Google signs the Play version with its own keys, so Google Drive sign-in needs more Android OAuth clients in Google Cloud, in the same project as the others, all for the package `com.azublaze.questline`. With quantum-ready signing there are [three keys](https://support.google.com/googleplay/android-developer/answer/9842756), and which one counts depends on the phone's Android version. Make one client for each SHA-1 on the **App signing** page: the classical key, the post-quantum key and the previous key. The upload key is not one of them. When Google refuses a sign-in, the app shows a SHA-1 it was signed with; check that it is registered.
4. Promote the same build to **Closed testing**. A new personal developer account needs at least 12 testers who stay opted in for [14 days in a row](https://support.google.com/googleplay/android-developer/answer/14151465) before it can apply for production.
5. Tips need a payments profile that Google has verified. Once it is, create three **one-time products** and activate them. The ids must match exactly, and Google never lets you reuse or rename one:

   | Product id | Price | Name |
   | :--- | :--- | :--- |
   | `questline_tip_1` | $1 | Small tip |
   | `questline_tip_5` | $5 | Medium tip |
   | `questline_tip_10` | $10 | Large tip |

   People see the price in their own currency, as Google sets it. A tip can be given again, because the app marks it as used right away. No new app version is needed when the products go live.

**Symbols.** The bundle also holds the function names of the app's native library, so that crash reports in Play Console are readable. Only Play Console gets them; phones download the same small library as before. `scripts/check-symbols.sh` checks both in the release run. Google's own libraries for scanning and handwriting come without symbols.

**Two keys.** The key in the GitHub secrets signs what you upload (the upload key). Google's key signs what people install. If the upload key is lost, Google can reset it, but the GitHub betas can then never be updated again. Keep a copy of the `.jks` file and its passwords outside this computer.

**Moving from a GitHub beta.** The Play version has its own package name, so a phone treats it as another app and installs it beside the beta. In the beta, make a backup (Profile, **Backups**) and save it outside the app. Install from Google Play, create a profile, restore the backup and check it. Then uninstall the beta, or every reminder rings twice. Drive sync finds the same online copy from both, because they share one Google Cloud project.

**Try a tip without paying.** In Play Console open **Settings**, **License testing**, and add your own Gmail address. On a phone signed in with that address, Google's payment sheet offers a "Test card, always approves". Nothing is charged.

## Levels and what they unlock

A day counts for 100 XP at most. The XP to reach level `l` is `9000 × ((l − 1) / 69)^1.5`, and 70 is the highest level.

| Level | 10 | 20 | 30 | 50 | 70 |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Days at 100 XP a day | 5 | 13 | 25 | 54 | 90 |
| Days at 60 XP a day, such as two habits and a cleared day | 8 | 22 | 41 | 90 | 150 |

Every version unlocks the same avatars and frames at the same levels, so synced devices agree. The still ones come up to level 40 and the animated ones from 42 to 70. The list is in `packages/core/src/engines/looks-engine.ts`. What someone already wore when levels began to count stays theirs, also after they take it off.

The same art as separate files is in `brand/avatars/`. After changing a drawing, run `node scripts/export-avatars.mjs`.

## What Questline Plus left behind

Betas 14 to 18 had a paid tier, Questline Plus, that was never on sale. Its settings on a device are ignored. Betas 17 and 18 could save a receipt in the app's hidden Google Drive folder; nothing reads it now, and it does no harm there.

## Where the code is

- `packages/app-shell/src/tips.ts`: when to ask for a tip.
- `packages/ui/src/tips/`: the button, the card, the reminder and the tip sheet.
- `apps/desktop-mobile/android-plugin/.../Tips.kt`: Google Play Billing.
- `packages/core/src/engines/gamification-engine.ts`: the daily XP cap and the level curve.
- `packages/core/src/engines/looks-engine.ts`: avatars and frames, and the level of each.
