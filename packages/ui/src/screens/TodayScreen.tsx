import { useEffect, useState, type ReactNode } from 'react';
import {
  addDays,
  describeDate,
  describeSchedule,
  type CivilDate,
  type Task,
  type TaskSchedule,
  type TodayItem,
  XP,
} from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { monthYear, plural } from '../dates.js';
import { useCountUp, useWide } from '../effects.js';
import { tick } from '../haptics.js';
import { levelShare } from '../levels/ranks.js';
import { useNav } from '../navigation.js';
import { Dial } from '../components/Dial.js';
import { Heatmap } from '../components/Heatmap.js';
import { Icon } from '../components/Icon.js';
import { Empty, Loading, ProgressBar } from '../components/Screen.js';
import { TabHeader } from '../components/TabHeader.js';
import { endTimeOf, TaskRow } from '../components/TaskRow.js';
import { useComplete, useSayUndone } from '../components/complete.js';
import { useToast } from '../components/UndoToast.js';
import { daysSince, lastBackupText } from './BackupSection.js';
import { CloudNotice } from '../sync/CloudNotice.js';
import { TipReminder } from '../tips/tips.js';
import { DayRail, QuestMap } from '../components/DayPicker.js';
import { ALL, Lens, matchesLens, type LensValue } from '../components/Lens.js';

function Group({
  title,
  count,
  action,
  children,
}: {
  readonly title: string;
  readonly count: number;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <section className="azu-group">
      <div className="azu-group-head">
        <h2 className="azu-group-title">{title}</h2>
        {action}
      </div>
      <ul className="azu-list">{children}</ul>
    </section>
  );
}

/** What Today shows: a day (null follows the real today) and what it is narrowed to. */
export interface Home {
  readonly picked: CivilDate | null;
  readonly lens: LensValue;
}
/** On a fuller day each mark stands for more than one thing, so they still fit on a phone. */
const MAX_MARKS = 20;
export const HOME: Home = { picked: null, lens: ALL };

