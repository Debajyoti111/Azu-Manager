import type { ReactNode } from 'react';
import { addDays, diffDays, type CivilDate, type ProjectView } from '@azu/core';
import { Icon } from '../components/Icon.js';
import { useApp } from '../context.js';
import { shortDate } from '../dates.js';
import { useNav } from '../navigation.js';

/** More squares than this stop being a board; the road shows such a project better. */
const MAX_DAYS = 182;

/** Both ends of a project that fits on the board, or null. */
export function boardDates({
  project,
}: ProjectView): { readonly start: CivilDate; readonly days: number } | null {
  const { start, end } = project.dates;
  if (!start || !end) return null;
  const days = diffDays(end, start) + 1;
  return days >= 1 && days <= MAX_DAYS ? { start, days } : null;
}

/** The project as a board game: a square for every day, a flag on every milestone and the goal. */
export function DayBoard({
  view,
  start,
  days,
  children,
}: {
  readonly view: ProjectView;
  readonly start: CivilDate;
  readonly days: number;
  /** Under the board: the way to add a first milestone. */
  readonly children?: ReactNode;
}) {
  const { api } = useApp();
  const nav = useNav();
  const { milestones, project } = view;
  const { today } = api.quickAddContext();
  const flags = new Map(milestones.map((m) => [m.milestone.end, m.done]));
  const now = milestones.find((m) => !m.done);
  return (
    <section className="azu-dayboard" aria-label="Milestones">
      <div className="azu-dayboard-squares" aria-hidden="true">
        {Array.from({ length: days }, (_, i) => {
          const d = addDays(start, i);
          const goal = i === days - 1;
          const flag = flags.has(d) || goal;
          const done = goal ? view.progress >= 1 : flags.get(d) === true;
          return (
            <span
              key={d}
              className={[
                d === today ? 'is-today' : d < today ? 'is-past' : '',
                flag ? 'is-flag' : '',
                done ? 'is-done' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {flag && <Icon name="flag" />}
            </span>
          );
        })}
      </div>
      <p className="azu-muted">
        One square a day, {shortDate(start, today)} to {shortDate(addDays(start, days - 1), today)}
      </p>
      {milestones.length > 0 && (
        <ol className="azu-list azu-dayboard-flags">
          {milestones.map((m) => (
            <li key={m.milestone.id}>
              <button
                type="button"
                className={`${m.done ? 'is-done' : ''}${m === now ? ' is-now' : ''}`}
                onClick={() => {
                  nav.open({
                    kind: 'milestone',
                    projectId: project.id,
                    milestoneId: m.milestone.id,
                  });
                }}
              >
                <Icon name="flag" />
                <strong>{m.milestone.shortName}</strong>
                <span>{m.done ? 'Reached' : shortDate(m.milestone.end, today)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {children}
    </section>
  );
}
