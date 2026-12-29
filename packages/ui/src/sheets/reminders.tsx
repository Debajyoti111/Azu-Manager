import { useEffect, useState } from 'react';
import {
  parseCivilDate,
  parseWallTime,
  TaskService,
  wallTimeFromMinutes,
  wallTimeMinutes,
  type CivilDate,
  type EntityId,
  type Reminder,
  type ReminderDelivery,
  type ReminderTrigger,
} from '@azu/core';
import type { ReminderAccess } from '../api.js';
import { Icon } from '../components/Icon.js';
import { useApp } from '../context.js';
import { withStart, type WhenForm } from './task-form.js';

/** A reminder in a form. Without an id it is not saved yet. */
export interface ReminderPick {
  readonly id?: EntityId;
  readonly delivery: ReminderDelivery;
  readonly trigger: ReminderTrigger;
}

type Choice = 'at_start' | 'at_end' | 'before' | 'after';

const CHOICES: readonly { choice: Choice; label: string }[] = [
  { choice: 'at_start', label: 'At start' },
  { choice: 'at_end', label: 'At end' },
  { choice: 'before', label: 'Before start' },
  { choice: 'after', label: 'After start' },
];

const AMOUNTS = [5, 10, 15, 30, 45, 60, 120, 180, 1440] as const;
const LONG_BEFORE = [2880, 10_080] as const;

/** What a second one of a kind starts at, so that it is not a copy of the first. */
const NEXT_AMOUNTS = [15, 30, 60, 5, 10, 45, 120] as const;

/** null: at a clock time of its own, which only older versions and assistants set. */
function choiceOf(t: ReminderTrigger): Choice | null {
  switch (t.mode) {
    case 'at_start':
      return 'at_start';
    case 'at_due':
      return 'at_end';
    case 'minutes_before':
      return 'before';
    case 'minutes_after':
      return 'after';
    case 'custom_time':
      return null;
  }
}

/** One more reminder of this kind that is not there yet, or null when there is none to add. */
function another(choice: Choice, picks: readonly ReminderPick[]): ReminderPick | null {
  const delivery = picks.at(-1)?.delivery ?? 'notification';
  const same = picks.filter((p) => choiceOf(p.trigger) === choice);
  if (choice === 'before' || choice === 'after') {
    const used = same.map((p) => ('offsetMinutes' in p.trigger ? p.trigger.offsetMinutes : 0));
    const offsetMinutes = NEXT_AMOUNTS.find((m) => !used.includes(m)) ?? 15;
    const mode = choice === 'before' ? 'minutes_before' : 'minutes_after';
    return { delivery, trigger: { mode, offsetMinutes } };
  }
  // At the same moment a second one only makes sense as the other type.
  const free = ([delivery, delivery === 'alarm' ? 'notification' : 'alarm'] as const).find(
    (d) => !same.some((p) => p.delivery === d),
  );
  if (!free) return null;
  return { delivery: free, trigger: { mode: choice === 'at_start' ? 'at_start' : 'at_due' } };
}

function minutesLabel(m: number): string {
  if (m > 0 && m % 1440 === 0) return m === 1440 ? '1 day' : `${String(m / 1440)} days`;
  if (m > 0 && m % 60 === 0) return m === 60 ? '1 hour' : `${String(m / 60)} hours`;
  return `${String(m)} min`;
}

/** When it fires, as the end of a sentence. */
export function describeTrigger(t: ReminderTrigger): string {
  switch (t.mode) {
    case 'at_start':
      return 'at the start';
    case 'at_due':
      return 'at the end';
    case 'minutes_before':
      return `${minutesLabel(t.offsetMinutes)} before the start`;
    case 'minutes_after':
      return `${minutesLabel(t.offsetMinutes)} after the start`;
    case 'custom_time':
      return `at ${t.customTime}${t.customDate ? ` on ${t.customDate}` : ''}`;
  }
}

