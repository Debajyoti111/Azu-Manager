import { useEffect, useState, type ReactNode } from 'react';
import {
  addDays,
  describeDate,
  describeSchedule,
  type CivilDate,
  type Task,
  type TodayItem,
} from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { useCountUp } from '../effects.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';
import { Empty, Loading, ProgressBar } from '../components/Screen.js';
import { TaskRow } from '../components/TaskRow.js';
import { useToast } from '../components/UndoToast.js';
import { Celebration, useCelebration } from '../components/Celebration.js';
import { Avatar, useAvatar } from '../components/Avatar.js';
import { AccountMenu } from '../components/AccountMenu.js';
import { daysSince, lastBackupText } from './BackupSection.js';
import { CloudNotice } from '../sync/CloudNotice.js';
import { DayRail, QuestMap } from '../components/DayPicker.js';
import { ALL, Lens, matchesLens, type LensValue } from '../components/Lens.js';

function Group({
  title,
  count,
  collapsible = false,
  children,
}: {
  readonly title: string;
  readonly count: number;
  readonly collapsible?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(!collapsible);
  if (count === 0) return null;
  return (
    <section className="azu-group">
      {collapsible ? (
        <button
          type="button"
          className="azu-group-title azu-group-toggle"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {title} ({count})
        </button>
      ) : (
        <h2 className="azu-group-title">{title}</h2>
      )}
      {open && <ul className="azu-list">{children}</ul>}
    </section>
  );
}

export function TodayScreen() {
  const { api, refresh, now } = useApp();
  const nav = useNav();
  const avatar = useAvatar();
  const toast = useToast();
  // null = follow the real today, so the screen rolls over at midnight by itself.
  const [picked, setPicked] = useState<CivilDate | null>(null);
  const [lens, setLens] = useState<LensValue>(ALL);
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
      setPicked(next === realToday ? null : next);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [picked, realToday, mapOpen]);
  const backup = useData((a) => a.backups?.status() ?? Promise.resolve(null), 'backup-status');
  const ready = data.state === 'ready' ? data.data : null;
  const dueCount = ready
    ? ready.view.timed.length + ready.view.anytime.length + ready.view.done.length
    : 0;
  // A sweep counts only on the real today; flipping to an all-done past day is no win.
  const onToday = ready !== null && ready.view.date === ready.today;
  const celebration = useCelebration(
    ready ? ready.stats.level : null,
    ready && onToday
      ? dueCount > 0 && ready.view.done.length === dueCount && ready.view.overdue.length === 0
      : null,
  );
  const xpToday = useCountUp(ready ? ready.stats.xpToday : null);

  if (data.state === 'loading') return <Loading />;
  if (data.state === 'error') return <p role="alert">Could not load Today: {data.error}</p>;
  const { stats, inboxCount, today } = data.data;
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

  const run = (p: Promise<{ ok: boolean; error?: unknown }>) => {
    void p.then((r) => {
      if (r.ok) refresh();
      else toast({ message: 'That did not work. Try again.' });
    });
  };
  const toggle = (item: TodayItem, done: boolean) => {
    if (done) tick();
    const t = item.task;
    if (t.schedule.kind === 'recurring')
      run(api.setOccurrence(t.id, view.date, done ? 'done' : null));
    else
      void api.setCompleted(t.id, done).then((r) => {
        if (r.ok) refresh();
        else toast({ message: errorText(r.error) });
      });
  };
  const row = (item: TodayItem, done: boolean) => (
    <TaskRow
      key={item.task.id}
      title={item.task.title}
      detail={item.startTime ?? (item.task.schedule.kind === 'recurring' ? 'Habit' : undefined)}
      done={done}
      onToggle={() => {
        toggle(item, !done);
      }}
      onOpen={() => {
        nav.open({ kind: 'editor', taskId: item.task.id });
      }}
    />
  );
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
    <>
      <Celebration reward={celebration.reward} />
      <CloudNotice />
      <header className="azu-header azu-today-head">
        <h1>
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
            <span className="azu-date-main">{isToday ? 'Today' : describeDate(view.date)}</span>
            {isToday && <span className="azu-date-sub">{describeDate(view.date)}</span>}
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="5" width="18" height="16" rx="2" />
              <path d="M3 10h18M8 3v4M16 3v4" />
            </svg>
          </button>
        </h1>
        <button
          type="button"
          className="azu-icon-button"
          aria-label="Search"
          title="Search (Ctrl+F)"
          onClick={() => {
            nav.open({ kind: 'search' });
          }}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </button>
        <AccountMenu
          className="azu-badge"
          placement="down"
          label={`Level ${String(stats.level)}, ${String(stats.totalXp)} XP. Profiles and settings`}
          onSettings={() => {
            nav.open({ kind: 'progress' });
          }}
        >
          {avatar.kind !== 'none' && <Avatar pref={avatar} size="sm" />}
          Lv {stats.level}
        </AccountMenu>
      </header>
      <div className="azu-rail-wrap">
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
      <Lens value={lens} onChange={setLens} />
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
            // After 7 days, or once there is something worth keeping and no backup yet (§11.1).
            const due = days === null ? stats.totalXp > 0 : days >= 7;
            return due ? (
              <div className="azu-banner" role="note">
                <span>{lastBackupText(days)}</span>
                <button
                  type="button"
                  className="azu-text-button"
                  onClick={() => {
                    nav.open({ kind: 'progress' });
                  }}
                >
                  Back up
                </button>
              </div>
            ) : null;
          })()}
        {isToday && (
          <button
            type="button"
            className="azu-link-row"
            onClick={() => {
              nav.open({ kind: 'inbox' });
            }}
          >
            Inbox{inboxCount > 0 ? ` · ${String(inboxCount)}` : ''}
          </button>
        )}
        {due > 0 && (
          <section className="azu-hero" aria-label={isToday ? "Today's progress" : 'Progress'}>
            <p className="azu-hero-line">
              {view.done.length} of {due} done
            </p>
            <ProgressBar value={view.done.length / due} label="Done today" />
            {isToday && <p className="azu-muted">+{xpToday} XP today</p>}
            {isToday && view.done.length < due && view.overdue.length === 0 && (
              <p className="azu-muted">{due - view.done.length} to go for a daily sweep</p>
            )}
          </section>
        )}
        {nothingDue ? (
          <Empty
            title={
              lens.kind !== 'all'
                ? `Nothing here for ${isToday ? 'today' : describeDate(view.date)}`
                : isToday
                  ? 'Nothing due today'
                  : `Nothing planned for ${describeDate(view.date)}`
            }
          >
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                nav.open({ kind: 'quickAdd' });
              }}
            >
              Add a task or habit
            </button>
          </Empty>
        ) : (
          <>
            <Group title="Overdue" count={view.overdue.length} collapsible>
              {view.overdue.map(overdueRow)}
            </Group>
            <Group title="Scheduled" count={view.timed.length}>
              {view.timed.map((i) => row(i, false))}
            </Group>
            <Group title="Anytime" count={view.anytime.length}>
              {view.anytime.map((i) => row(i, false))}
            </Group>
            <Group title={isToday ? 'Done today' : 'Done'} count={view.done.length} collapsible>
              {view.done.map((i) => row(i, true))}
            </Group>
          </>
        )}
      </div>
    </>
  );
}

function lensKey(l: LensValue): string {
  return l.kind === 'project' ? `${l.id}-${l.milestone ?? ''}` : l.kind;
}
