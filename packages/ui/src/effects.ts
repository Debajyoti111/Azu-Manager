import { useEffect, useRef, useState } from 'react';

/** True where motion is wanted. Without matchMedia (tests) nothing moves. */
function motionAllowed(): boolean {
  return (
    typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches
  );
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