export const describeReminder = (r: ReminderPick): string =>
  `${r.delivery === 'alarm' ? 'Alarm' : 'Notification'} ${describeTrigger(r.trigger)}`;

type TimeField = 'time' | 'endTime' | 'dueTime';

/** The times in the form that this reminder still needs before it can fire. */
export function missingTimes(t: ReminderTrigger, when: WhenForm): readonly TimeField[] {
  if (t.mode === 'custom_time') return [];
  if (t.mode !== 'at_due') return when.time === '' ? ['time'] : [];
  if (!when.habit && when.mode === 'range')
    return when.dueTime === '' && when.endTime === '' ? ['dueTime'] : [];
  return [
    ...(when.time === '' ? (['time'] as const) : []),
    ...(when.endTime === '' ? (['endTime'] as const) : []),
  ];
}

/** Why the reminder can not fire as the form stands, or null. */
export function reminderProblem(t: ReminderTrigger, when: WhenForm): string | null {
  const missing = missingTimes(t, when);
  if (missing.length === 0) return !when.habit && when.mode === 'none' ? 'it needs a date' : null;
  if (missing.includes('dueTime')) return 'it needs a due time';
  if (missing.length === 2) return 'it needs a start and an end time';
  return missing[0] === 'time' ? 'it needs a start time' : 'it needs an end time';
}

/** The clock time it fires at and how many days that is from the item's own day. */
function firesAt(t: ReminderTrigger, when: WhenForm): { time: string; days: number } | null {
  if (reminderProblem(t, when) !== null) return null;
  const nominal =
    t.mode === 'custom_time'
      ? t.customTime
      : t.mode !== 'at_due'
        ? when.time
        : !when.habit && when.mode === 'range' && when.dueTime !== ''
          ? when.dueTime
          : when.endTime;
  const parsed = parseWallTime(nominal);
  if (!parsed.ok) return null;
  const shift =
    t.mode === 'minutes_before'
      ? -t.offsetMinutes
      : t.mode === 'minutes_after'
        ? t.offsetMinutes
        : 0;
  const total = wallTimeMinutes(parsed.value) + shift;
  const days = Math.floor(total / 1440);
  const time = wallTimeFromMinutes(total - days * 1440);
  return time.ok ? { time: time.value, days } : null;
}

const dayWords = (days: number): string =>
  days === 0
    ? ''
    : days === -1
      ? ' the day before'
      : days === 1
        ? ' the next day'
        : ` ${String(Math.abs(days))} days ${days < 0 ? 'before' : 'after'}`;

/** A one-off reminder whose moment is already behind us never rings. */
function hasPassed(
  t: ReminderTrigger,
  when: WhenForm,
  at: { time: string; days: number },
  now: { readonly date: CivilDate; readonly minutes: number },
): boolean {
  if (when.habit) return false;
  const day =
    t.mode === 'custom_time' && t.customDate
      ? t.customDate
      : when.mode === 'date'
        ? when.date
        : t.mode === 'at_due'
          ? when.end
          : when.start;
  const parsed = parseCivilDate(day);
  const time = parseWallTime(at.time);
  if (!parsed.ok || !time.ok) return false;
  const minutes = (Date.parse(parsed.value) - Date.parse(now.date)) / 60_000;
  return minutes + at.days * 1440 + wallTimeMinutes(time.value) < now.minutes;
}

const FIELD_LABEL: Record<TimeField, string> = {
  time: 'Start time',
  endTime: 'End time',
  dueTime: 'Due time on the last day',
};

/**
 * The one way to set reminders, in the add and the edit forms. A tap on a choice sets it and a
 * second tap takes it off; there is no step after that. More of the same kind come from "Add
 * another reminder", which sets one with a tap too. A choice that needs a time the item
 * does not have asks for it here, and says that it is not set until then.
 */
