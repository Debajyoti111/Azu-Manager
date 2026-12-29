import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBackCloses } from '../back.js';
import {
  addDays,
  civilDateFromParts,
  civilDateParts,
  daysInMonth,
  describeDate,
  diffDays,
  weekdayOf,
  type CivilDate,
} from '@azu/core';
import type { DayLoad } from '../api.js';
import { useData } from '../context.js';
import { Sheet } from './Sheet.js';

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** Days the rail shows: a few behind the chosen day, more ahead (plans matter more). */
const RAIL_BEFORE = 3;
const RAIL_DAYS = 14;

/** Mon = 0 .. Sun = 6, for Monday-first weeks. */
const mondayIndex = (d: CivilDate): number => (weekdayOf(d) + 6) % 7;

function firstOfMonth(d: CivilDate): CivilDate {
  const { year, month } = civilDateParts(d);
  const r = civilDateFromParts(year, month, 1);
  return r.ok ? r.value : d;
}

function shiftMonth(first: CivilDate, by: number): CivilDate {
  const { year, month } = civilDateParts(first);
  const m0 = month - 1 + by;
  const y = year + Math.floor(m0 / 12);
  const r = civilDateFromParts(y, (((m0 % 12) + 12) % 12) + 1, 1);
  return r.ok ? r.value : first;
}

/** Up to three dots: how much is planned, filled for what is done. */
function LoadDots({ load }: { readonly load: DayLoad | undefined }) {
  if (!load || load.due === 0) return <span className="azu-load" aria-hidden="true" />;
  const n = Math.min(load.due, 3);
  const filled = load.due === 0 ? 0 : Math.round((load.done / load.due) * n);
  return (
    <span className="azu-load" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={i < filled ? 'is-done' : undefined} />
      ))}
    </span>
  );
}

/** How much of the day is done, as one line that fills; gold once all of it is. */
function LoadBar({ load }: { readonly load: DayLoad | undefined }) {
  if (!load || load.due === 0) return <span className="azu-rail-bar is-empty" aria-hidden="true" />;
  const share = load.done / load.due;
  return (
    <span className={`azu-rail-bar${share === 1 ? ' is-swept' : ''}`} aria-hidden="true">
      <span style={{ transform: `scaleX(${String(share)})` }} />
    </span>
  );
}

function loadLabel(load: DayLoad | undefined): string {
  if (!load || load.due === 0) return 'nothing planned';
  if (load.done === load.due) return `all ${String(load.due)} done`;
  return `${String(load.done)} of ${String(load.due)} done`;
}

/** A finished day with something in it: the "daily sweep" star. */
const swept = (load: DayLoad | undefined, past: boolean): boolean =>
  past && !!load && load.due > 0 && load.done === load.due;

function Star() {
  return (
    <svg className="azu-star" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m12 2 3 7 7 .6-5.3 4.7L18.4 22 12 18l-6.4 4 1.7-7.7L2 9.6 9 9z" />
    </svg>
  );
}

/**
 * The strip of days under the Today header. Tapping a day shows its plan; the chosen day
 * stays in view as the strip moves.
 */
export function DayRail({
  selected,
  today,
  onPick,
}: {
  readonly selected: CivilDate;
  readonly today: CivilDate;
  readonly onPick: (d: CivilDate) => void;
}) {
  const start = addDays(selected, -RAIL_BEFORE);
  const loads = useData((a) => a.dayLoads(start, RAIL_DAYS), `rail-${start}`);
  const byDate = new Map(loads.state === 'ready' ? loads.data.map((l) => [l.date, l]) : []);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Centre the chosen day; scrollLeft rather than scrollIntoView so the page never jumps.
    const box = strip.current;
    const chip = box?.querySelector<HTMLElement>('[aria-current="date"]');
    if (box && chip) box.scrollLeft = chip.offsetLeft - (box.clientWidth - chip.offsetWidth) / 2;
  }, [selected]);
  return (
    <div className="azu-rail" ref={strip} role="group" aria-label="Pick a day">
      {Array.from({ length: RAIL_DAYS }, (_, i) => {
        const d = addDays(start, i);
        const load = byDate.get(d);
        const past = diffDays(d, today) < 0;
        const cls = [
          'azu-rail-day',
          d === selected ? 'is-selected' : '',
          d === today ? 'is-today' : '',
          past ? 'is-past' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <button
            key={d}
            type="button"
            className={cls}
            aria-current={d === selected ? 'date' : undefined}
            aria-label={`${describeDate(d)}${d === today ? ', today' : ''}: ${loadLabel(load)}`}
            onClick={() => {
              onPick(d);
            }}
          >
            <span className="azu-rail-wd">{WEEKDAYS[weekdayOf(d)]}</span>
            <span className="azu-rail-n">{civilDateParts(d).day}</span>
            <LoadBar load={load} />
          </button>
        );
      })}
    </div>
  );
}

