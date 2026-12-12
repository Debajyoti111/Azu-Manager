import { useState, type SyntheticEvent } from 'react';
import {
  dateRange,
  maskDays,
  parseCivilDate,
  parseWallTime,
  weekdayMaskFromDays,
  type CivilDate,
  type EntityId,
  type Result,
  type TaskSchedule,
  type Weekday,
  type WallTime,
} from '@azu/core';
import { errorText, type TaskDetail } from '../api.js';
import { useApp, useData } from '../context.js';
import { Loading } from '../components/Screen.js';
import { Sheet } from '../components/Sheet.js';
import { useToast } from '../components/UndoToast.js';
import { RemindersSection } from './RemindersSection.js';

const DAYS: readonly { day: Weekday; short: string; long: string }[] = [
  { day: 1, short: 'M', long: 'Monday' },
  { day: 2, short: 'T', long: 'Tuesday' },
  { day: 3, short: 'W', long: 'Wednesday' },
  { day: 4, short: 'T', long: 'Thursday' },
  { day: 5, short: 'F', long: 'Friday' },
  { day: 6, short: 'S', long: 'Saturday' },
  { day: 0, short: 'S', long: 'Sunday' },
];

type DateMode = 'none' | 'date' | 'range';

/** Form state as typed; turned into a TaskSchedule only on Save, where core validates it. */
interface Form {
  title: string;
  description: string;
  projectId: string;
  milestoneId: string;
  mode: DateMode;
  date: string;
  start: string;
  end: string;
  time: string;
  dueTime: string;
  weekdays: Set<Weekday>;
}

function formFrom(d: TaskDetail, today: CivilDate): Form {
  const s = d.task.schedule;
  const base: Form = {
    title: d.task.title,
    description: d.task.description,
    projectId: d.task.projectId ?? '',
    milestoneId: d.task.milestoneId ?? '',
    mode: 'none',
    date: today,
    start: today,
    end: today,
    time: '',
    dueTime: '',
    weekdays: new Set(),
  };
  switch (s.horizon) {
    case 'unscheduled':
      return base;
    case 'dated':
      return { ...base, mode: 'date', date: s.date, time: s.startTime ?? '' };
    case 'long_term':
      return {
        ...base,
        mode: 'range',
        start: s.dateRange.start,
        end: s.dateRange.end,
        time: s.startTime ?? '',
        dueTime: s.dueTime ?? '',
      };
    case 'intraday':
      return { ...base, weekdays: new Set(maskDays(s.weekdays)), time: s.startTime };
    case 'flexible':
      return { ...base, weekdays: new Set(maskDays(s.weekdays)) };
  }
}

const optTime = (v: string): Result<WallTime | null, string> => {
  if (v === '') return { ok: true, value: null };
  const t = parseWallTime(v);
  return t.ok ? t : { ok: false, error: 'That time is not valid.' };
};

function scheduleFrom(
  f: Form,
  habit: boolean,
  previous: TaskSchedule,
): Result<TaskSchedule, string> {
  const time = optTime(f.time);
  if (!time.ok) return time;
  if (habit) {
    const mask = weekdayMaskFromDays(f.weekdays);
    if (!mask.ok) return { ok: false, error: 'Pick at least one day.' };
    const activeDateRange = previous.kind === 'recurring' ? previous.activeDateRange : null;
    return {
      ok: true,
      value:
        time.value === null
          ? { kind: 'recurring', horizon: 'flexible', weekdays: mask.value, activeDateRange }
          : {
              kind: 'recurring',
              horizon: 'intraday',
              weekdays: mask.value,
              startTime: time.value,
              endTime: null,
              activeDateRange,
            },
    };
  }
  if (f.mode === 'none') return { ok: true, value: { kind: 'once', horizon: 'unscheduled' } };
  if (f.mode === 'date') {
    const date = parseCivilDate(f.date);
    if (!date.ok) return { ok: false, error: 'Pick a date.' };
    return {
      ok: true,
      value: {
        kind: 'once',
        horizon: 'dated',
        date: date.value,
        startTime: time.value,
        endTime: null,
      },
    };
  }
  const start = parseCivilDate(f.start);
  const end = parseCivilDate(f.end);
  if (!start.ok || !end.ok) return { ok: false, error: 'Pick a start and an end date.' };
  const range = dateRange(start.value, end.value);
  if (!range.ok) return { ok: false, error: 'The end must not be before the start.' };
  const due = optTime(f.dueTime);
  if (!due.ok) return due;
  return {
    ok: true,
    value: {
      kind: 'once',
      horizon: 'long_term',
      dateRange: range.value,
      startTime: time.value,
      endTime: null,
      dueTime: due.value,
    },
  };
}

