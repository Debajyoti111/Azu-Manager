# Google Play listing

Text and pictures for the store page, and suggested answers for the forms in Play Console. The order of the steps is in [docs/GOOGLE_PLAY.md](../../docs/GOOGLE_PLAY.md).

## Store listing

| Field | Value |
| :--- | :--- |
| App name (30 at most) | Questline |
| Short description (80 at most) | Planner for tasks, habits, projects and notes. You get XP for finishing them. |
| App or game | App |
| Category | Productivity |
| Website | https://questline.azublazestudios.com/ |
| Privacy policy | https://questline.azublazestudios.com/privacy.html |
| Contact email | The public address shown on the privacy policy |

### Full description (4,000 at most)

```text
Questline is a planner for Android and Windows. Your tasks and habits for today are in one list, in the order they happen. Tick one off and you get XP for it.

Habits can have days off. If you run on Monday, Wednesday and Friday, skipping Tuesday doesn't lower your habit's strength.

Anything too big for one task can be a project. Projects have a board (To do, Doing, Done) and milestones, and you can attach files, links and notes.

There are notes and diaries too. You can type, or write with a pen or a finger. The Android app can turn handwriting into text.

You can earn up to 100 XP a day, and there are 70 levels. Levels unlock avatars and picture frames, 36 in all, and the late ones are animated. If you do two habits and clear your list every day, you'll reach level 70 in about five months.

You can set a reminder for any time. Reminders still work after the phone restarts.

You don't need an account. Questline saves your tasks on your phone and works offline. To use it on a phone and a PC, sync them over your Wi-Fi, or through your Google Drive with encryption. If you run a Supabase or Firebase project, that works as well. You can also save everything to a backup file.

There are five styles to pick from, each light or dark. You can use your own photo, and you can keep separate profiles, say for work and home.

The app is free and has no ads. There's a tip button if you want to support it. Tips don't unlock anything.

One person makes Questline. If something breaks or annoys you, write to the contact address on this page.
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
