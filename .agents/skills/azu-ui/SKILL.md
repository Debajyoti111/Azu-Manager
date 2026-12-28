---
name: azu-ui
description: Use when designing, building, restyling, animating or reviewing any Azu Manager screen or component, including gamification effects (XP, level-up, streaks, celebrations). Holds this app's tokens, platform rules and motion limits, and overrides generic design skills where they disagree.
---

# Azu UI rules

One React 19 + plain CSS interface (`packages/ui`) runs inside Tauri v2 on Android and Windows, and in the browser. No Tailwind, no Jetpack Compose, no WinUI.

The canonical spec is `docs/DESIGN.md` §11.2 (screens and visual design) and §7 (gamification). Read them before changing a screen.

## Direction: five styles

Handheld (the default), The Line, Squared Paper, Neon and Minimal, each dark and light (owner decision, 2026-12-28). `docs/DESIGN.md` §11.2, block v2.0, says what each one is. No other themes without the owner asking.

- The list and the default are in `packages/ui/src/looks.ts`. `azu.css` is the base and holds Neon and Minimal, `themes/drawn.css` what the other three share, and `themes/<style>.css` the rest. Check a changed screen in all five.
- Fonts are bundled in `packages/ui/src/fonts` and declared in `fonts.css`. Use `--azu-font-display` and `--azu-font-text`.
- Cut corners use `--azu-cut`, `--azu-cut-sm`, `--azu-cut-lg`. A clipped element needs an inward focus ring.
- `--azu-now` marks the current item or day and nothing else.
- No purple with cyan and pink, no gradients behind content, no landscapes as filler.
- Words say what a thing does. No slogans, praise, lists of three or "all in one place".

Reward moments are big; everything else stays calm. A list the user opens many times a day does not perform for them.

| Moment | Frequency | Motion |
| :--- | :--- | :--- |
| Open screen, switch tab, type, scroll | Constant | None or very subtle |
| Check off a task | Many per day | Under 250 ms: tick draws, small burst, `tick()` haptic |
| XP and progress change | Many per day | Bar fills, number counts up |
| Daily Sweep, level-up | Rare | The one big celebration |
| Level unlock, streak milestone | Rarer | Glow, new theme or badge |

## Tokens

- Colour comes only from the `--azu-*` variables in `azu.css`. Never hard-code a colour in a component. Derive glows and tints with `color-mix(in srgb, var(--azu-accent) N%, transparent)`.
- `packages/ui/src/tokens.ts` and `azu.css` must stay in step. `tests/tokens.test.ts` checks this and WCAG AA contrast.
- Every look works in the light and dark variants.
- Sizes are in `rem`; spacing is on a 4 px grid.
- Extend the existing durations, radii and shadows. Do not start a second token set.

## Gamification

- Never take XP away for a missed day. Streaks tolerate rest days (§7.2).
- Reward real progress, not repeated clicking. Core decides XP; the UI only shows it.
- XP, streak and progress never rely on colour alone.
- No gameplay advantages in unlocks. No guilt or loss wording.

## Platform

- Touch targets at least 48 × 48 px. The whole left edge of a task row is the checkbox.
- Respect safe areas through `--azu-top`, `--azu-bottom`, `--azu-left`, `--azu-right`.
- Text scales to 200% without clipping. Use the bundled fonts set on `:root`; never a remote font.
- Android back closes a sheet first. The keyboard never covers the focused field.
- Hover effects are extras only; touch and keyboard users lose nothing without them. Keep visible focus.
- Windows uses the same screens with the wide layout at `min-width: 840px`.

## Motion

- Prefer CSS, then React `<ViewTransition>` (exported by the installed React 19.3). Check WebView2 and Android WebView behaviour before relying on it.
- Animate `transform` and `opacity`. Avoid animating `width`, `height`, `top`, `box-shadow` or `filter` in new work.
- No endless background animation, particle field or large blur layer: the target is a mid-range phone and a cold start under 2 seconds.
- Every effect has a `prefers-reduced-motion` fallback: a fade or no motion. The information is still announced (`role="status"`, as in `components/Celebration.tsx`).
- Celebrations never block input.
- Sound is off unless the user turns it on.

## Dependencies and security

- No animation library is installed yet. Ask the owner before adding one. Candidates: `motion` (springs, exit and layout animation), `canvas-confetti` (celebrations).
- The CSP is strict (`tauri.conf.json`, `apps/web/index.html`). No CDN scripts, remote fonts, remote images or `eval`. Do not loosen the CSP for an effect without the owner's approval.
- `packages/ui` may import React and `@azu/core`, never `@tauri-apps/*` or browser storage APIs.
- Never use `innerHTML` or `dangerouslySetInnerHTML`.

## Verify

1. `npm run check`.
2. Look at the change at phone and desktop width, in light and dark, with reduced motion on and off.
3. Say what was not tested on a real Android device.

## Other skills

`frontend-design` for direction, `animate` and `animation-performance` to build motion, `review-animations` and `web-design-guidelines` to review, `mobile-native` and `gestures` for touch. Ignore their Next.js, Tailwind and React Native advice.