export function TaskEditorSheet({
  taskId,
  onClose,
}: {
  readonly taskId: EntityId;
  readonly onClose: () => void;
}) {
  const detail = useData((a) => a.task(taskId), `task:${taskId}`);
  return (
    <Sheet title="Edit" onClose={onClose}>
      {detail.state === 'loading' && <Loading />}
      {detail.state === 'error' && <p role="alert">{detail.error}</p>}
      {detail.state === 'ready' &&
        (detail.data === null ? (
          <p>This item was deleted.</p>
        ) : (
          <EditorForm detail={detail.data} onClose={onClose} />
        ))}
    </Sheet>
  );
}

function EditorForm({
  detail,
  onClose,
}: {
  readonly detail: TaskDetail;
  readonly onClose: () => void;
}) {
  const { api, refresh } = useApp();
  const toast = useToast();
  const today = api.quickAddContext().today;
  const habit = detail.task.schedule.kind === 'recurring';
  const [form, setForm] = useState<Form>(() => formFrom(detail, today));
  const [error, setError] = useState<string | null>(null);
  const [newSubtask, setNewSubtask] = useState('');
  const projects = useData((a) => a.projects(), 'projects');
  const milestones = useData(
    (a) => (form.projectId === '' ? Promise.resolve([]) : a.milestones(form.projectId as EntityId)),
    `milestones:${form.projectId}`,
  );
  const set = (patch: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
  };
  const id = detail.task.id;

  const save = (e: SyntheticEvent) => {
    e.preventDefault();
    const schedule = scheduleFrom(form, habit, detail.task.schedule);
    if (!schedule.ok) {
      setError(schedule.error);
      return;
    }
    void api
      .updateTask(id, {
        title: form.title,
        description: form.description,
        schedule: schedule.value,
        projectId: form.projectId === '' ? null : (form.projectId as EntityId),
        milestoneId: form.milestoneId === '' ? null : (form.milestoneId as EntityId),
      })
      .then((r) => {
        if (!r.ok) {
          setError(errorText(r.error));
          return;
        }
        refresh();
        onClose();
      });
  };

  const remove = () => {
    void api.deleteTask(id).then((r) => {
      if (!r.ok) {
        setError(errorText(r.error));
        return;
      }
      refresh();
      onClose();
      toast({
        message: `Deleted “${detail.task.title}”`,
        undo: () => {
          void api.restoreTask(id).then(refresh);
        },
      });
    });
  };

  const after = (p: Promise<Result<unknown, Parameters<typeof errorText>[0]>>) => {
    void p.then((r) => {
      if (r.ok) refresh();
      else setError(errorText(r.error));
    });
  };

  return (
    <form onSubmit={save} className="azu-form">
      <label className="azu-field">
        <span>Title</span>
        <input
          data-autofocus
          className="azu-input"
          value={form.title}
          onChange={(e) => {
            set({ title: e.target.value });
          }}
        />
      </label>

      {habit ? (
        <fieldset className="azu-field">
          <legend>Repeats on</legend>
          <div className="azu-days">
            {DAYS.map((d) => {
              const on = form.weekdays.has(d.day);
              return (
                <button
                  key={d.day}
                  type="button"
                  className="azu-day"
                  aria-pressed={on}
                  aria-label={d.long}
                  onClick={() => {
                    const next = new Set(form.weekdays);
                    if (on) next.delete(d.day);
                    else next.add(d.day);
                    set({ weekdays: next });
                  }}
                >
                  {d.short}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <fieldset className="azu-field">
          <legend>When</legend>
          <div className="azu-segmented">
            {(
              [
                ['none', 'No date'],
                ['date', 'On a day'],
                ['range', 'Over days'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={form.mode === mode}
                onClick={() => {
                  set({ mode });
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {form.mode === 'date' && (
            <label className="azu-field">
              <span>Date</span>
              <input
                type="date"
                className="azu-input"
                value={form.date}
                onChange={(e) => {
                  set({ date: e.target.value });
                }}
              />
            </label>
          )}
          {form.mode === 'range' && (
            <>
              <label className="azu-field">
                <span>From</span>
                <input
                  type="date"
                  className="azu-input"
                  value={form.start}
                  onChange={(e) => {
                    set({ start: e.target.value });
                  }}
                />
              </label>
              <label className="azu-field">
                <span>To</span>
                <input
                  type="date"
                  className="azu-input"
                  value={form.end}
                  onChange={(e) => {
                    set({ end: e.target.value });
                  }}
                />
              </label>
              <label className="azu-field">
                <span>Due time on the last day (optional)</span>
                <input
                  type="time"
                  className="azu-input"
                  value={form.dueTime}
                  onChange={(e) => {
                    set({ dueTime: e.target.value });
                  }}
                />
              </label>
            </>
          )}
        </fieldset>
      )}

      {(habit || form.mode !== 'none') && (
        <label className="azu-field">
          <span>{habit ? 'Time (optional)' : 'Start time (optional)'}</span>
          <input
            type="time"
            className="azu-input"
            value={form.time}
            onChange={(e) => {
              set({ time: e.target.value });
            }}
          />
        </label>
      )}

      <label className="azu-field">
        <span>Project</span>
        <select
          className="azu-input"
          value={form.projectId}
          onChange={(e) => {
            set({ projectId: e.target.value, milestoneId: '' });
          }}
        >
          <option value="">None</option>
          {projects.state === 'ready' &&
            projects.data.map((p) => (
              <option key={p.project.id} value={p.project.id}>
                {p.project.title}
              </option>
            ))}
        </select>
      </label>

      {milestones.state === 'ready' && milestones.data.length > 0 && (
        <label className="azu-field">
          <span>Milestone</span>
          <select
            className="azu-input"
            value={form.milestoneId}
            onChange={(e) => {
              set({ milestoneId: e.target.value });
            }}
          >
            <option value="">None</option>
            {milestones.data.map((m) => (
              <option key={m.id} value={m.id}>
                {m.shortName}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="azu-field">
        <span>Notes</span>
        <textarea
          className="azu-input"
          rows={3}
          value={form.description}
          onChange={(e) => {
            set({ description: e.target.value });
          }}
        />
      </label>

      {!habit && (
        <fieldset className="azu-field">
          <legend>Subtasks</legend>
          <ul className="azu-list">
            {detail.subtasks.map((s) => (
              <li key={s.id}>
                <label className="azu-check-line">
                  <input
                    type="checkbox"
                    checked={s.isDone}
                    onChange={(e) => {
                      after(api.setSubtaskDone(id, s.id, e.target.checked));
                    }}
                  />
                  <span>{s.text}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="azu-inline">
            <input
              className="azu-input"
              aria-label="New subtask"
              placeholder="Add a step"
              value={newSubtask}
              onChange={(e) => {
                setNewSubtask(e.target.value);
              }}
            />
            <button
              type="button"
              className="azu-text-button"
              disabled={newSubtask.trim() === ''}
              onClick={() => {
                after(api.addSubtask(id, newSubtask));
                setNewSubtask('');
              }}
            >
              Add
            </button>
          </div>
        </fieldset>
      )}

      <RemindersSection detail={detail} onChanged={refresh} />

      {habit && (
        <button
          type="button"
          className="azu-text-button"
          onClick={() => {
            after(api.setOccurrence(id, today, detail.todayState === 'skipped' ? null : 'skipped'));
          }}
        >
          {detail.todayState === 'skipped' ? 'Undo skip for today' : 'Skip today'}
        </button>
      )}

      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <div className="azu-actions">
        <button type="button" className="azu-text-button azu-danger" onClick={remove}>
          Delete
        </button>
        <button type="submit" className="azu-button">
          Save
        </button>
      </div>
    </form>
  );
}
