import { useState, type ReactNode } from 'react';
import { describeDate, describeSchedule, type Task, type TodayItem } from '@azu/core';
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
  const data = useData((a) => a.today(), 'today');
  const backup = useData((a) => a.backups?.status() ?? Promise.resolve(null), 'backup-status');
  const ready = data.state === 'ready' ? data.data : null;
  const dueCount = ready
    ? ready.view.timed.length + ready.view.anytime.length + ready.view.done.length
    : 0;
  const celebration = useCelebration(
    ready ? ready.stats.level : null,
    ready
      ? dueCount > 0 && ready.view.done.length === dueCount && ready.view.overdue.length === 0
      : null,
  );
  const xpToday = useCountUp(ready ? ready.stats.xpToday : null);

  if (data.state === 'loading') return <Loading />;
  if (data.state === 'error') return <p role="alert">Could not load Today: {data.error}</p>;
  const { view, stats, inboxCount } = data.data;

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
      <header className="azu-header">
        <h1>{describeDate(view.date)}</h1>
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
      <div className="azu-content">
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
        <button
          type="button"
          className="azu-link-row"
          onClick={() => {
            nav.open({ kind: 'inbox' });
          }}
        >
          Inbox{inboxCount > 0 ? ` · ${String(inboxCount)}` : ''}
        </button>
        {due > 0 && (
          <section className="azu-hero" aria-label="Today's progress">
            <p className="azu-hero-line">
              {view.done.length} of {due} done
            </p>
            <ProgressBar value={view.done.length / due} label="Done today" />
            <p className="azu-muted">+{xpToday} XP today</p>
            {view.done.length < due && view.overdue.length === 0 && (
              <p className="azu-muted">{due - view.done.length} to go for a daily sweep</p>
            )}
          </section>
        )}
        {nothingDue ? (
          <Empty title="Nothing due today">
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
            <Group title="Done today" count={view.done.length} collapsible>
              {view.done.map((i) => row(i, true))}
            </Group>
          </>
        )}
      </div>
    </>
  );
}
