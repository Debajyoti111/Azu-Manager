import { useEffect, useState, type RefObject } from 'react';
import {
  parseWallTime,
  type Reminder,
  type ReminderDelivery,
  type ReminderTrigger,
  type Result,
  type TaskSchedule,
} from '@azu/core';
import { errorText, type ReminderAccess, type TaskDetail } from '../api.js';
import { useApp } from '../context.js';
import { useConfirm } from '../components/Confirm.js';
import { useToast } from '../components/UndoToast.js';

type When = 'at_start' | 'before' | 'at_due' | 'at_time';

const BEFORE_OPTIONS = [5, 10, 15, 30, 60, 120, 1440] as const;

function minutesLabel(m: number): string {
  if (m % 1440 === 0) return m === 1440 ? '1 day' : `${String(m / 1440)} days`;
  if (m % 60 === 0) return m === 60 ? '1 hour' : `${String(m / 60)} hours`;
  return `${String(m)} min`;
}

export function describeReminder(r: Reminder): string {
  const how = r.delivery === 'alarm' ? 'Alarm' : 'Notification';
  const t = r.trigger;
  switch (t.mode) {
    case 'at_start':
      return `${how} · at the start time`;
    case 'minutes_before':
      return `${how} · ${minutesLabel(t.offsetMinutes)} before`;
    case 'at_due':
      return `${how} · at the due time`;
    case 'custom_time':
      return `${how} · at ${t.customTime}${t.customDate ? ` on ${t.customDate}` : ''}`;
  }
}

/** Which triggers this schedule can fire (mirrors core's validateReminderFor). */
function choicesFor(s: TaskSchedule): When[] {
  const hasStart =
    s.horizon === 'intraday' ||
    ((s.horizon === 'dated' || s.horizon === 'long_term') && s.startTime !== null);
  const out: When[] = [];
  if (hasStart) out.push('at_start', 'before');
  if (s.horizon === 'long_term' && s.dueTime !== null) out.push('at_due');
  out.push('at_time');
  return out;
}

const WHEN_LABEL: Record<When, string> = {
  at_start: 'At start',
  before: 'Before start',
  at_due: 'At due time',
  at_time: 'At a time',
};

/** Reminders on a saved task (§8.1.1). Permissions are asked the first time they matter. */
export function RemindersSection({
  detail,
  onChanged,
  openRef,
}: {
  readonly detail: TaskDetail;
  readonly onChanged: () => void;
  /** Filled while a reminder is chosen here but not added, so that Save adds it too. */
  readonly openRef: RefObject<(() => Promise<Result<Reminder, string>>) | null>;
}) {
  const { api } = useApp();
  const confirm = useConfirm();
  const toast = useToast();
  const schedule = detail.task.schedule;
  const choices = choicesFor(schedule);
  const [delivery, setDelivery] = useState<ReminderDelivery>('notification');
  const [when, setWhen] = useState<When>(choices[0] ?? 'at_time');
  const [before, setBefore] = useState<number>(15);
  const [time, setTime] = useState('09:00');
  const [error, setError] = useState<string | null>(null);
  const [access, setAccess] = useState<ReminderAccess | null>(null);
  const [chosen, setChosen] = useState(false);
  const notifications = api.notifications;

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
  }, [notifications, detail]);

  const trigger = (): ReminderTrigger | string => {
    switch (when) {
      case 'at_start':
        return { mode: 'at_start' };
      case 'before':
        return { mode: 'minutes_before', offsetMinutes: before };
      case 'at_due':
        return { mode: 'at_due' };
      case 'at_time': {
        const t = parseWallTime(time);
        return t.ok
          ? { mode: 'custom_time', customDate: null, customTime: t.value }
          : 'Pick a time.';
      }
    }
  };

  const add = async (): Promise<Result<Reminder, string>> => {
    const t = trigger();
    if (typeof t === 'string') return { ok: false, error: t };
    // Asked when the user first saves a reminder, after the one-line reason (§8.1.1).
    if (notifications && access && !access.notificationsEnabled) {
      await notifications.requestPermission();
      setAccess(await notifications.status());
    }
    const r = await api.addReminder(detail.task.id, { delivery, trigger: t });
    if (!r.ok) return { ok: false, error: errorText(r.error) };
    setChosen(false);
    onChanged();
    toast({ message: `Reminder added: ${describeReminder(r.value)}.` });
    return r;
  };

  useEffect(() => {
    openRef.current = chosen ? add : null;
    return () => {
      openRef.current = null;
    };
  });

  if (schedule.horizon === 'unscheduled')
    return <p className="azu-muted">Give this task a date to add reminders.</p>;

  return (
    <fieldset className="azu-field">
      <legend>Reminders</legend>
      <ul className="azu-list">
        {detail.reminders.map((r) => (
          <li key={r.id} className="azu-inline azu-reminder">
            <span>{describeReminder(r)}</span>
            <button
              type="button"
              className="azu-text-button"
              aria-label={`Remove ${describeReminder(r)}`}
              onClick={() => {
                void (async () => {
                  const sure = await confirm({
                    title: 'Remove this reminder?',
                    message: describeReminder(r),
                    confirmLabel: 'Remove',
                  });
                  if (!sure) return;
                  const res = await api.deleteReminder(detail.task.id, r.id);
                  if (res.ok) {
                    onChanged();
                    toast({ message: 'Reminder removed.' });
                  } else setError(errorText(res.error));
                })();
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>

      {access && !access.notificationsEnabled && detail.reminders.length > 0 && (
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

      <div className="azu-segmented" role="group" aria-label="Reminder type">
        {(['notification', 'alarm'] as const).map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={delivery === d}
            onClick={() => {
              setDelivery(d);
              setChosen(true);
            }}
          >
            {d === 'alarm' ? 'Alarm' : 'Notification'}
          </button>
        ))}
      </div>
      <p className="azu-muted azu-under">
        {delivery === 'alarm' ? 'An alarm rings until you stop it.' : 'A notification shows once.'}
      </p>
      {delivery === 'alarm' && access && !access.exactAlarms && (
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
      <div className="azu-segmented" role="group" aria-label="When">
        {choices.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={when === c}
            onClick={() => {
              setWhen(c);
              setChosen(true);
            }}
          >
            {WHEN_LABEL[c]}
          </button>
        ))}
      </div>
      {when === 'before' && (
        <label className="azu-field">
          <span>How long before</span>
          <select
            className="azu-input"
            value={before}
            onChange={(e) => {
              setBefore(Number(e.target.value));
              setChosen(true);
            }}
          >
            {BEFORE_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {minutesLabel(m)}
              </option>
            ))}
          </select>
        </label>
      )}
      {when === 'at_time' && (
        <label className="azu-field">
          <span>
            {schedule.kind === 'recurring' ? 'Time, on every day it is due' : 'Time on the day'}
          </span>
          <input
            type="time"
            className="azu-input"
            value={time}
            onChange={(e) => {
              setTime(e.target.value);
              setChosen(true);
            }}
          />
        </label>
      )}
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="azu-text-button"
        onClick={() => {
          setError(null);
          void add().then((r) => {
            setError(r.ok ? null : r.error);
          });
        }}
      >
        Add reminder
      </button>
    </fieldset>
  );
}
