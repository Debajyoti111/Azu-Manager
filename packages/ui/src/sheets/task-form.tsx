import {
  addDays,
  dateRange,
  maskDays,
  parseCivilDate,
  parseWallTime,
  wallTimeFromMinutes,
  wallTimeMinutes,
  weekdayMaskFromDays,
  type CivilDate,
  type DateRange,
  type EntityId,
  type Result,
  type TaskSchedule,
  type Weekday,
  type WallTime,
} from '@azu/core';
import { Icon } from '../components/Icon.js';
import { useApp, useData } from '../context.js';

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
  readonly endTime: string;
  readonly dueTime: string;
  readonly weekdays: ReadonlySet<Weekday>;
  /** A habit's first and last day; '' for no limit. */
  readonly from: string;
  readonly until: string;
}

/** `date` starts the form on a day; without it the form starts without a date. */
export function emptyWhen(today: CivilDate, habit: boolean, date?: CivilDate): WhenForm {
  return {
    habit,
    mode: date ? 'date' : 'none',
    date: date ?? today,
    start: date ?? today,
    end: date ?? today,
    time: '',
    endTime: '',
    dueTime: '',
    weekdays: new Set(habit ? EVERY_DAY : []),
    from: '',
    until: '',
  };
}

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
        start: s.date,
        end: s.date,
        time: s.startTime ?? '',
        endTime: s.endTime ?? '',
      };
    case 'long_term':
      return {
        ...base,
        mode: 'range',
        date: s.dateRange.start,
        start: s.dateRange.start,
        end: s.dateRange.end,
        time: s.startTime ?? '',
        endTime: s.endTime ?? '',
        dueTime: s.dueTime ?? '',
      };
    case 'intraday':
    case 'flexible':
      return {
        ...base,
        weekdays: new Set(maskDays(s.weekdays)),
        time: s.horizon === 'intraday' ? s.startTime : '',
        endTime: s.horizon === 'intraday' ? (s.endTime ?? '') : '',
        from: s.activeDateRange?.start ?? '',
        until: s.activeDateRange?.end ?? '',
      };
  }
}

const optTime = (v: string): Result<WallTime | null, string> => {
  if (v === '') return { ok: true, value: null };
  const t = parseWallTime(v);
  return t.ok ? t : { ok: false, error: 'That time is not valid.' };
};

const minutesOf = (v: string): number | null => {
  const t = parseWallTime(v);
  return t.ok ? wallTimeMinutes(t.value) : null;
};

/** What is wrong with the two times, or null. */
export function timesProblem(f: WhenForm): string | null {
  if (f.endTime === '') return null;
  if (f.time === '') return 'Set a start time too, or clear the end time.';
  const start = minutesOf(f.time);
  const end = minutesOf(f.endTime);
  if (start === null || end === null) return 'That time is not valid.';
  return end > start ? null : 'The end time must be after the start time.';
}

function habitDates(f: WhenForm): Result<DateRange | null, string> {
  if (f.from === '' && f.until === '') return { ok: true, value: null };
  const from = parseCivilDate(f.from);
  const until = parseCivilDate(f.until);
  if (!from.ok || !until.ok)
    return { ok: false, error: 'Set both the first and the last day, or clear both.' };
  const range = dateRange(from.value, until.value);
  return range.ok ? range : { ok: false, error: 'The last day must not be before the first day.' };
}

