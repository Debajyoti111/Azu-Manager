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
Plan tasks, habits, projects and notes on one line. Finish something and the line lights up, you earn XP, and tomorrow is easier to start. Works offline, with no account and no ads.
```

**Description** (10,000 at most)

```text
Questline puts your tasks, habits, projects and notes on one line. Finish something and the line lights up, you earn XP, and tomorrow is easier to start.

YOUR DAY ON ONE LINE
See today's tasks and habits in order. Tick them off one by one and follow your progress through the day.

HABITS THAT ALLOW DAYS OFF
Choose the days that count. A planned day off does not break your streak.

PROJECTS IN ONE PLACE
Each project keeps its board, milestones, files, links and logs together.

NOTES, DIARIES AND LOGS
Write by typing, or by hand with a pen. Add pictures and links. Keep a diary next to your plans.

LEVELS AND XP
Finished tasks and habits give you XP and raise your level, up to 70. Along the way you unlock 22 avatars and 14 picture frames, and the ones from level 42 on are animated.

REMINDERS
Set a reminder for the exact time you need it. Windows shows it even when Questline is closed.

YOUR DATA STAYS YOURS
There is no Questline account and no sign-up. Pick a name and start. What you write is stored on your PC, and the app works offline. There are no ads.

MOVE BETWEEN DEVICES
Sync your PC and your Android phone directly over your own Wi-Fi, or turn on encrypted online sync through your own Google Drive, Supabase or Firebase. You can also save a backup file and restore it anywhere. Uninstalling Questline deletes its data from this PC, so save a backup first.

WORKS WITH YOUR AI ASSISTANT
If you use an AI assistant that supports MCP, you can let it read and change your tasks. This is off until you turn it on, and you choose what it may do.

MAKE IT YOURS
Use your own photo or an avatar you earned, pick the Neon or the Minimal style, light or dark, and keep separate profiles for work and home.

COMPLETELY FREE
Everything is included: as many projects, diaries and profiles as you like, and nothing to unlock with money. If you enjoy the app you can leave an optional tip of any amount, from the Tip button. It opens our website in your browser, where the payment is made in Indian rupees. A tip is a thank you and unlocks nothing.
```

**What's new in this version:** leave empty for the first submission.

**Product features** (one per line, 200 characters at most)

```text
Tasks and habits of the day on one line, in order
Habits with planned days off that do not break a streak
Projects with a board, milestones, files, links and logs
Notes and diaries, typed or handwritten with a pen
70 levels, 22 avatars and 14 picture frames to earn
Reminders and alarms, also when the app is closed
Works offline, with no account and no ads
Direct Wi-Fi sync with the Android app
Encrypted online sync through your own storage
Backup files you can restore on any device
Neon and Minimal styles, light and dark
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
