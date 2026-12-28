# Google Play listing

Text and pictures for the store page, and suggested answers for the forms in Play Console. The order of the steps is in [docs/GOOGLE_PLAY.md](../../docs/GOOGLE_PLAY.md).

## Store listing

| Field | Value |
| :--- | :--- |
| App name (30 at most) | Questline |
| Short description (80 at most) | Plan tasks, habits, projects and notes. Earn XP as you get things done. |
| App or game | App |
| Category | Productivity |
| Website | https://questline.azublazestudios.com/ |
| Privacy policy | https://questline.azublazestudios.com/privacy.html |
| Contact email | The public address shown on the privacy policy |

### Full description (4,000 at most)

```text
Questline puts your tasks, habits, projects and notes on one line. Finish something and the line lights up, you earn XP, and tomorrow is easier to start.

YOUR DAY ON ONE LINE
See today's tasks and habits in order. Tick them off one by one and follow your progress through the day.

HABITS THAT ALLOW DAYS OFF
Choose the days that count. A planned day off does not break your streak.

PROJECTS IN ONE PLACE
Each project keeps its board, milestones, files, links and logs together.

NOTES, DIARIES AND LOGS
Write by typing or by hand with a pen or finger. Add pictures and links. Keep a diary next to your plans.

LEVELS AND XP
Finished tasks and habits give you XP and raise your level, up to 70. Along the way you unlock 22 avatars and 14 picture frames, and the ones from level 42 on are animated. Two habits a day and a cleared list take you to the top in about five months.

REMINDERS
Set a reminder for the exact time you need it. Reminders come back after your phone restarts.

YOUR DATA STAYS YOURS
There is no Questline account and no sign-up. Pick a name and start. What you write is stored on your device, and the app works offline. There are no ads.

MOVE BETWEEN DEVICES
Sync your phone and your Windows PC directly over your own Wi-Fi, or turn on encrypted online sync through your own Google Drive, Supabase or Firebase. You can also save a backup file and restore it anywhere.

MAKE IT YOURS
Use your own photo or an avatar you earned, pick the Neon or the Minimal style, light or dark, and keep separate profiles for work and home. Handwriting can be turned into text on your phone.

COMPLETELY FREE
Everything is included: as many projects, diaries and profiles as you like, and nothing to unlock with money. If you enjoy the app you can leave a tip. A tip is a thank you and unlocks nothing.
```

## Pictures

| Where in Play Console | Files |
| :--- | :--- |
| App icon, 512 x 512 | `icon-512.png` |
| Feature graphic, 1024 x 500 | `feature-graphic-1024x500.png` |
| Phone screenshots | `phone/`, 8 pictures |
| 7-inch tablet screenshots | `tablet-7-inch/`, 8 pictures |
| 10-inch tablet screenshots | `tablet-10-inch/`, 8 pictures |

The screenshots show sample data. Upload them in the order of their numbers.

Alt text for each picture (140 characters at most):

| Picture | Alt text |
| :--- | :--- |
| `1-today` | Today screen with tasks and habits on one line, 3 of 8 done and 50 of 100 XP |
| `2-handwriting` | A handwritten note with a sketch of a home page, and the pen, marker and colour tools |
| `3-avatars-and-frames` | Avatars and picture frames with the levels that unlock them |
| `4-dark-and-light` | The Today screen, half in dark colours and half in light colours |
| `5-habits` | Habits with the last seven days, planned days off and a strength for each |
| `6-project` | A project with its milestones on a road to the goal and the next tasks |
| `7-diary` | A diary page with typed text and a handwritten drawing |
| `8-add` | A new task typed as "Dinner with Noor tomorrow 7pm" with its date and time filled in |

## App content

| Form | Answer |
| :--- | :--- |
| Privacy policy | The address above |
| Ads | No, the app has no ads |
| App access | All functions are available without special access. Note for the reviewer: "Type any username to create a local profile. No account is needed. Everything is free. The Tip button offers optional tips that unlock nothing. It stays hidden until the tip products are active." |
| Content rating | Category: utility, productivity or other. Violence, sex, language, drugs, gambling: No. People cannot talk to each other or share content in the app: No. Digital purchases: Yes |
| Target audience | 13 to 15, 16 to 17, 18 and over. Do not pick a group under 13: the privacy policy says the app is not for them |
| Advertising ID | No |
| Government, financial, health, news | No, or none of these |
| Full-screen intent, if asked | Used for reminders the user sets. Do not ask for it to be granted in advance: the app asks the user itself, in Profile |

## Data safety

First questions: the app collects data, **Yes**. All of it is encrypted in transit, **Yes**. Account creation: the app **does not** let people create an account (a profile is only a name on the device). A way to ask for deletion: **No**, because there is no Questline server. People delete their data in the app, and the online copy in their own Google Drive.

| Data type | Collected | Shared | Required or optional | Purpose | Why |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Device or other IDs | Yes | No | Required | Analytics | Google ML Kit, installation ID |
| App info and performance: Diagnostics | Yes | No | Required | Analytics | Google ML Kit, performance and error codes |
| App activity: App interactions | Yes | No | Required | Analytics | Google ML Kit, which feature was used |
| Personal info: Email address | Yes | No | Optional | App functionality, Account management | Sign-in to the person's own Supabase or Firebase project |
| Personal info: User IDs | Yes | No | Optional | App functionality | Username and random IDs beside the encrypted sync files |

Tasks, notes, files and pictures are left out on purpose. They leave the phone only when the person turns sync on, and then end-to-end encrypted, which Google does not count as collected. ML Kit's part follows Google's own [ML Kit data disclosure](https://developers.google.com/ml-kit/android-data-disclosure). Update these answers whenever the privacy policy changes.
