import { useLayoutEffect, useRef } from 'react';
import type { CivilDate } from '@azu/core';

/** Intensity step for a day's XP: 0 = nothing, 4 = a big day. */
export function heatLevel(xp: number): 0 | 1 | 2 | 3 | 4 {
  if (xp <= 0) return 0;
  if (xp < 20) return 1;
  if (xp < 50) return 2;
  if (xp < 100) return 3;
  return 4;
}

/** The longest row of active days and the day with the most XP; null when nothing was done. */
export function records(days: readonly { readonly date: CivilDate; readonly xp: number }[]): {
  readonly run: number;
  readonly best: { readonly date: CivilDate; readonly xp: number };
} | null {
  let run = 0;
  let now = 0;
  let best = days[0];
  for (const d of days) {
    now = d.xp > 0 ? now + 1 : 0;
    run = Math.max(run, now);
    if (best && d.xp > best.xp) best = d;
  }
  return best && best.xp > 0 ? { run, best } : null;
}

/**
 * Activity heatmap (§11 Phase 5 gamification visuals): one column per week, Monday at the
 * top. Level is shown by fill strength and repeated in each cell's label, not colour alone.
 */
export function Heatmap({
  days,
}: {
  readonly days: readonly { readonly date: CivilDate; readonly xp: number }[];
}) {
  const grid = useRef<HTMLDivElement>(null);
  // A year is wider than a phone: start at today, not at last year.
  useLayoutEffect(() => {
    if (grid.current) grid.current.scrollLeft = grid.current.scrollWidth;
  }, [days.length]);
  // Pad the front so the first column starts on a Monday.
  const first = days[0];
  const lead = first ? (new Date(`${first.date}T00:00:00Z`).getUTCDay() + 6) % 7 : 0;
  const cells = [...Array<null>(lead).fill(null), ...days];
  const active = days.filter((d) => d.xp > 0).length;
  return (
    <figure className="azu-heatmap">
      <div
        ref={grid}
        className="azu-heatmap-grid"
        role="img"
        aria-label={`Active on ${String(active)} of the last ${String(days.length)} days`}
      >
        {cells.map((d, i) =>
          d ? (
            <span
              key={d.date}
              className={`azu-heat azu-heat-${String(heatLevel(d.xp))}`}
              title={`${d.date}: ${String(d.xp)} XP`}
            />
          ) : (
            <span key={`pad-${String(i)}`} className="azu-heat azu-heat-pad" />
          ),
        )}
      </div>
      <figcaption className="azu-muted">
        Active on {active} of the last {days.length} days
      </figcaption>
    </figure>
  );
}
