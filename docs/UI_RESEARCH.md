# UI skills, libraries and references for Azu Manager

Researched 2026-12-14. Stars, licenses and last-push dates come from the GitHub API on that date.
The three "Install first" skill sets and the project `azu-ui` skill are in `.agents/skills` (copied from
the repos, so the `npx` commands below are not needed). No library is installed. The reference apps were
not run.

## The main constraint

Azu is one React + CSS UI inside Tauri v2 on both Android and Windows. Use **web** UI skills and
libraries. Jetpack Compose and WinUI 3 skills generate code this app cannot use.

## Agent skills

### Install first

| Skill | Use | Stars / license |
| :--- | :--- | :--- |
| [anthropics/skills](https://github.com/anthropics/skills) `frontend-design` | Art direction, avoids generic looks | 208k / see the skill folder |
| [emilkowalski/skills](https://github.com/emilkowalski/skills) `animate`, `animation-performance`, `review-animations`, `find-animation-opportunities`, `mobile-native`, `gestures` | Motion craft and review | 65k / MIT |
| [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) `web-design-guidelines`, `react-view-transitions`, `react-best-practices` | UI audit and screen transitions | 36k / no repo license |

```powershell
npx skills add anthropics/skills --skill frontend-design -a claude-code -a opencode
```

```powershell
npx skills add emilkowalski/skills --skill animate --skill animation-performance --skill review-animations --skill find-animation-opportunities --skill mobile-native --skill gestures -a claude-code -a opencode
```

```powershell
npx skills add vercel-labs/agent-skills --skill web-design-guidelines --skill react-view-transitions --skill react-best-practices -a claude-code -a opencode
```

### Install only when needed

| Skill | When | Notes |
| :--- | :--- | :--- |
| [greensock/gsap-skills](https://github.com/greensock/gsap-skills) | If GSAP is adopted | 20k / MIT, official |
| [android/skills](https://github.com/android/skills) `android-intent-security`, `android-permissions-security`, `r8-analyzer`, `android-cli` | Work on the Kotlin plugin and release builds | 11k / Apache-2.0, official. Not UI skills |
| [microsoft/win-dev-skills](https://github.com/microsoft/win-dev-skills) `winappcli` plugin | MSIX packaging and signing | 532 / MIT, official. Lists Tauri support. Skip the `winui` plugin |
| [abhixv/google-m3-expressive-design-skill](https://github.com/abhixv/google-m3-expressive-design-skill) | Material 3 motion and size reference for Android | 62 / MIT, third party |
| [ui-ux-pro-max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) or [taste-skill](https://github.com/Leonxlnx/taste-skill) | Alternative to `frontend-design` | 164k and 129k / MIT. Pick at most one; overlapping design skills give conflicting advice |

Skills are instructions that agents follow. Read each `SKILL.md` and bundled script before installing.

### Write one project skill

No public skill knows this app's rules. An `azu-ui` skill should hold:

- Tokens from `packages/ui/src/tokens.ts` and `azu.css`. No hard-coded colours.
- DESIGN.md §11.2: 48 dp touch targets, safe areas, 200% font size, reduced motion, cold start under 2 s.
- DESIGN.md §7.2: kind gamification. No XP loss.
- Motion budget: animate `transform` and `opacity` only; no endless background effects on phones.
- The strict CSP: no CDN assets and no remote fonts.

## Libraries

| Library | Verdict | Notes |
| :--- | :--- | :--- |
| CSS animations and View Transitions | Use first | No bundle cost |
| [Motion](https://github.com/motiondivision/motion) | Add for springs, layout and exit animation | MIT, active |
| [canvas-confetti](https://github.com/catdad/canvas-confetti) | Add for level-up and Daily Sweep | ISC. Set `disableForReducedMotion`; avoid `useWorker` under this CSP |
| [auto-animate](https://github.com/formkit/auto-animate) | Optional, list reordering | MIT |
| [Rive](https://github.com/rive-app/rive-react) | Later, for a mascot or animated badges | Runtime is MIT. Needs `'wasm-unsafe-eval'` in the Tauri CSP and a self-hosted WASM file. Third-party sources say free-plan exports show a splash screen |
| [GSAP](https://github.com/greensock/GSAP) | Only for complex timelines | Free, but under its own license, not open source |
| [lottie-web](https://github.com/airbnb/lottie-web) | Skip unless you have Lottie files | Last push 2025-09 |

## Component and style sources

| Source | Look | Fit |
| :--- | :--- | :--- |
| [augmented-ui](https://github.com/propjockey/augmented-ui) | Cyberpunk cut-corner frames, CSS only | Good for the hero card and badges. BSD-2. Last push 2024-05 |
| [SRCL](https://github.com/internet-development/www-sacred) | Minimal terminal style | Good "simple but cool" reference. MIT |
| [Magic UI](https://github.com/magicuidesign/magicui) | Glows, borders, number tickers | Copy ideas; built for Tailwind, which Azu does not use. MIT |
| [React Bits](https://github.com/DavidHDev/react-bits) | Heavy animated effects | Non-standard license. Read it before copying |
| [Arwes](https://github.com/arwes/arwes) | Full sci-fi HUD with sounds | Inspiration only. Its packages are pre-release and its docs say not production ready |

## Reference apps

| App | Learn | License |
| :--- | :--- | :--- |
| [Loop Habit Tracker](https://github.com/iSoron/uhabits) | Simple habit screens and strength charts | GPL-3.0: do not copy code |
| [Super Productivity](https://github.com/super-productivity/super-productivity) | Dense but calm task planning on desktop and mobile | MIT |
| [Habitica](https://github.com/HabitRPG/habitica) | RPG reward loops | Non-standard license: ideas only |
| [habit-rpg](https://github.com/Gharantes/habit-rpg) | Same stack (Tauri + React), RPG style | No license: do not copy code. Small project |

## Recommended direction: quiet HUD

Keep the current calm card layout. Spend motion on reward moments only.

1. Check-off: tick draws, small burst, existing haptic.
2. XP bar fills with a spring and the number counts up.
3. Level-up: short full-screen moment with confetti.
4. Streak and milestone rings glow with the accent colour.
5. A "Neon" theme (cut corners, glow) as a cosmetic level unlock (DESIGN.md §7).

Sounds stay off by default. Every effect needs a reduced-motion fallback.
