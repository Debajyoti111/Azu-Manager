import { useEffect, useRef, useState } from 'react';
import { orbs, sparks, trace, type Point } from './motion/fx.js';

/** True where motion is wanted. Without matchMedia (tests) nothing moves. */
export function motionAllowed(): boolean {
  return (
    typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Where the last check-off happened, so the XP it earns can rise from there. */
let lastCheck:
  (Point & { readonly at: number; /** Where its row ends. */ readonly end: Point }) | null = null;
const CHECK_FRESH_MS = 1500;

/**
 * Shows the XP a check-off really earned, rising from the check. Core decides the amount: this
 * only shows the growth of the total, so a write from elsewhere (sync) floats nothing.
 */
export function useXpFloat(totalXp: number | null): void {
  const before = useRef(totalXp);
  useEffect(() => {
    const was = before.current;
    before.current = totalXp;
    if (was === null || totalXp === null || totalXp <= was) return;
    const from = lastCheck;
    lastCheck = null;
    if (!from || performance.now() - from.at > CHECK_FRESH_MS || !motionAllowed()) return;
    const label = document.createElement('span');
    label.className = 'azu-xp-float';
    label.setAttribute('aria-hidden', 'true');
    label.textContent = `+${String(totalXp - was)} XP`;
    // At the end of the row, clear of the new tick, the name and the line to the next task.
    label.style.left = `${String(from.end.x)}px`;
    label.style.top = `${String(from.end.y)}px`;
    document.body.append(label);
    const rise = label.animate(
      [
        { opacity: 0, transform: 'translate(-100%, 0) scale(0.7)' },
        { opacity: 1, transform: 'translate(-100%, -1.25rem) scale(1.1)', offset: 0.25 },
        { opacity: 1, transform: 'translate(-100%, -1.75rem) scale(1)', offset: 0.65 },
        { opacity: 0, transform: 'translate(-100%, -2.75rem) scale(1)' },
      ],
      { duration: 900, easing: 'ease-out' },
    );
    rise.onfinish = rise.oncancel = () => {
      label.remove();
    };
    xpOrbs(from, totalXp - was);
  }, [totalXp]);
}

/** The XP itself, on its way from the check into the level's ring, which swells. */
function xpOrbs(from: Point, xp: number): void {
  // The header's badge on phones, the sidebar's on wide screens: whichever is on show.
  const ring = [...document.querySelectorAll('.azu-level .azu-dial, .azu-tab-me .azu-dial')].find(
    (el) => el.getClientRects().length > 0,
  );
  if (!ring) return;
  orbs(from, middleOf(ring), Math.max(4, Math.min(12, Math.round(xp / 3))), () => {
    sparks(middleOf(ring), 8, 200);
    ring.animate([{ transform: 'none' }, { transform: 'scale(1.35)' }, { transform: 'none' }], {
      duration: 480,
      easing: 'ease-out',
    });
  });
}

/** True from `minWidth` CSS pixels up. Pass the width that azu.css uses for the same layout. */
export function useWide(minWidth: number): boolean {
  const media = `(min-width: ${String(minWidth)}px)`;
  const query = typeof matchMedia === 'function' ? matchMedia(media) : null;
  const [wide, setWide] = useState(query?.matches ?? false);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const q = matchMedia(media);
    const on = () => {
      setWide(q.matches);
    };
    on();
    q.addEventListener('change', on);
    return () => {
      q.removeEventListener('change', on);
    };
  }, [media]);
  return wide;
}

/** Long enough for a ticked list to be read again, so the way to the next task is right. */
const SETTLE_MS = 260;

/**
 * What follows a tick: sparks fly off the check, and the quest line runs from it to the next open
 * one. They are drawn above the page, not in the row, because a ticked row can leave its list at
 * once.
 */
export function sparkBurst(origin: Element): void {
  if (!motionAllowed()) return;
  let from = middleOf(origin);
  const row = (origin.closest('li') ?? origin).getBoundingClientRect();
  const end = { x: row.right - 8, y: row.top + row.height / 2 };
  lastCheck = { x: from.x, y: from.y - 12, at: performance.now(), end };
  sparks(from);
  const kind = origin.classList[0];
  if (!kind) return;
  // The same kind of check further down, or back at the top of the list.
  const all = [...document.querySelectorAll<HTMLElement>(`button.${CSS.escape(kind)}`)];
  const at = all.indexOf(origin as HTMLElement);
  const next = [...all.slice(at + 1), ...all.slice(0, Math.max(0, at))].find(
    (el) => el.getAttribute('aria-pressed') === 'false' && inView(el),
  );
  if (!next) return;
  let to = middleOf(next);
  setTimeout(() => {
    trace(
      () => (from = origin.isConnected ? middleOf(origin) : from),
      () => (to = next.isConnected ? middleOf(next) : to),
      () => {
        sparks(to, 9, 220);
        if (next.isConnected)
          next.animate(
            [{ transform: 'none' }, { transform: 'scale(1.3)' }, { transform: 'none' }],
            {
              duration: 340,
              easing: 'ease-out',
            },
          );
      },
    );
  }, SETTLE_MS);
}

const middleOf = (el: Element): Point => {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};
/** On screen and not on a page that a sheet or another screen covers. */
const inView = (el: HTMLElement): boolean => {
  const { x, y } = middleOf(el);
  return x > 0 && y > 0 && x < innerWidth && y < innerHeight && el.closest('[inert]') === null;
};

/** The shown number runs to the real one. The first loaded value (after null) shows at once. */
export function useCountUp(value: number | null, ms = 400): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const animate = motionAllowed();
  useEffect(() => {
    const start = from.current;
    if (value === null || start === value) return;
    if (start === null || !animate) {
      from.current = value;
      setShown(value);
      return;
    }
    const t0 = performance.now();
    let frame = 0;
    const step = (t: number) => {
      const p = Math.min(1, Math.max(0, (t - t0) / ms));
      from.current = Math.round(start + (value - start) * p);
      setShown(from.current);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [value, ms, animate]);
  return (animate ? shown : value) ?? value ?? 0;
}