/** The month view: jump anywhere, see which days are full, swept or missed. */
export function QuestMap({
  selected,
  today,
  onPick,
  onClose,
}: {
  readonly selected: CivilDate;
  readonly today: CivilDate;
  readonly onPick: (d: CivilDate) => void;
  readonly onClose: () => void;
}) {
  const [month, setMonth] = useState(() => firstOfMonth(selected));
  const gridStart = addDays(month, -mondayIndex(month));
  const { year, month: m } = civilDateParts(month);
  const weeks = Math.ceil((mondayIndex(month) + daysInMonth(year, m)) / 7);
  const loads = useData((a) => a.dayLoads(gridStart, weeks * 7), `map-${gridStart}-${weeks}`);
  const byDate = new Map(loads.state === 'ready' ? loads.data.map((l) => [l.date, l]) : []);
  const nextMonday = addDays(today, 7 - mondayIndex(today));
  const jumps: readonly [string, CivilDate][] = [
    ['Today', today],
    ['Tomorrow', addDays(today, 1)],
    ['Next Monday', nextMonday],
    ['In a week', addDays(today, 7)],
  ];
  const pick = (d: CivilDate) => {
    onPick(d);
    onClose();
  };
  useBackCloses(true, onClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  // Rendered beside the app's other overlays so it sits above the tab bar and the + button.
  const host = document.querySelector('.azu-app') ?? document.body;
  return createPortal(
    <div className="azu-overlay">
      <Sheet title="Quest map" onClose={onClose}>
        <div className="azu-map">
          <div className="azu-map-jumps">
            {jumps.map(([label, d]) => (
              <button
                key={label}
                type="button"
                className="azu-chip"
                aria-pressed={d === selected}
                onClick={() => {
                  pick(d);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="azu-map-head">
            <button
              type="button"
              className="azu-icon-button"
              aria-label="Previous month"
              onClick={() => {
                setMonth(shiftMonth(month, -1));
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 6-6 6 6 6" />
              </svg>
            </button>
            <h3 aria-live="polite">
              {MONTHS[m - 1]} {year}
            </h3>
            <button
              type="button"
              className="azu-icon-button"
              aria-label="Next month"
              onClick={() => {
                setMonth(shiftMonth(month, 1));
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </button>
          </div>
          <div className="azu-map-grid">
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((w, i) => (
              <span key={i} className="azu-map-wd" aria-hidden="true">
                {w}
              </span>
            ))}
            {Array.from({ length: weeks * 7 }, (_, i) => {
              const d = addDays(gridStart, i);
              const load = byDate.get(d);
              const past = diffDays(d, today) < 0;
              const outside = civilDateParts(d).month !== m;
              const missed = past && !!load && load.done < load.due;
              const cls = [
                'azu-map-day',
                d === selected ? 'is-selected' : '',
                d === today ? 'is-today' : '',
                outside ? 'is-outside' : '',
                past ? 'is-past' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <button
                  key={d}
                  type="button"
                  className={cls}
                  aria-current={d === selected ? 'date' : undefined}
                  aria-label={`${describeDate(d)}${d === today ? ', today' : ''}: ${loadLabel(load)}`}
                  onClick={() => {
                    pick(d);
                  }}
                >
                  <span>{civilDateParts(d).day}</span>
                  <LoadDots load={load} />
                  {swept(load, past) && <Star />}
                  {missed && <span className="azu-map-missed" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <p className="azu-map-legend">
            <span>
              <Star /> all done
            </span>
            <span>
              <span className="azu-load" aria-hidden="true">
                <span />
              </span>{' '}
              planned
            </span>
            <span>
              <span className="azu-map-missed is-key" aria-hidden="true" /> missed
            </span>
          </p>
        </div>
      </Sheet>
    </div>,
    host,
  );
}
