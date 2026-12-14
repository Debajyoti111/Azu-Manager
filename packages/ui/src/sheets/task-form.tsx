import {
  dateRange,
  maskDays,
  parseCivilDate,
  parseWallTime,
  wallTimeFromMinutes,
  wallTimeMinutes,
  weekdayMaskFromDays,
  type CivilDate,
  type EntityId,
  type Result,
  type TaskSchedule,
  type Weekday,
  type WallTime,
} from '@azu/core';
import { useData } from '../context.js';

const DAYS: readonly { day: Weekday; short: string; long: string }[] = [
  { day: 1, short: 'M', long: 'Monday' },
  { day: 2, short: 'T', long: 'Tuesday' },
  { day: 3, short: 'W', long: 'Wednesday' },
  { day: 4, short: 'T', long: 'Thursday' },
  { day: 5, short: 'F', long: 'Friday' },
  { day: 6, short: 'S', long: 'Saturday' },
  { day: 0, short: 'S', long: 'Sunday' },
];
const EVERY_DAY: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6];
const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];

type DateMode = 'none' | 'date' | 'range';

/**
 * Schedule fields as typed, shared by the new-item sheet and the editor. Turned into a
 * TaskSchedule only on save, where core validates it.
 */
export interface WhenForm {
  readonly habit: boolean;
  readonly mode: DateMode;
  readonly date: string;
  readonly start: string;
  readonly end: string;
  readonly time: string;
  /** Minutes from the start time; '' for none. Stored as the schedule's end time. */
  readonly duration: string;
  readonly dueTime: string;
  readonly weekdays: ReadonlySet<Weekday>;
}

export function emptyWhen(today: CivilDate, habit: boolean): WhenForm {
  return {
    habit,
    mode: 'none',
    date: today,
    start: today,
    end: today,
    time: '',
    duration: '',
    dueTime: '',
    weekdays: new Set(habit ? EVERY_DAY : []),
  };
}

const durationOf = (start: WallTime | null, end: WallTime | null): string =>
  start !== null && end !== null ? String(wallTimeMinutes(end) - wallTimeMinutes(start)) : '';

export function whenFrom(s: TaskSchedule, today: CivilDate): WhenForm {
  const base = emptyWhen(today, s.kind === 'recurring');
  switch (s.horizon) {
    case 'unscheduled':
      return base;
    case 'dated':
      return {
        ...base,
        mode: 'date',
        date: s.date,
        time: s.startTime ?? '',
        duration: durationOf(s.startTime, s.endTime),
      };
    case 'long_term':
      return {
        ...base,
        mode: 'range',
        start: s.dateRange.start,
        end: s.dateRange.end,
        time: s.startTime ?? '',
        duration: durationOf(s.startTime, s.endTime),
        dueTime: s.dueTime ?? '',
      };
    case 'intraday':
      return {
        ...base,
        weekdays: new Set(maskDays(s.weekdays)),
        time: s.startTime,
        duration: durationOf(s.startTime, s.endTime),
      };
    case 'flexible':
      return { ...base, weekdays: new Set(maskDays(s.weekdays)) };
  }
}

const optTime = (v: string): Result<WallTime | null, string> => {
  if (v === '') return { ok: true, value: null };
  const t = parseWallTime(v);
  return t.ok ? t : { ok: false, error: 'That time is not valid.' };
};

function endFrom(start: WallTime | null, duration: string): Result<WallTime | null, string> {
  if (start === null || duration === '') return { ok: true, value: null };
  const end = wallTimeFromMinutes(wallTimeMinutes(start) + Number(duration));
  return end.ok
    ? end
    : { ok: false, error: 'It must end by midnight. Pick a shorter duration or an earlier time.' };
}

/** `previous` keeps a habit's active date range, which these fields do not show. */
export function scheduleFrom(
  f: WhenForm,
  previous: TaskSchedule | null,
): Result<TaskSchedule, string> {
  const time = optTime(f.time);
  if (!time.ok) return time;
  const endTime = endFrom(time.value, f.duration);
  if (!endTime.ok) return endTime;
  if (f.habit) {
    const mask = weekdayMaskFromDays(f.weekdays);
    if (!mask.ok) return { ok: false, error: 'Pick at least one day.' };
    const activeDateRange = previous?.kind === 'recurring' ? previous.activeDateRange : null;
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
              endTime: endTime.value,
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
        endTime: endTime.value,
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
      endTime: endTime.value,
      dueTime: due.value,
    },
  };
}

const durationLabel = (m: number): string => {
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${String(rest)} min`;
  return rest === 0 ? `${String(h)} h` : `${String(h)} h ${String(rest)} min`;
};

/** Task or habit, days or dates, time and duration. */
export function WhenFields({
  form,
  onChange,
  allowKind,
}: {
  readonly form: WhenForm;
  readonly onChange: (patch: Partial<WhenForm>) => void;
  /** Only while creating: an existing task keeps its kind. */
  readonly allowKind: boolean;
}) {
  const durations = DURATIONS.map(String);
  if (form.duration !== '' && !durations.includes(form.duration)) durations.push(form.duration);
  return (
    <>
      {allowKind && (
        <fieldset className="azu-field">
          <legend>Type</legend>
          <div className="azu-segmented">
            {(
              [
                [false, 'Task'],
                [true, 'Habit'],
              ] as const
            ).map(([habit, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={form.habit === habit}
                onClick={() => {
                  onChange(
                    habit && form.weekdays.size === 0
                      ? { habit, weekdays: new Set(EVERY_DAY) }
                      : { habit },
                  );
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {form.habit ? (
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
                    onChange({ weekdays: next });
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
                  onChange({ mode });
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
                  onChange({ date: e.target.value });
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
                    onChange({ start: e.target.value });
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
                    onChange({ end: e.target.value });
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
                    onChange({ dueTime: e.target.value });
                  }}
                />
              </label>
            </>
          )}
        </fieldset>
      )}

      {(form.habit || form.mode !== 'none') && (
        <div className="azu-pair">
          <label className="azu-field">
            <span>{form.habit ? 'Time (optional)' : 'Start time (optional)'}</span>
            <input
              type="time"
              className="azu-input"
              value={form.time}
              onChange={(e) => {
                onChange({ time: e.target.value });
              }}
            />
          </label>
          {form.time !== '' && (
            <label className="azu-field">
              <span>Duration</span>
              <select
                className="azu-input"
                value={form.duration}
                onChange={(e) => {
                  onChange({ duration: e.target.value });
                }}
              >
                <option value="">None</option>
                {durations.map((d) => (
                  <option key={d} value={d}>
                    {durationLabel(Number(d))}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
    </>
  );
}

/** Project, then one of its milestones when it has any. */
export function ProjectFields({
  projectId,
  milestoneId,
  onChange,
}: {
  readonly projectId: string;
  readonly milestoneId: string;
  readonly onChange: (next: { projectId: string; milestoneId: string }) => void;
}) {
  const projects = useData((a) => a.projects(), 'projects');
  const milestones = useData(
    (a) => (projectId === '' ? Promise.resolve([]) : a.milestones(projectId as EntityId)),
    `milestones:${projectId}`,
  );
  return (
    <>
      <label className="azu-field">
        <span>Project</span>
        <select
          className="azu-input"
          value={projectId}
          onChange={(e) => {
            onChange({ projectId: e.target.value, milestoneId: '' });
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
            value={milestoneId}
            onChange={(e) => {
              onChange({ projectId, milestoneId: e.target.value });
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
    </>
  );
}
