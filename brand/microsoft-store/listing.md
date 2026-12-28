# Microsoft Store listing

Text, pictures and answers for each page of the submission in Partner Center, in its order. How the package is made is in [docs/MICROSOFT_STORE.md](../../docs/MICROSOFT_STORE.md).

## Pricing and availability

| Field | Value |
| :--- | :--- |
| Markets | All |
| Audience | Public |
| Discoverability | Make this product available and discoverable in the Microsoft Store |
| Schedule | As soon as possible, never stop |
| Base price | Free |
| Free trial | No free trial |

## Properties

| Field | Value |
| :--- | :--- |
| Category | Productivity |
| Does it access, collect or transmit personal information? | Yes |
| Privacy policy URL | https://questline.azublazestudios.com/privacy.html |
| Website | https://questline.azublazestudios.com/ |
| Support contact | https://github.com/Debajyoti111/Questline/issues |

Product declarations:

| Declaration | Tick it? | Why |
| :--- | :--- | :--- |
| Users can make purchases, without the Microsoft Store commerce system | **Yes** | Tips go through BuyATreat (Razorpay) in the browser |
| Tested to meet accessibility guidelines | No | It has not been tested for that |
| Can be installed to alternate drives | Yes | |
| Windows can include its data in automatic backups to OneDrive | **No** | The privacy policy says that data stays on the device unless the person turns sync on |
| Supports pen and ink input | Yes | Handwritten notes |
| Incorporates generative AI features | No | The app has none. An assistant that the person connects is another program |

## Age ratings

| Question | Answer |
| :--- | :--- |
| Type of app | Utility, productivity, communication or other, not a game |
| Violence, fear, sexuality, language, drugs, gambling, crude humour | No |
| People can talk to each other or share content through the app | No |
| Shares the person's location with others | No |
| Digital purchases | No. A tip buys nothing. If the form asks about any payment of real money, answer yes and name the optional tip |
| Unrestricted internet access or a web browser | No |

Expect a rating for everyone, or 3+.

## Packages

Upload `Questline.msix`. Device family: Windows 10/11 Desktop only.

## Store listing, English (United States)

**Product name:** Questline

**Short description** (270 at most)

```text
A planner for tasks, habits, projects and notes. The day is one list, you get XP for what you finish, and habits can have days off. Works offline, without an account or ads.
```

**Description** (10,000 at most)

```text
Questline is a planner for Android and Windows. Your tasks and habits for today are in one list, in the order they happen. Tick one off and you get XP for it.

Habits can have days off. If you run on Monday, Wednesday and Friday, skipping Tuesday doesn't break your streak.

Anything too big for one task can be a project. Projects have a board (To do, Doing, Done) and milestones, and you can attach files, links and notes.

There are notes and diaries too. You can type, or write with a pen.

You can earn up to 100 XP a day, and there are 70 levels. Levels unlock avatars and picture frames, 36 in all, and the late ones are animated. If you do two habits and clear your list every day, you'll reach level 70 in about five months.

You can set a reminder for any time. Windows shows it even when Questline is closed.

You don't need an account. Questline saves your tasks on this PC and works offline. To use it on a PC and a phone, sync them over your Wi-Fi, or through your Google Drive with encryption. If you run a Supabase or Firebase project, that works as well. If you uninstall Questline, Windows deletes its data too, so save a backup file first.

There are five styles to pick from, each light or dark. You can use your own photo, and you can keep separate profiles, say for work and home.

If you use an assistant that supports MCP, you can let it read and change your tasks. This is off until you turn it on, and you choose what it may do.

The app is free and has no ads. There's a tip button if you want to support Questline. It opens the website in your browser, and you pay in Indian rupees. Tips don't unlock anything.

One person makes Questline. If something breaks or annoys you, write to the contact address on this page.
```

**What's new in this version:** leave empty for the first submission.

**Product features** (one per line, 200 characters at most)

```text
Today's tasks and habits in one list, in order
Habits with planned days off that do not break a streak
Projects with a board, milestones, files, links and logs
Notes and diaries, typed or handwritten with a pen
70 levels, 22 avatars and 14 picture frames to earn
Reminders and alarms, also when the app is closed
Works offline, with no account and no ads
Direct Wi-Fi sync with the Android app
Encrypted online sync through your own storage
Backup files you can restore on any device
Five styles, each light or dark
```

**Search terms** (7 at most)

```text
tasks
habit tracker
planner
to do list
project planner
diary
notes
```

**Copyright:** © 2026 AzuBlazeStudios

**Additional license terms:** GNU General Public License version 3, https://www.gnu.org/licenses/gpl-3.0.html

**Developed by:** AzuBlazeStudios

### Pictures

Screenshots, 1920 x 1080, in the order of their numbers from `screenshots/`. They show sample data. Captions, if you want them:

| File | Caption |
| :--- | :--- |
| `1-today.png` | Your day on one line |
| `2-habits.png` | Habits that allow days off |
| `3-projects.png` | Every project at a glance |
| `4-project.png` | Milestones show the road ahead |
| `5-logs.png` | Notes and diaries next to your plans |
| `6-diary.png` | A few lines a day |
| `7-add.png` | Type it the way you say it |
| `8-levels.png` | Earn XP and unlock avatars and frames |
| `9-light.png` | Or keep it light and minimal |

Store logo, 1:1 app tile icon, 300 x 300: `../microsoft-store-300.png`. The other logos are for games and Xbox.

## Submission options

**Why the app needs `runFullTrust`**

```text
Questline is a desktop (Win32) application built with Tauri: a Rust program that shows its interface in WebView2. It is packaged as MSIX with the entry point Windows.FullTrustApplication, which needs runFullTrust. The app uses it to run as a normal desktop program, keep its SQLite database, open and save files the user picks, schedule reminders, and sync with the user's own phone over the local network when the user asks for it. It does not need administrator rights and does not change system settings.
```

**Notes for certification**

```text
No account is needed. At the first start, pick a style, type any username (for example tester) and a nickname, pick a picture, and the app opens. A password is optional.

If the version of Questline from our website is installed on the same PC, the first start offers to copy its profiles. On a clean PC this does not appear.

Payments: everything in the app is free. The Tip button opens https://questline.azublazestudios.com/#tip in the default browser, where people can give a voluntary tip through BuyATreat, which uses Razorpay. A tip unlocks nothing and gives nothing in return.

Optional features that are off at first: online sync (needs the user's own Google Drive, Supabase or Firebase), Wi-Fi sync (needs the Android app on the same network), and access for an AI assistant (a local MCP server). The app itself contains no generative AI.

Firewall rules: the package allows incoming TCP connections to Questline.exe on private and public networks. They are for Wi-Fi sync with the user's phone. The app listens only while it shows a sync code, and answers only a device that has scanned it.

questline.exe is an app execution alias, so that an AI assistant the user connects can start the local MCP server.
```