export function scheduleFrom(f: WhenForm): Result<TaskSchedule, string> {
  const wrong = timesProblem(f);
  if (wrong) return { ok: false, error: wrong };
  const time = optTime(f.time);
  if (!time.ok) return time;
  const endTime = optTime(f.endTime);
  if (!endTime.ok) return endTime;
  if (f.habit) {
    const mask = weekdayMaskFromDays(f.weekdays);
    if (!mask.ok) return { ok: false, error: 'Pick at least one day.' };
    const dates = habitDates(f);
    if (!dates.ok) return dates;
    const activeDateRange = dates.value;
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
  if (!start.ok || !end.ok) return { ok: false, error: 'Pick a first and a last day.' };
  const range = dateRange(start.value, end.value);
  if (!range.ok) return { ok: false, error: 'The last day must not be before the first day.' };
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

const lengthLabel = (m: number): string => {
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${String(rest)} min`;
  return rest === 0 ? `${String(h)} h` : `${String(h)} h ${String(rest)} min`;
};

/** A new start time moves the end along, so the length stays; not past midnight. */
export function withStart(f: WhenForm, time: string): Partial<WhenForm> {
  const [was, end, start] = [minutesOf(f.time), minutesOf(f.endTime), minutesOf(time)];
  if (was === null || end === null || start === null || end <= was) return { time };
  const moved = wallTimeFromMinutes(start + end - was);
  return moved.ok ? { time, endTime: moved.value } : { time };
}

interface FieldsProps {
  readonly form: WhenForm;
  readonly onChange: (patch: Partial<WhenForm>) => void;
}

/** A date or time box with a way to empty it, which Android's own picker hides. */
export function ClearableInput({
  type,
  label,
  value,
  onChange,
}: {
  readonly type: 'date' | 'time';
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="azu-field azu-clearable">
      <label className="azu-field">
        <span>{label}</span>
        <input
          type={type}
          className="azu-input"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      </label>
      {value !== '' && (
        <button
          type="button"
          className="azu-icon-button"
          aria-label={`Clear ${label.toLowerCase()}`}
          onClick={() => {
            onChange('');
          }}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

/** The days people pick most, one tap away. */
export function DayChips({
  today,
  value,
  onChange,
}: {
  readonly today: CivilDate;
  readonly value: string;
  readonly onChange: (date: CivilDate) => void;
}) {
  const days = [
    ['Today', today],
    ['Tomorrow', addDays(today, 1)],
    ['In a week', addDays(today, 7)],
  ] as const;
  return (
    <div className="azu-chips" role="group" aria-label="Quick dates">
      {days.map(([label, date]) => (
        <button
          key={label}
          type="button"
          className="azu-chip"
          aria-pressed={value === date}
          onClick={() => {
            onChange(date);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Start and end time. A time on a task without a date puts it on `day`. */
export function TimeFields({ form, onChange, day }: FieldsProps & { readonly day: CivilDate }) {
  const dated = form.habit || form.mode !== 'none';
  const set = (patch: Partial<WhenForm>, value: string) => {
    onChange(dated || value === '' ? patch : { ...patch, mode: 'date', date: day });
  };
  const wrong = timesProblem(form);
  const [start, end] = [minutesOf(form.time), minutesOf(form.endTime)];
  return (
    <div className="azu-field">
      <div className="azu-pair azu-times">
        <ClearableInput
          type="time"
          label="Start time"
          value={form.time}
          onChange={(time) => {
            set(time === '' ? { time, endTime: '' } : withStart(form, time), time);
          }}
        />
        <ClearableInput
          type="time"
          label="End time"
          value={form.endTime}
          onChange={(endTime) => {
            set({ endTime }, endTime);
          }}
        />
      </div>
      {wrong ? (
        <p className="azu-error azu-under">{wrong}</p>
      ) : (
        start !== null &&
        end !== null && <p className="azu-muted azu-under">Takes {lengthLabel(end - start)}.</p>
      )}
    </div>
  );
}

/** The weekdays a habit repeats on. */
export function DaysField({ form, onChange }: FieldsProps) {
  return (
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
  );
}

/** The first and last day of a habit. Setting the last alone starts it today. */
export function HabitDates({ form, onChange }: FieldsProps) {
  const { today } = useApp().api.quickAddContext();
  return (
    <div className="azu-pair azu-times">
      <ClearableInput
        type="date"
        label="First day (optional)"
        value={form.from}
        onChange={(from) => {
          onChange({ from });
        }}
      />
      <ClearableInput
        type="date"
        label="Last day (optional)"
        value={form.until}
        onChange={(until) => {
          onChange(until !== '' && form.from === '' ? { until, from: today } : { until });
        }}
      />
    </div>
  );
}

/** The editor's schedule: everything there is, because the item may already use it. */
export function WhenFields({ form, onChange }: FieldsProps) {
  const { today } = useApp().api.quickAddContext();
  const modes = [
    ['none', 'No date'],
    ['date', 'On a day'],
    ['range', 'Over days'],
  ] as const;
  const date = (key: 'date' | 'start' | 'end', label: string) => (
    <label className="azu-field">
      <span>{label}</span>
      <input
        type="date"
        className="azu-input"
        value={form[key]}
        onChange={(e) => {
          onChange({ [key]: e.target.value });
        }}
      />
    </label>
  );
  if (form.habit)
    return (
      <>
        <DaysField form={form} onChange={onChange} />
        <TimeFields form={form} onChange={onChange} day={today} />
        <HabitDates form={form} onChange={onChange} />
      </>
    );
  return (
    <>
      <fieldset className="azu-field">
        <legend>When</legend>
        <div className="azu-segmented">
          {modes.map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={form.mode === mode}
              onClick={() => {
                onChange(mode === 'none' ? { mode, time: '', endTime: '' } : { mode });
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {form.mode === 'none' && (
          <p className="azu-muted azu-under">Without a date it waits in your Inbox.</p>
        )}
        {form.mode === 'date' && date('date', 'Date')}
        {form.mode === 'range' && (
          <>
            {date('start', 'First day')}
            {date('end', 'Last day')}
            <ClearableInput
              type="time"
              label="Due time on the last day (optional)"
              value={form.dueTime}
              onChange={(dueTime) => {
                onChange({ dueTime });
              }}
            />
          </>
        )}
      </fieldset>
      {form.mode !== 'none' && <TimeFields form={form} onChange={onChange} day={today} />}
    </>
  );
}

/** The project it belongs to. */
export function ProjectField({
  projectId,
  onChange,
}: {
  readonly projectId: string;
  readonly onChange: (projectId: string) => void;
}) {
  const projects = useData((a) => a.projects(), 'projects');
  return (
    <label className="azu-field">
      <span>Project</span>
      <select
        className="azu-input"
        value={projectId}
        onChange={(e) => {
          onChange(e.target.value);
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
  );
}

/** One of the project's milestones; nothing when it has none. */
export function MilestoneField({
  projectId,
  milestoneId,
  onChange,
}: {
  readonly projectId: string;
  readonly milestoneId: string;
  readonly onChange: (milestoneId: string) => void;
}) {
  const milestones = useData(
    (a) => (projectId === '' ? Promise.resolve([]) : a.milestones(projectId as EntityId)),
    `milestones:${projectId}`,
  );
  if (milestones.state !== 'ready' || milestones.data.length === 0) return null;
  return (
    <label className="azu-field">
      <span>Milestone</span>
      <select
        className="azu-input"
        value={milestoneId}
        onChange={(e) => {
          onChange(e.target.value);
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
  );
}
