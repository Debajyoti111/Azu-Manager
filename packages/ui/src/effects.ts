import { useEffect, useRef, useState } from 'react';

/** True where motion is wanted. Without matchMedia (tests) nothing moves. */
export function motionAllowed(): boolean {
  return (
    typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Where the last check-off happened, so the XP it earns can rise from there. */
let lastCheck: { readonly x: number; readonly y: number; readonly at: number } | null = null;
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
    label.style.left = `${String(from.x)}px`;
    label.style.top = `${String(from.y)}px`;
    document.body.append(label);
    const rise = label.animate(
      [
        { opacity: 0, transform: 'translate(-30%, 0) scale(0.7)' },
        { opacity: 1, transform: 'translate(-30%, -1.25rem) scale(1.1)', offset: 0.25 },
        { opacity: 1, transform: 'translate(-30%, -1.75rem) scale(1)', offset: 0.65 },
        { opacity: 0, transform: 'translate(-30%, -2.75rem) scale(1)' },
      ],
      { duration: 900, easing: 'ease-out' },
    );
    rise.onfinish = rise.oncancel = () => {
      label.remove();
    };
    xpOrbs(from, totalXp - was);
  }, [totalXp]);
}

const ORB_MS = 720;

/** The XP itself: orbs of light that arc from the check into the level's ring, which swells. */
function xpOrbs(from: { readonly x: number; readonly y: number }, xp: number): void {
  // The header's badge on phones, the sidebar's on wide screens: whichever is on show.
  const ring = [...document.querySelectorAll('.azu-level .azu-dial, .azu-tab-me .azu-dial')].find(
    (el) => el.getClientRects().length > 0,
  );
  if (!ring) return;
  const box = ring.getBoundingClientRect();
  const to = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const count = Math.max(4, Math.min(12, Math.round(xp / 3)));
  for (let i = 0; i < count; i++) {
    const orb = document.createElement('span');
    orb.className = 'azu-xp-orb';
    orb.setAttribute('aria-hidden', 'true');
    orb.style.left = `${String(from.x)}px`;
    orb.style.top = `${String(from.y)}px`;
    document.body.append(orb);
    const angle = (i / count) * 2 * Math.PI;
    const out = `${String(Math.cos(angle) * 48)}px, ${String(Math.sin(angle) * 48)}px`;
    const flight = orb.animate(
      [
        { transform: 'translate(0, 0) scale(0)', easing: 'ease-out' },
        { transform: `translate(${out}) scale(1)`, offset: 0.35, easing: 'ease-in' },
        {
          transform: `translate(${String(to.x - from.x)}px, ${String(to.y - from.y)}px) scale(0.5)`,
        },
      ],
      { duration: ORB_MS, delay: i * 35, fill: 'both' },
    );
    flight.onfinish = flight.oncancel = () => {
      orb.remove();
    };
  }
  ring.animate([{ transform: 'none' }, { transform: 'scale(1.35)' }, { transform: 'none' }], {
    duration: 480,
    delay: ORB_MS + 60,
    easing: 'ease-out',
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

const SPARKS = [
  [0, -26],
  [22, -14],
  [24, 14],
  [0, 28],
  [-22, 14],
  [-24, -14],
] as const;

/**
 * A short particle burst over an element. The sparks live on <body>, not in the row, because a
 * checked-off row leaves its list at once.
 */
export function sparkBurst(origin: Element): void {
  if (!motionAllowed()) return;
  const box = origin.getBoundingClientRect();
  lastCheck = { x: box.left + box.width / 2, y: box.top, at: performance.now() };
  for (const [x, y] of SPARKS) {
    const spark = document.createElement('span');
    spark.className = 'azu-spark';
    spark.setAttribute('aria-hidden', 'true');
    spark.style.left = `${String(box.left + box.width / 2 - 3)}px`;
    spark.style.top = `${String(box.top + box.height / 2 - 3)}px`;
    document.body.append(spark);
    const flight = spark.animate(
      [{ opacity: 1 }, { transform: `translate(${String(x)}px, ${String(y)}px)`, opacity: 0 }],
      { duration: 420, easing: 'ease-out', fill: 'forwards' },
    );
    flight.onfinish = flight.oncancel = () => {
      spark.remove();
    };
  }
}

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
