import { useState, type SyntheticEvent } from 'react';
import { describeSchedule, parseQuickAdd, type EntityId, type ReminderDelivery } from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { Icon } from '../components/Icon.js';
import { Sheet } from '../components/Sheet.js';
import {
  emptyWhen,
  ProjectFields,
  scheduleFrom,
  WhenFields,
  whenFrom,
  type WhenForm,
} from './task-form.js';

const EXAMPLES = [
  'Call mum tomorrow 6pm',
  'Gym mon wed fri 7am',
  'Read every day',
  'Pay rent 1 Jan',
];
const LEADS = ['0', '5', '10', '15', '30', '60'];

/**
 * New task or habit with every field up front. Dates, times, "#project" and "!alarm" typed in
 * the title still fill the fields (§11.1 item 6) until the user sets one by hand.
 */
export function QuickAddSheet({
  projectId,
  milestoneId,
  initialText = '',
  habit = false,
  onClose,
  onCreated,
}: {
  readonly projectId?: EntityId | undefined;
  readonly milestoneId?: EntityId | undefined;
  readonly initialText?: string | undefined;
  readonly habit?: boolean | undefined;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}) {
  const { api } = useApp();
  const context = api.quickAddContext();
  const [text, setText] = useState(initialText);
  const [manualWhen, setManualWhen] = useState<WhenForm>(() => emptyWhen(context.today, habit));
  // While true, the schedule fields follow what the title says.
  const [followTitle, setFollowTitle] = useState(true);
  const [place, setPlace] = useState({
    projectId: projectId ?? '',
    milestoneId: milestoneId ?? '',
    touched: false,
  });
  const [reminder, setReminder] = useState<{
    delivery: ReminderDelivery | 'none';
    lead: string;
    touched: boolean;
  }>({ delivery: 'none', lead: '0', touched: false });
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const projects = useData((a) => a.projects(), 'projects');

  const parsed = text.trim() === '' ? null : parseQuickAdd(text, context);
  const found = parsed?.ok ? parsed.value : null;
  const detected = found && found.schedule.horizon !== 'unscheduled' ? found.schedule : null;
  const when = followTitle && detected ? whenFrom(detected, context.today) : manualWhen;
  const tag = found?.projectTag;
  // "#home" matches a project whose name starts with "home", ignoring case and spaces.
  const tagged =
    tag && projects.state === 'ready'
      ? (projects.data.find((p) =>
          p.project.title.toLowerCase().replace(/\s+/g, '').startsWith(tag),
        ) ?? null)
      : null;
  const target = !place.touched && tagged ? tagged.project.id : place.projectId;
  const delivery = !reminder.touched && found?.reminder ? found.reminder : reminder.delivery;
  const title = found ? found.title : text.trim();
  const titleError = followTitle && parsed !== null && !parsed.ok ? parsed.error.message : null;
  const canRemind = when.time !== '';

  const changeWhen = (patch: Partial<WhenForm>) => {
    setManualWhen({ ...when, ...patch });
    setFollowTitle(false);
    setError(null);
  };

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (busy || title === '' || titleError) return;
    const schedule = scheduleFrom(when, null);
    if (!schedule.ok) {
      setError(schedule.error);
      return;
    }
    setBusy(true);
    const fail = (message: string) => {
      setBusy(false);
      setError(message);
    };
    void (async () => {
      const r = await api.createTask({
        title,
        schedule: schedule.value,
        ...(description.trim() === '' ? {} : { description }),
        ...(target === '' ? {} : { projectId: target as EntityId }),
      });
      if (!r.ok) {
        fail(errorText(r.error));
        return;
      }
      if (target !== '' && place.milestoneId !== '' && target === place.projectId) {
        const m = await api.updateTask(r.value.id, {
          milestoneId: place.milestoneId as EntityId,
        });
        if (!m.ok) {
          fail(`Added, but the milestone failed: ${errorText(m.error)}`);
          return;
        }
      }
      if (delivery !== 'none' && canRemind) {
        const added = await api.addReminder(r.value.id, {
          delivery,
          trigger:
            reminder.lead === '0'
              ? { mode: 'at_start' }
              : { mode: 'minutes_before', offsetMinutes: Number(reminder.lead) },
        });
        if (!added.ok) {
          fail(`Added, but the reminder failed: ${errorText(added.error)}`);
          return;
        }
      }
      setBusy(false);
      onCreated();
    })();
  };

  return (
    <Sheet title={when.habit ? 'New habit' : 'New task'} onClose={onClose}>
      <form onSubmit={submit} className="azu-form azu-quick">
        <label className="azu-field azu-title-field">
          <span className="azu-sr">Title</span>
          <input
            data-autofocus
            className="azu-input"
            value={text}
            placeholder={when.habit ? 'e.g. Stretch every day 7am' : 'e.g. Call mum tomorrow 6pm'}
            enterKeyHint="done"
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
          />
        </label>
        <div className="azu-preview" aria-live="polite">
          {text.trim() === '' ? (
            <>
              <p className="azu-muted">Type a day or time in the title and the fields fill in.</p>
              <ul className="azu-examples" aria-label="Examples">
                {EXAMPLES.map((x) => (
                  <li key={x}>
                    <button
                      type="button"
                      className="azu-chip"
                      onClick={() => {
                        setText(x);
                        setFollowTitle(true);
                      }}
                    >
                      {x}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : titleError ? (
            <p className="azu-error">{titleError}</p>
          ) : (
            followTitle &&
            detected && (
              <p className="azu-detected">
                <Icon name="today" />
                {describeSchedule(detected)}
              </p>
            )
          )}
          {tag && (
            <p className={tagged ? 'azu-muted' : 'azu-error'}>
              {tagged ? `In ${tagged.project.title}` : `No project matches #${tag}`}
            </p>
          )}
        </div>

        <WhenFields form={when} allowKind onChange={changeWhen} />

        {canRemind ? (
          <div className="azu-pair">
            <label className="azu-field">
              <span>Reminder</span>
              <select
                className="azu-input"
                value={delivery}
                onChange={(e) => {
                  setReminder({
                    ...reminder,
                    delivery: e.target.value as ReminderDelivery | 'none',
                    touched: true,
                  });
                }}
              >
                <option value="none">None</option>
                <option value="notification">Notification</option>
                <option value="alarm">Alarm</option>
              </select>
            </label>
            {delivery !== 'none' && (
              <label className="azu-field">
                <span>Remind me</span>
                <select
                  className="azu-input"
                  value={reminder.lead}
                  onChange={(e) => {
                    setReminder({ ...reminder, lead: e.target.value, touched: true });
                  }}
                >
                  {LEADS.map((l) => (
                    <option key={l} value={l}>
                      {l === '0' ? 'At the start' : `${l} min before`}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        ) : (
          (when.habit || when.mode !== 'none') && (
            <p className="azu-muted">Set a time to add a reminder or alarm.</p>
          )
        )}

        <div className="azu-rows">
          <ProjectFields
            projectId={target}
            milestoneId={place.milestoneId}
            onChange={(next) => {
              setPlace({ ...next, touched: true });
            }}
          />

          <label className="azu-field">
            <span>Notes (optional)</span>
            <textarea
              className="azu-input"
              rows={2}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
              }}
            />
          </label>
        </div>
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <div className="azu-submit-bar">
          <button
            type="submit"
            className="azu-button azu-submit"
            disabled={title === '' || titleError !== null || busy}
          >
            Add
          </button>
        </div>
      </form>
    </Sheet>
  );
}