export function TodayScreen({
  home,
  onHome,
  onAdd,
}: {
  readonly home: Home;
  readonly onHome: (h: Home) => void;
  /** Does what the + button does. */
  readonly onAdd: () => void;
}) {
  const { api, refresh, now } = useApp();
  const nav = useNav();
  const toast = useToast();
  const complete = useComplete();
  const sayUndone = useSayUndone();
  const { picked, lens } = home;
  const setPicked = (day: CivilDate | null) => {
    onHome({ ...home, picked: day });
  };
  const [mapOpen, setMapOpen] = useState(false);
  const data = useData((a) => a.today(picked ?? undefined), `today-${picked ?? ''}`);
  const realToday = data.state === 'ready' ? data.data.today : null;
  const pick = (d: CivilDate) => {
    setPicked(d === realToday ? null : d);
  };
  // Arrow keys move a day, T comes back to today; not while typing or with a sheet open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!realToday || e.ctrlKey || e.metaKey || e.altKey || mapOpen) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      const current = picked ?? realToday;
      const next =
        e.key === 'ArrowLeft'
          ? addDays(current, -1)
          : e.key === 'ArrowRight'
            ? addDays(current, 1)
            : e.key === 't' || e.key === 'T'
              ? realToday
              : null;
      if (!next) return;
      e.preventDefault();
      onHome({ ...home, picked: next === realToday ? null : next });
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [home, onHome, picked, realToday, mapOpen]);
  const backup = useData((a) => a.backups?.status() ?? Promise.resolve(null), 'backup-status');
  const ready = data.state === 'ready' ? data.data : null;
  const wide = useWide(960);
  const projects = useData((a) => a.projects(), 'projects');
  const projectNames = new Map(
    projects.state === 'ready' ? projects.data.map((p) => [p.project.id, p.project.title]) : [],
  );
  const planned = useData((a) => a.planned(), 'planned');
  const xpToday = useCountUp(ready ? ready.stats.xpToday : null);

  if (data.state === 'loading') return <Loading />;
  if (data.state === 'error') return <p role="alert">Could not load Today: {data.error}</p>;
  const { stats, today } = data.data;
  // What the Inbox screen lists: tasks without a date and those for a later day.
  const waiting = data.data.inboxCount + (planned.state === 'ready' ? planned.data.length : 0);
  const isToday = data.data.view.date === today;
  const keep = (i: TodayItem) => matchesLens(i.task, lens);
  const full = data.data.view;
  const view = {
    ...full,
    overdue: full.overdue.filter((t) => matchesLens(t, lens)),
    timed: full.timed.filter(keep),
    anytime: full.anytime.filter(keep),
    done: full.done.filter(keep),
  };

  const toggle = (item: TodayItem, done: boolean) => {
    if (done) tick();
    const t = item.task;
    void (
      t.schedule.kind === 'recurring'
        ? api.setOccurrence(t.id, view.date, done ? 'done' : null).then((r) => {
            if (!r.ok) toast({ message: errorText(r.error) });
            return r.ok;
          })
        : complete(t, done ? 'completed' : 'pending')
    ).then((changed) => {
      if (!changed) return;
      refresh();
      if (!done)
        sayUndone(t.title, stats.totalXp, () => {
          toggle(item, true);
        });
    });
  };
  // Tasks for one day that has passed; the ones over several days keep their dates.
  const late = view.overdue.filter((t) => t.schedule.horizon === 'dated');
  const bringUp = late.length > 0 && (
    <button
      type="button"
      className="azu-text-button"
      onClick={() => {
        const move = (to: (t: Task) => TaskSchedule) =>
          Promise.all(late.map((t) => api.updateTask(t.id, { schedule: to(t) }))).then((all) => {
            refresh();
            return all.every((r) => r.ok);
          });
        void move((t) =>
          t.schedule.horizon === 'dated' ? { ...t.schedule, date: today } : t.schedule,
        ).then((ok) => {
          if (!ok) toast({ message: 'Some tasks could not be moved. Try again.' });
          else
            toast({
              message: `${plural(late.length, 'task')} moved to today.`,
              undo: () => void move((t) => t.schedule),
            });
        });
      }}
    >
      Move to today
    </button>
  );
  // Done items keep their place, so the line lights up where the work was and nothing jumps.
  const isDone = new Set(view.done.map((i) => i.task.id));
  const scheduled = [...view.timed, ...view.done.filter((i) => i.startTime)].sort(
    (a, b) =>
      (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
      a.task.title.localeCompare(b.task.title),
  );
  const anytime = [...view.anytime, ...view.done.filter((i) => !i.startTime)].sort(
    (a, b) =>
      a.task.sortKey.localeCompare(b.task.sortKey) || a.task.title.localeCompare(b.task.title),
  );
  const next = isToday ? [...scheduled, ...anytime].find((i) => !isDone.has(i.task.id)) : undefined;
  const row = (item: TodayItem) => {
    const done = isDone.has(item.task.id);
    const project = item.task.projectId ? projectNames.get(item.task.projectId) : undefined;
    return (
      <TaskRow
        key={item.task.id}
        tour={item === next}
        title={item.task.title}
        detail={project ?? (item.task.schedule.kind === 'recurring' ? 'Habit' : undefined)}
        time={item.startTime ?? undefined}
        end={endTimeOf(item.task)}
        done={done}
        next={item === next}
        onToggle={() => {
          toggle(item, !done);
        }}
        onOpen={() => {
          nav.open({ kind: 'editor', taskId: item.task.id });
        }}
      />
    );
  };
  const overdueRow = (t: Task) => (
    <TaskRow
      key={t.id}
      title={t.title}
      detail={describeSchedule(t.schedule)}
      done={false}
      onToggle={() => {
        toggle({ task: t, occurrence: undefined, startTime: null }, true);
      }}
      onOpen={() => {
        nav.open({ kind: 'editor', taskId: t.id });
      }}
    />
  );

  const due = view.timed.length + view.anytime.length + view.done.length;
  const nothingDue = due === 0 && view.overdue.length === 0;

  return (
    <div className="azu-today">
      <div className="azu-today-top">
        <TabHeader
          title={
            <button
              type="button"
              className="azu-date-button"
              aria-haspopup="dialog"
              aria-label={`${isToday ? 'Today, ' : ''}${describeDate(view.date)}`}
              title="Open the calendar"
              onClick={() => {
                setMapOpen(true);
              }}
            >
              <span className="azu-date-main">
                {isToday ? 'Today' : describeDate(view.date).replace(/ \D+$/, '')}
              </span>
              <span className="azu-date-sub">
                {isToday ? describeDate(view.date) : monthYear(view.date)}
                <Icon name="down" />
              </span>
            </button>
          }
        />
        <CloudNotice />
        {isToday && <TipReminder />}
        <div className="azu-rail-wrap" data-tour="days">
          {!isToday && (
            <button
              type="button"
              className="azu-chip azu-back-today"
              aria-label="Back to today"
              onClick={() => {
                setPicked(null);
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4" />
              </svg>
              Today
            </button>
          )}
          <DayRail selected={view.date} today={today} onPick={pick} />
        </div>
      </div>
      <aside className="azu-today-side" aria-label={isToday ? "Today's progress" : 'Progress'}>
        {due > 0 && (
          <section className="azu-hero azu-day-hero">
            <Dial done={view.done.length} total={due} label="Done today">
              <strong aria-hidden="true">
                {view.done.length}/{due}
              </strong>
              <small aria-hidden="true">done</small>
            </Dial>
            {/* The same count as marks to fill, for the styles that draw no dial. */}
            <span className="azu-day-marks" aria-hidden="true">
              {Array.from({ length: Math.min(due, MAX_MARKS) }, (_, i) => (
                <span
                  key={i}
                  className={
                    i < Math.floor((view.done.length / due) * Math.min(due, MAX_MARKS))
                      ? 'is-done'
                      : undefined
                  }
                />
              ))}
              <strong>
                {view.done.length}/{due}
              </strong>
            </span>
            <div className="azu-day-hero-text">
              <p className="azu-sr">
                {view.done.length} of {due} done
              </p>
              <p className="azu-hero-line">
                {view.done.length === due ? (
                  'Everything is done'
                ) : isToday && view.overdue.length === 0 ? (
                  <>
                    {due - view.done.length} to go for a <em>daily sweep</em>
                  </>
                ) : (
                  `${String(due - view.done.length)} ${view.date < today ? 'not done' : 'to go'}`
                )}
              </p>
              {isToday && (
                <>
                  <button
                    type="button"
                    className="azu-day-hero-xp azu-muted"
                    aria-label={`Level ${String(stats.level)}, ${String(xpToday)} of ${String(XP.dailyCap)} XP today. Levels and rewards`}
                    onClick={() => {
                      nav.open({ kind: 'levels' });
                    }}
                  >
                    <span>Level {stats.level}</span>
                    <span>
                      {stats.xpForNextLevel === null
                        ? 'The highest'
                        : `${String(stats.xpForNextLevel - stats.xpIntoLevel)} XP to level ${String(stats.level + 1)}`}
                    </span>
                  </button>
                  <ProgressBar
                    value={levelShare(stats)}
                    label={`Level ${String(stats.level)} progress`}
                  />
                  <p className="azu-day-hero-daily azu-muted">
                    {xpToday} / {XP.dailyCap} XP today
                  </p>
                </>
              )}
            </div>
          </section>
        )}
        {wide && <Activity />}
      </aside>
      <div className="azu-today-rest">
        <Lens
          value={lens}
          onChange={(next) => {
            onHome({ ...home, lens: next });
          }}
        >
          <button
            type="button"
            className="azu-chip"
            onClick={() => {
              nav.open({ kind: 'inbox' });
            }}
          >
            <Icon name="inbox" />
            Inbox{waiting > 0 ? ` ${String(waiting)}` : ''}
          </button>
        </Lens>
        {mapOpen && (
          <QuestMap
            selected={view.date}
            today={today}
            onPick={pick}
            onClose={() => {
              setMapOpen(false);
            }}
          />
        )}
        <div className="azu-content azu-day-swap" key={`${view.date}-${lensKey(lens)}`}>
          {backup.state === 'ready' &&
            backup.data !== null &&
            (() => {
              const days = daysSince(backup.data.lastBackupUtc, now());
              // After 7 days, or with no backup yet once an earlier day is worth keeping (§11.1), so
              // it never pushes the list down under the first ticks.
              const due = days === null ? stats.totalXp > stats.xpToday : days >= 7;
              return due ? (
                <div className="azu-banner" role="note">
                  <span>{lastBackupText(days)}</span>
                  <button
                    type="button"
                    className="azu-text-button"
                    onClick={() => {
                      nav.open({ kind: 'settings', at: 'backup' });
                    }}
                  >
                    Back up
                  </button>
                </div>
              ) : null;
            })()}
          {nothingDue ? (
            <Empty
              icon="today"
              title={
                lens.kind !== 'all'
                  ? `Nothing here for ${isToday ? 'today' : describeDate(view.date)}`
                  : isToday
                    ? 'Nothing due today'
                    : `Nothing planned for ${describeDate(view.date)}`
              }
            >
              <button type="button" className="azu-button" onClick={onAdd}>
                {lens.kind === 'all'
                  ? 'Add a task or habit'
                  : lens.kind === 'habits'
                    ? 'Add a habit'
                    : 'Add a task'}
              </button>
            </Empty>
          ) : (
            <>
              <Group title="Overdue" count={view.overdue.length} action={bringUp}>
                {view.overdue.map(overdueRow)}
              </Group>
              <Group title="Scheduled" count={scheduled.length}>
                {scheduled.map(row)}
              </Group>
              <Group title="Anytime" count={anytime.length}>
                {anytime.map(row)}
              </Group>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const ACTIVITY_DAYS = 98;

/** The last 14 weeks at a glance, beside the day where there is room. */
function Activity() {
  const history = useData((a) => a.xpHistory(), 'xpHistory');
  if (history.state !== 'ready') return null;
  return (
    <section className="azu-side-card">
      <h2 className="azu-group-title">Last 14 weeks</h2>
      <Heatmap days={history.data.slice(-ACTIVITY_DAYS)} />
    </section>
  );
}

function lensKey(l: LensValue): string {
  return l.kind === 'project' ? `${l.id}-${l.milestone ?? ''}` : l.kind;
}
