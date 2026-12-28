import { useState } from 'react';
import { type CivilDate, describeDate, type EntityId, type Task } from '@azu/core';
import { useApp, useData } from '../context.js';
import { motionAllowed } from '../effects.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';
import { Icon } from '../components/Icon.js';
import { Empty, Loading, Screen } from '../components/Screen.js';
import { endTimeOf, TaskRow } from '../components/TaskRow.js';
import { useComplete } from '../components/complete.js';
import { useToast } from '../components/UndoToast.js';

/** How long a checked-off task stays, ticked, before it leaves the list. */
const LEAVE_MS = 420;

/** What waits: tasks without a date, and tasks planned for a later day. */
export function InboxScreen({ added }: { readonly added?: EntityId | undefined }) {
  const { api, refresh } = useApp();
  const nav = useNav();
  const complete = useComplete();
  const toast = useToast();
  const data = useData(async (a) => {
    const [undated, planned] = await Promise.all([a.inbox(), a.planned()]);
    return { undated, planned };
  }, 'inbox');
  const projects = useData((a) => a.projects(), 'projects');
  // Ticked and on their way out; the list reloads once the row has moved away.
  const [gone, setGone] = useState<ReadonlySet<EntityId>>(() => new Set());

  const finish = (t: Task) => {
    if (gone.has(t.id)) return;
    tick();
    setGone((s) => new Set(s).add(t.id));
    const back = () => {
      setGone((s) => new Set([...s].filter((id) => id !== t.id)));
    };
    void complete(t, 'completed').then((done) => {
      if (!done) {
        back();
        return;
      }
      toast({
        message: `“${t.title}” is done.`,
        undo: () => {
          void api.setCompleted(t.id, false).then(() => {
            back();
            refresh();
          });
        },
      });
      setTimeout(refresh, motionAllowed() ? LEAVE_MS : 0);
    });
  };
  const row = (t: Task) => {
    const project =
      projects.state === 'ready'
        ? projects.data.find((p) => p.project.id === t.projectId)?.project.title
        : undefined;
    const day = dayOf(t);
    return (
      <TaskRow
        key={t.id}
        title={t.title}
        detail={[day && describeDate(day), project].filter(Boolean).join(' · ') || undefined}
        time={
          t.schedule.horizon === 'dated' || t.schedule.horizon === 'long_term'
            ? (t.schedule.startTime ?? undefined)
            : undefined
        }
        end={endTimeOf(t)}
        done={gone.has(t.id)}
        leaving={gone.has(t.id)}
        fresh={t.id === added}
        onToggle={() => {
          finish(t);
        }}
        onOpen={() => {
          nav.open({ kind: 'editor', taskId: t.id });
        }}
      />
    );
  };

  return (
    <Screen
      title="Inbox"
      onBack={nav.close}
      actions={
        <button
          type="button"
          className="azu-icon-button azu-head-end"
          aria-label="Add task"
          title="Add task"
          onClick={() => {
            nav.open({ kind: 'quickAdd', make: 'task' });
          }}
        >
          <Icon name="plus" />
        </button>
      }
    >
      {data.state === 'loading' && <Loading />}
      {data.state === 'error' && <p role="alert">{data.error}</p>}
      {data.state === 'ready' &&
        (data.data.undated.length + data.data.planned.length === 0 ? (
          <Empty icon="inbox" title="Capture now, plan later">
            <p className="azu-muted">
              Tasks without a date wait here, and so do tasks for a later day.
            </p>
          </Empty>
        ) : (
          <>
            {data.data.undated.length > 0 && (
              <section className="azu-group">
                <h2 className="azu-group-title">No date yet</h2>
                <p className="azu-muted azu-under">Tap a task to give it a day.</p>
                <ul className="azu-list">{data.data.undated.map(row)}</ul>
              </section>
            )}
            {data.data.planned.length > 0 && (
              <section className="azu-group">
                <h2 className="azu-group-title">Planned</h2>
                <p className="azu-muted azu-under">These move to Today on their day.</p>
                <ul className="azu-list">{data.data.planned.map(row)}</ul>
              </section>
            )}
          </>
        ))}
    </Screen>
  );
}

function dayOf(t: Task): CivilDate | null {
  if (t.schedule.horizon === 'dated') return t.schedule.date;
  return t.schedule.horizon === 'long_term' ? t.schedule.dateRange.start : null;
}
