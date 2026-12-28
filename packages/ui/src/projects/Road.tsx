import { useLayoutEffect, useRef, useState } from 'react';
import type { ProjectView } from '@azu/core';
import { Icon } from '../components/Icon.js';
import { useApp } from '../context.js';
import { shortDate } from '../dates.js';
import { useNav } from '../navigation.js';
import { boardDates, DayBoard } from './DayBoard.js';
import { roadShare } from './groups.js';

const HIGH = 34;
const LOW = 74;
/** Narrower than this per stop, the road scrolls sideways instead of squeezing its labels. */
const STOP_REM = 5.5;
const STRAIGHT_STOP_REM = 4.5;

/** The project as a road: a stop for every milestone, the goal at the end, lit as far as it got. */
export function Road({ view }: { readonly view: ProjectView }) {
  const { api } = useApp();
  const nav = useNav();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const { project, milestones } = view;
  const { today } = api.quickAddContext();
  const { style } = api.profile();
  /** The Line and Squared Paper draw it straight, as a track and as a ruled bar. */
  const straight = style === 'line' || style === 'paper';
  const board = style === 'handheld' ? boardDates(view) : null;
  const stops = milestones.length + 1;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWidth(Math.max(el.clientWidth, stops * (straight ? STRAIGHT_STOP_REM : STOP_REM) * rem));
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => {
      watch.disconnect();
    };
  }, [stops, straight]);

  const share = roadShare(milestones, view.progress) * stops;
  const column = width / stops;
  const at = (i: number) => ({
    x: i < 0 ? 0 : column * (i + 0.5),
    y: straight ? HIGH : i < 0 ? HIGH + 20 : i === stops - 1 || i % 2 === 1 ? HIGH : LOW,
  });
  const stretches = Array.from({ length: stops }, (_, i) => {
    const a = at(i - 1);
    const b = at(i);
    const mid = (a.x + b.x) / 2;
    return `M${String(a.x)} ${String(a.y)}C${String(mid)} ${String(a.y)} ${String(mid)} ${String(b.y)} ${String(b.x)} ${String(b.y)}`;
  });
  const goal = at(stops - 1);
  const now = milestones.findIndex((m) => !m.done);

  const first = milestones.length === 0 && (
    <button
      type="button"
      className="azu-outline-button"
      onClick={() => {
        nav.open({ kind: 'milestone', projectId: project.id });
      }}
    >
      <Icon name="flag" />
      Add the first milestone
    </button>
  );

  if (board)
    return (
      <DayBoard view={view} {...board}>
        {first}
      </DayBoard>
    );
  return (
    <section
      className={`azu-card azu-road${straight ? ' is-straight' : ''}`}
      aria-label="Milestones"
    >
      <div className="azu-road-head">
        <h2 className="azu-group-title">Milestones</h2>
        <strong className="azu-project-share">{Math.round(view.progress * 100)}%</strong>
      </div>
      <div ref={box} className="azu-road-scroll">
        <div className="azu-road-map" style={{ width: width || '100%' }}>
          {width > 0 && (
            <svg width={width} height={LOW + 20} aria-hidden="true">
              {style === 'paper' ? (
                <RuledBar stops={stops} column={column} share={share} />
              ) : (
                <>
                  {stretches.map((d, i) => (
                    <path key={`b${String(i)}`} className="azu-road-base" d={d} />
                  ))}
                  {style === 'line' &&
                    stretches.map((d, i) => (
                      <path key={`r${String(i)}`} className="azu-road-rail" d={d} />
                    ))}
                  {stretches.map((d, i) => {
                    const lit = Math.max(0, Math.min(1, share - i));
                    return lit > 0 ? (
                      <path
                        key={`l${String(i)}`}
                        className="azu-road-lit"
                        style={{ animationDelay: `${String(i * 90)}ms` }}
                        d={d}
                        pathLength={1}
                        strokeDasharray={`${String(lit)} 2`}
                      />
                    ) : null;
                  })}
                </>
              )}
            </svg>
          )}
          <ol className="azu-list">
            {milestones.map((m, i) => {
              const { x, y } = at(i);
              const total = m.openTasks + m.doneTasks;
              return (
                <li key={m.milestone.id}>
                  <button
                    type="button"
                    className={`azu-road-stop${m.done ? ' is-done' : ''}${i === now ? ' is-now' : ''}`}
                    style={{
                      width: column,
                      transform: `translate(${String(x - column / 2)}px, ${String(y - 24)}px)`,
                    }}
                    onClick={() => {
                      nav.open({
                        kind: 'milestone',
                        projectId: project.id,
                        milestoneId: m.milestone.id,
                      });
                    }}
                  >
                    <span className="azu-road-gem">{m.done && <Icon name="check" />}</span>
                    <strong>{m.milestone.shortName}</strong>
                    <span>
                      {m.done
                        ? 'Reached'
                        : total > 0 && i === now
                          ? `${String(m.doneTasks)} of ${String(total)}`
                          : `Until ${shortDate(m.milestone.end, today)}`}
                    </span>
                  </button>
                </li>
              );
            })}
            <li>
              <span
                className={`azu-road-stop is-goal${view.progress >= 1 ? ' is-done' : ''}`}
                style={{
                  width: column,
                  transform: `translate(${String(goal.x - column / 2)}px, ${String(goal.y - 24)}px)`,
                }}
              >
                <span className="azu-road-gem">
                  <Icon name="star" />
                </span>
                <strong>Goal</strong>
                <span>
                  {project.dates.end ? shortDate(project.dates.end, today) : 'No end date'}
                </span>
              </span>
            </li>
          </ol>
        </div>
      </div>
      {first}
    </section>
  );
}

/** The road on squared paper: a box up to every stop, hatched by hand as far as it got. */
function RuledBar({
  stops,
  column,
  share,
}: {
  readonly stops: number;
  readonly column: number;
  readonly share: number;
}) {
  const [top, bottom, step] = [HIGH - 16, HIGH + 16, 7];
  const until = share * column;
  return (
    <>
      {Array.from({ length: Math.floor(until / step) }, (_, i) => {
        // Uneven on purpose, and the same every time.
        const lean = 6 + ((i * 7) % 4);
        const x = i * step + ((i * 5) % 3);
        return (
          <path
            key={`h${String(i)}`}
            className="azu-road-hatch"
            d={`M${String(x + 1)} ${String(bottom - 3 - (i % 3))}L${String(Math.min(x + lean, until))} ${String(top + 3 + ((i * 3) % 4))}`}
          />
        );
      })}
      {Array.from({ length: stops }, (_, i) => (
        <path
          key={i}
          className="azu-road-box"
          d={`M${String(i * column + 1)} ${String(top + (i % 2))}H${String((i + 1) * column - 1)}V${String(bottom)}H${String(i * column + 1)}Z`}
        />
      ))}
    </>
  );
}
