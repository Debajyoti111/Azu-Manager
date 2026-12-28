import {
  addDays,
  type CivilDate,
  describeDate,
  describeSchedule,
  diffDays,
  type HabitDay,
  type HabitView,
  maskDays,
  type TaskSchedule,
  weekdayOf,
} from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { sparkBurst } from '../effects.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';
import { useSayUndone } from '../components/complete.js';
import { Icon } from '../components/Icon.js';
import { Empty, Loading } from '../components/Screen.js';
import { TabHeader } from '../components/TabHeader.js';
import { useToast } from '../components/UndoToast.js';
import { SampleHabits } from '../sheets/SampleHabits.js';

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const LONG_DAY = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;
const LABEL: Record<HabitDay, string> = {
  done: 'done',
  skipped: 'skipped',
  missed: 'missed',
  open: 'still open',
  not_due: 'not due',
};

/** When the habit is due, in words short enough for a card. */
function habitDays(s: TaskSchedule): string {
  if (s.kind !== 'recurring') return describeSchedule(s);
  const days = maskDays(s.weekdays);
  const names = days.map((d) => DAY[d]);
  const which =
    days.length === 7
      ? 'Every day'
      : names.length > 1
        ? `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`
        : names.join('');
  if (s.horizon !== 'intraday') return which;
  return s.endTime === null
    ? `${which} at ${s.startTime}`
    : `${which}, ${s.startTime} to ${s.endTime}`;
}

/** The weekday it is next due on, for a habit that rests today. */
function nextDay(s: TaskSchedule, today: CivilDate): string | null {
  if (s.kind !== 'recurring') return null;
  const now = weekdayOf(today);
  const days = maskDays(s.weekdays);
  // It may start later, or be over.
  const { start, end } = s.activeDateRange ?? { start: null, end: null };
  const wait = start === null ? 0 : Math.max(0, diffDays(start, today) - 1);
  const ahead = [1, 2, 3, 4, 5, 6, 7]
    .map((n) => n + wait)
    .find((n) => days.some((d) => d === (now + n) % 7));
  if (ahead === undefined) return null;
  const day = addDays(today, ahead);
  if (end !== null && day > end) return null;
  if (ahead > 7) return describeDate(day);
  return ahead === 1 ? 'tomorrow' : `on ${LONG_DAY[(now + ahead) % 7] ?? ''}`;
}

/** The week ends today, so its last day is the one the big button ticks. */
const todayOf = (h: HabitView) => h.week.at(-1);

function HabitCard({ habit }: { readonly habit: HabitView }) {
  const { api, refresh } = useApp();
  const nav = useNav();
  const toast = useToast();
  const sayUndone = useSayUndone();
  const { task, week, strength } = habit;
  const today = todayOf(habit);
  const done = today?.state === 'done';
  const paused = task.status === 'paused';
  const rests = today?.state === 'not_due' && !paused;
  const next = rests ? nextDay(task.schedule, today.date) : null;
  return (
    <li className={`azu-habit${done ? ' is-done' : ''}`}>
      <button
        type="button"
        className="azu-card"
        onClick={() => {
          nav.open({ kind: 'editor', taskId: task.id });
        }}
      >
        <span className={`azu-habit-name${rests ? ' is-resting' : ''}`}>
          {rests && <span className="azu-rest-pill">Not due today</span>}
          <span className="azu-row-title">
            {task.title}
            {paused ? ' (paused)' : ''}
          </span>
          <span className="azu-row-detail">{habitDays(task.schedule)}</span>
          {next && <span className="azu-row-detail">Next {next}</span>}
        </span>
        <span className="azu-habit-foot">
          <span className="azu-week">
            {week.map((w) => {
              const name = DAY[weekdayOf(w.date)];
              return (
                <span
                  key={w.date}
                  className={`azu-dot is-${w.state}${w === today ? ' is-today' : ''}`}
                  title={`${name}: ${LABEL[w.state]}`}
                >
                  <span className="azu-sr">{`${name}: ${LABEL[w.state]}`}</span>
                  <span className="azu-dot-mark" aria-hidden="true">
                    {w.state === 'done' && <Icon name="check" />}
                    {w.state === 'skipped' && '–'}
                  </span>
                  <span className="azu-dot-day" aria-hidden="true">
                    {name.charAt(0)}
                  </span>
                </span>
              );
            })}
          </span>
          <span className="azu-strength">
            <span className="azu-sr">Strength {strength}%</span>
            <strong aria-hidden="true">{strength}%</strong>
            <small aria-hidden="true">strength</small>
          </span>
        </span>
      </button>
      {today && !paused && (done || today.state === 'open') && (
        <button
          type="button"
          className="azu-habit-check"
          aria-pressed={done}
          aria-label={done ? `Mark ${task.title} not done today` : `Mark ${task.title} done today`}
          onClick={(e) => {
            if (!done) {
              tick();
              sparkBurst(e.currentTarget);
            }
            void (async () => {
              const { totalXp } = await api.stats();
              const r = await api.setOccurrence(task.id, today.date, done ? null : 'done');
              if (!r.ok) {
                toast({ message: errorText(r.error) });
                return;
              }
              refresh();
              if (done)
                sayUndone(task.title, totalXp, () => {
                  void api.setOccurrence(task.id, today.date, 'done').then(refresh);
                });
            })();
          }}
        >
          {done && <Icon name="check" />}
        </button>
      )}
    </li>
  );
}

export function HabitsScreen() {
  const nav = useNav();
  const data = useData((a) => a.habits(), 'habits');
  if (data.state === 'loading') return <Loading />;
  if (data.state === 'error') return <p role="alert">Could not load habits: {data.error}</p>;
  const due = data.data.filter((h) => {
    const state = todayOf(h)?.state;
    return h.task.status !== 'paused' && (state === 'open' || state === 'done');
  });
  const done = due.filter((h) => todayOf(h)?.state === 'done').length;
  return (
    <>
      <TabHeader
        title="Habits"
        subtitle={
          due.length > 0 ? `${String(done)} of ${String(due.length)} done today` : undefined
        }
      />
      <div className="azu-content">
        {data.data.length === 0 ? (
          <Empty icon="habits" title="No habits yet">
            <p className="azu-muted">Pick a few to start:</p>
            <SampleHabits onDone={() => undefined} />
            <p className="azu-muted">Or type your own, like “stretch every day 7am”.</p>
            <button
              type="button"
              className="azu-outline-button"
              onClick={() => {
                nav.open({ kind: 'quickAdd', make: 'habit' });
              }}
            >
              Add a habit
            </button>
          </Empty>
        ) : (
          <>
            <ul className="azu-list azu-card-grid">
              {data.data.map((h) => (
                <HabitCard key={h.task.id} habit={h} />
              ))}
            </ul>
            <p className="azu-muted azu-habit-note">
              Strength grows each time you do a habit and fades slowly when you miss a day.
            </p>
          </>
        )}
      </div>
    </>
  );
}