export function ReminderPicker({
  picks,
  when,
  day,
  disabled = false,
  onWhen,
  onAdd,
  onChange,
  onRemove,
}: {
  readonly picks: readonly ReminderPick[];
  readonly when: WhenForm;
  /** Where a time goes when the task has no date. */
  readonly day: CivilDate;
  /** While a tap is being saved, so that a quick second one does not save it twice. */
  readonly disabled?: boolean;
  readonly onWhen: (patch: Partial<WhenForm>) => void;
  readonly onAdd: (pick: ReminderPick) => void;
  readonly onChange: (old: ReminderPick, next: ReminderPick) => void;
  readonly onRemove: (picks: readonly ReminderPick[]) => void;
}) {
  const { api } = useApp();
  // A box asked for here stays while it is filled in: a time is valid before it is all typed.
  const [asked, setAsked] = useState<ReadonlySet<TimeField>>(new Set());
  const [more, setMore] = useState(false);
  const full = picks.length >= TaskService.MAX_REMINDERS_PER_TASK;
  const needed = new Set(picks.flatMap((p) => missingTimes(p.trigger, when)));
  const boxes = (['time', 'endTime', 'dueTime'] as const).filter(
    (f) => needed.has(f) || (asked.has(f) && picks.length > 0),
  );
  const fill = (field: TimeField, value: string) => {
    setAsked(new Set([...asked, ...boxes]));
    const patch = field === 'time' ? withStart(when, value) : { [field]: value };
    onWhen(
      when.habit || when.mode !== 'none' || value === ''
        ? patch
        : { ...patch, mode: 'date', date: day },
    );
  };
  const order = (p: ReminderPick) => {
    const i = CHOICES.findIndex((c) => c.choice === choiceOf(p.trigger));
    return i < 0 ? CHOICES.length : i;
  };
  const rows = [...picks].sort((a, b) => order(a) - order(b));

  return (
    <fieldset className="azu-field azu-reminders">
      <legend>Remind me</legend>
      <div className="azu-reminder-choices">
        {CHOICES.map(({ choice, label }) => {
          const on = picks.filter((p) => choiceOf(p.trigger) === choice);
          return (
            <button
              key={choice}
              type="button"
              className="azu-chip"
              aria-pressed={on.length > 0}
              disabled={full && on.length === 0}
              onClick={() => {
                if (disabled) return;
                if (on.length > 0) onRemove(on);
                else {
                  const pick = another(choice, picks);
                  if (pick) onAdd(pick);
                }
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      {boxes.length > 0 && (
        <div className="azu-offer azu-reminder-ask">
          {needed.size > 0 && <p>Not set yet. Fill this in to be reminded:</p>}
          <div className="azu-pair azu-times">
            {boxes.map((f) => (
              <label key={f} className="azu-field">
                <span>{FIELD_LABEL[f]}</span>
                <input
                  type="time"
                  className="azu-input"
                  aria-label={`${FIELD_LABEL[f]} for the reminder`}
                  value={when[f]}
                  onChange={(e) => {
                    fill(f, e.target.value);
                  }}
                />
              </label>
            ))}
          </div>
        </div>
      )}
      <ul className="azu-list" aria-live="polite">
        {rows.map((p, i) => {
          const t = p.trigger;
          const at = firesAt(t, when);
          const problem = reminderProblem(t, when);
          const offset =
            t.mode === 'minutes_before' || t.mode === 'minutes_after' ? t.offsetMinutes : null;
          const amounts =
            offset === null
              ? []
              : [
                  ...new Set([
                    ...AMOUNTS,
                    ...(t.mode === 'minutes_before' ? LONG_BEFORE : []),
                    offset,
                  ]),
                ].sort((a, b) => a - b);
          const name = describeTrigger(t);
          const nth = rows.slice(0, i).filter((r) => choiceOf(r.trigger) === choiceOf(t)).length;
          return (
            // By place, not id: a changed reminder gets a new id and must keep the focus.
            <li key={`${String(choiceOf(t))}-${String(nth)}`} className="azu-reminder">
              <p>
                {name.charAt(0).toUpperCase() + name.slice(1)}
                {t.mode !== 'custom_time' && at && (
                  <span className="azu-muted">
                    , {at.time}
                    {dayWords(at.days)}
                  </span>
                )}
                {problem && <span className="azu-error"> Off: {problem}.</span>}
                {at && hasPassed(t, when, at, api.localNow()) && (
                  <span className="azu-error"> This time has passed, so it will not ring.</span>
                )}
              </p>
              <div className="azu-reminder-set">
                {offset !== null && (
                  <select
                    className="azu-input"
                    aria-label={`${t.mode === 'minutes_before' ? 'How long before' : 'How long after'}${nth > 0 ? `, reminder ${String(nth + 1)}` : ''}`}
                    value={offset}
                    onChange={(e) => {
                      if (disabled) return;
                      const mode = t.mode === 'minutes_before' ? 'minutes_before' : 'minutes_after';
                      onChange(p, {
                        ...p,
                        trigger: { mode, offsetMinutes: Number(e.target.value) },
                      });
                    }}
                  >
                    {amounts.map((m) => (
                      <option key={m} value={m}>
                        {minutesLabel(m)}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  className="azu-input"
                  aria-label={`Type of the reminder ${name}`}
                  value={p.delivery}
                  onChange={(e) => {
                    if (disabled) return;
                    onChange(p, { ...p, delivery: e.target.value as ReminderDelivery });
                  }}
                >
                  <option value="notification">Notification</option>
                  <option value="alarm">Alarm</option>
                </select>
                <button
                  type="button"
                  className="azu-icon-button"
                  aria-label={`Remove the reminder ${name}`}
                  onClick={() => {
                    if (!disabled) onRemove([p]);
                  }}
                >
                  <Icon name="close" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {full && <p className="azu-muted azu-under">That is the most: five reminders.</p>}
      {picks.length > 0 && !full && (
        <button
          type="button"
          className="azu-text-button azu-reminder-more"
          aria-expanded={more}
          onClick={() => {
            setMore(!more);
          }}
        >
          Add another reminder
        </button>
      )}
      {more && picks.length > 0 && !full && (
        <div className="azu-reminder-choices" role="group" aria-label="Another reminder">
          {CHOICES.map(({ choice, label }) => {
            const pick = another(choice, picks);
            return (
              pick && (
                <button
                  key={choice}
                  type="button"
                  className="azu-chip"
                  onClick={() => {
                    if (disabled) return;
                    setMore(false);
                    onAdd(pick);
                  }}
                >
                  {label}
                </button>
              )
            );
          })}
        </div>
      )}
      {picks.some((p) => p.delivery === 'alarm') && (
        <p className="azu-muted azu-under">An alarm rings until you stop it.</p>
      )}
    </fieldset>
  );
}

/** What the device still blocks for these reminders, with the way to its settings. */
export function ReminderAccessNotes({ reminders }: { readonly reminders: readonly Reminder[] }) {
  const { notifications } = useApp().api;
  const [access, setAccess] = useState<ReminderAccess | null>(null);
  useEffect(() => {
    let live = true;
    notifications?.status().then(
      (s) => {
        if (live) setAccess(s);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [notifications, reminders]);
  if (!access || reminders.length === 0) return null;
  return (
    <>
      {!access.notificationsEnabled && (
        <p className="azu-error">
          Off: notifications are blocked.{' '}
          <button
            type="button"
            className="azu-text-button"
            onClick={() => void notifications?.openNotificationSettings()}
          >
            Open settings
          </button>
        </p>
      )}
      {!access.exactAlarms && reminders.some((r) => r.delivery === 'alarm') && (
        <p className="azu-muted">
          Alarms may be a few minutes late. Turn on <em>Alarms &amp; reminders</em> for Questline.{' '}
          <button
            type="button"
            className="azu-text-button"
            onClick={() => void notifications?.openExactAlarmSettings()}
          >
            Turn on
          </button>
        </p>
      )}
    </>
  );
}
