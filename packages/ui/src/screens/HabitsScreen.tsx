import { describeSchedule, type HabitDay, weekdayOf } from '@azu/core';
import { useData } from '../context.js';
import { useNav } from '../navigation.js';
import { Empty, Loading } from '../components/Screen.js';
import { SampleHabits } from '../sheets/SampleHabits.js';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const LABEL: Record<HabitDay, string> = {
  done: 'done',
  skipped: 'skipped',
  missed: 'missed',
  open: 'still open',
  not_due: 'not due',
};

export function HabitsScreen() {
  const nav = useNav();
  const data = useData((a) => a.habits(), 'habits');
  if (data.state === 'loading') return <Loading />;
  if (data.state === 'error') return <p role="alert">Could not load habits: {data.error}</p>;
  return (
    <>
      <header className="azu-header">
        <h1>Habits</h1>
        {data.data.length > 0 && (
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              nav.open({ kind: 'quickAdd', habit: true });
            }}
          >
            New habit
          </button>
        )}
      </header>
      <div className="azu-content">
        {data.data.length === 0 ? (
          <Empty title="No habits yet">
            <p className="azu-muted">Pick a few to start:</p>
            <SampleHabits onDone={() => undefined} />
            <p className="azu-muted">Or type your own, like “stretch every day 7am”.</p>
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                nav.open({ kind: 'quickAdd', habit: true });
              }}
            >
              Add a habit
            </button>
          </Empty>
        ) : (
          <ul className="azu-list">
            {data.data.map((h) => (
              <li key={h.task.id} className="azu-card-item">
                <button
                  type="button"
                  className="azu-card"
                  onClick={() => {
                    nav.open({ kind: 'editor', taskId: h.task.id });
                  }}
                >
                  <span className="azu-row-title">
                    {h.task.title}
                    {h.task.status === 'paused' ? ' (paused)' : ''}
                  </span>
                  <span className="azu-row-detail">{describeSchedule(h.task.schedule)}</span>
                  <span className="azu-week">
                    {h.week.map((w) => (
                      <span
                        key={w.date}
                        className={`azu-dot is-${w.state}`}
                        title={`${DAY[weekdayOf(w.date)]}: ${LABEL[w.state]}`}
                      >
                        <span className="azu-sr">{`${DAY[weekdayOf(w.date)]}: ${LABEL[w.state]}`}</span>
                        <span aria-hidden="true">{DAY[weekdayOf(w.date)].charAt(0)}</span>
                      </span>
                    ))}
                  </span>
                  <span className="azu-row-detail">Strength {h.strength}%</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
