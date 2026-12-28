import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import {
  type CivilDate,
  type EntityId,
  parseCivilDate,
  parseQuickAdd,
  type QuickAddContext,
  type ReminderDelivery,
  type Task,
} from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { Icon } from '../components/Icon.js';
import { Sheet } from '../components/Sheet.js';
import { useNav } from '../navigation.js';
import { NotesField } from '../ink/NotesField.js';
import { Advanced } from './Advanced.js';
import {
  ClearableInput,
  DayChips,
  DaysField,
  emptyWhen,
  HabitDates,
  MilestoneField,
  ProjectField,
  scheduleFrom,
  TimeFields,
  whenFrom,
  type WhenForm,
} from './task-form.js';
import { whatHappens } from './what-happens.js';

const LEADS = ['0', '5', '10', '15', '30', '60'];
const WEEKDAY =
  /(^|\s)(?:every\s+|on\s+)?(sun|mon|tues?|weds?|thu|thurs?|fri|sat|(?:sun|mon|tues|wednes|thurs|fri|satur)day)(?=\s|$)/i;

/** In the habit form "gym monday 7am" means every Monday, not the next one. */
function parseHabit(text: string, context: QuickAddContext) {
  const read = parseQuickAdd(text, context);
  if (!read.ok || read.value.schedule.kind === 'recurring') return read;
  const weekly = parseQuickAdd(text.replace(WEEKDAY, '$1every $2'), context);
  return weekly.ok && weekly.value.schedule.kind === 'recurring' ? weekly : read;
}

/** What was filled in so far, to open the sheet on again. */
export interface QuickAddDraft {
  readonly text: string;
  readonly when: WhenForm;
  readonly followTitle: boolean;
  readonly place: { projectId: string; milestoneId: string; touched: boolean };
  readonly reminder: { delivery: ReminderDelivery | 'none'; lead: string; touched: boolean };
  readonly description: string;
}

/**
 * A new task or habit. It asks for the basics; the rest is under Advanced. Dates, times,
 * "#project" and "!alarm" typed in the title fill the fields (§11.1 item 6) until one is set by
 * hand. A task never becomes a habit by itself: a title that repeats only offers it.
 */
export function QuickAddSheet({
  projectId,
  milestoneId,
  initialText = '',
  kind,
  day,
  draft,
  onClose,
  onCreated,
  onDropped,
}: {
  readonly projectId?: EntityId | undefined;
  readonly milestoneId?: EntityId | undefined;
  readonly initialText?: string | undefined;
  /** What the page is about; without it the sheet offers both. */
  readonly kind?: 'task' | 'habit' | undefined;
  /** The day on screen: a new task starts on it. */
  readonly day?: CivilDate | undefined;
  readonly draft?: QuickAddDraft | undefined;
  readonly onClose: () => void;
  /** Closed with something typed that was not added. */
  readonly onDropped: (draft: QuickAddDraft) => void;
  /** `muted`: its reminder can not be shown, because notifications are blocked. */
  readonly onCreated: (task: Task, muted: boolean) => void;
}) {
  const { api } = useApp();
  const context = api.quickAddContext();
  const { today } = context;
  const [text, setText] = useState(draft?.text ?? initialText);
  const [manualWhen, setManualWhen] = useState<WhenForm>(
    () => draft?.when ?? emptyWhen(today, kind === 'habit', day),
  );
  // While true, the schedule fields follow what the title says.
  const [followTitle, setFollowTitle] = useState(draft?.followTitle ?? true);
  const [place, setPlace] = useState<QuickAddDraft['place']>(
    draft?.place ?? {
      projectId: projectId ?? '',
      milestoneId: milestoneId ?? '',
      touched: false,
    },
  );
  const [reminder, setReminder] = useState<QuickAddDraft['reminder']>(
    draft?.reminder ?? { delivery: 'none', lead: '0', touched: false },
  );
  const [description, setDescription] = useState(draft?.description ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const projects = useData((a) => a.projects(), 'projects');

  const { habit } = manualWhen;
  const typed = text.trim();
  // A time typed alone belongs to the day that is set.
  const setDay = manualWhen.mode === 'date' ? parseCivilDate(manualWhen.date) : null;
  const readTitle = (title: string) =>
    habit
      ? parseHabit(title, context)
      : parseQuickAdd(title, { ...context, day: setDay?.ok ? setDay.value : (day ?? today) });
  const parsed = typed === '' || !followTitle ? null : readTitle(text);
  // "every monday 7am" has all but a name: its days and time count, and the name is asked for.
  const asNamed = parsed && !parsed.ok ? readTitle(`x ${text}`) : null;
  const nameless = asNamed?.ok && asNamed.value.title === 'x' ? asNamed.value : null;
  const read = parsed?.ok ? parsed.value : null;
  // It repeats, and this is a task: the title stays as typed and a habit is offered.
  const repeats = !habit && read?.schedule.kind === 'recurring';
  // A habit has no single date, so a title that names one is kept as it is.
  const dateInHabit = habit && read?.schedule.horizon === 'dated' && read.schedule.date !== today;
  const found = repeats || dateInHabit ? null : read;
  const when = ((): WhenForm => {
    const schedule = (found ?? nameless)?.schedule;
    if (!schedule || schedule.horizon === 'unscheduled') return manualWhen;
    if (!habit && schedule.kind === 'recurring') return manualWhen;
    const filled = whenFrom(schedule, today);
    if (habit && schedule.kind === 'once')
      return { ...manualWhen, time: filled.time, endTime: filled.endTime };
    const kept = { from: manualWhen.from, until: manualWhen.until };
    // A day typed without a time leaves the time that is set.
    return filled.time === ''
      ? { ...filled, ...kept, time: manualWhen.time, endTime: manualWhen.endTime }
      : { ...filled, ...kept };
  })();
  const tag = found?.projectTag;
  // "#home" matches a project whose name starts with "home", ignoring case and spaces.
  const tagged =
    tag && projects.state === 'ready'
      ? (projects.data.find((p) =>
          p.project.title.toLowerCase().replace(/\s+/g, '').startsWith(tag),
        ) ?? null)
      : null;
  const target = !place.touched && tagged ? tagged.project.id : place.projectId;
  const inProject =
    projects.state === 'ready'
      ? projects.data.find((p) => p.project.id === target)?.project.title
      : undefined;
  const delivery = !reminder.touched && found?.reminder ? found.reminder : reminder.delivery;
  const title = found ? found.title : typed;
  const titleError = nameless
    ? `Add a name, such as “${habit ? 'Yoga' : 'Call mum'}”.`
    : parsed !== null && !parsed.ok
      ? parsed.error.message
      : null;
  const canRemind = when.time !== '';
  const schedule = scheduleFrom(when);

  /** A field set by hand ends the reading of the title; what it gave so far is kept. */
  const changeWhen = (patch: Partial<WhenForm>) => {
    if (found) {
      setText(found.title);
      if (tagged && !place.touched)
        setPlace({ projectId: tagged.project.id, milestoneId: '', touched: true });
      if (found.reminder && !reminder.touched)
        setReminder({ ...reminder, delivery: found.reminder, touched: true });
    }
    if (nameless) setText('');
    setManualWhen({ ...when, ...patch });
    setFollowTitle(false);
    setError(null);
  };
  /** Task or habit. The title is read again, so its days fill in. */
  const setHabit = (next: boolean) => {
    setManualWhen((w) => ({ ...emptyWhen(today, next, day), time: w.time, endTime: w.endTime }));
    setError(null);
  };

  const { guardRef } = useNav();
  const made = useRef(false);
  useEffect(() => {
    guardRef.current = () => {
      if (!made.current && typed !== '')
        onDropped({ text, when: manualWhen, followTitle, place, reminder, description });
      return false;
    };
    return () => {
      guardRef.current = null;
    };
  });

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (busy || title === '' || titleError) return;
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
      made.current = true;
      if (target !== '' && place.milestoneId !== '' && target === place.projectId) {
        const m = await api.updateTask(r.value.id, {
          milestoneId: place.milestoneId as EntityId,
        });
        if (!m.ok) {
          fail(`Added, but the milestone failed: ${errorText(m.error)}`);
          return;
        }
      }
      let muted = false;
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
        // Asked when the first reminder is saved (§8.1.1). Without it, it would stay silent.
        const { notifications } = api;
        if (notifications && !(await notifications.status()).notificationsEnabled) {
          await notifications.requestPermission();
          muted = !(await notifications.status()).notificationsEnabled;
        }
      }
      setBusy(false);
      onCreated(r.value, muted);
    })();
  };

  const milestone = (
    <MilestoneField
      projectId={target}
      milestoneId={place.milestoneId}
      onChange={(id) => {
        setPlace({ projectId: target, milestoneId: id, touched: true });
      }}
    />
  );
  const notes = (
    <NotesField label="Notes (optional)" rows={2} value={description} onChange={setDescription} />
  );
  const habitOffer = (
    <button
      type="button"
      className="azu-outline-button"
      onClick={() => {
        setHabit(true);
      }}
    >
      <Icon name="habits" />
      Make it a habit
    </button>
  );

  return (
    <Sheet title={habit ? 'New habit' : 'New task'} onClose={onClose}>
      <form onSubmit={submit} className="azu-form azu-quick">
        {kind === undefined && (
          <div className="azu-segmented" role="group" aria-label="Type">
            {(
              [
                [false, 'Task'],
                [true, 'Habit'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={habit === value}
                onClick={() => {
                  if (habit !== value) setHabit(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {inProject && (
          <p className="azu-in-project">
            <Icon name="projects" />
            <span>
              In <strong>{inProject}</strong>
            </span>
          </p>
        )}
        <label className="azu-field azu-title-field">
          <span className="azu-sr">Title</span>
          <input
            data-autofocus
            className="azu-input"
            value={text}
            placeholder={habit ? 'e.g. Stretch every day 7am' : 'e.g. Call mum tomorrow 6pm'}
            enterKeyHint="done"
            onChange={(e) => {
              setText(e.target.value);
              // A date typed after one was picked wins: the last thing done is the one meant.
              if (!habit && manualWhen.mode !== 'range') setFollowTitle(true);
              setError(null);
            }}
          />
        </label>
        {titleError && <p className="azu-error">{titleError}</p>}
        {tag && !tagged && projects.state === 'ready' && (
          <p className="azu-error">No project matches #{tag}</p>
        )}
        {repeats && (
          <div className="azu-offer" role="note">
            <p>This repeats. A habit does that; a task happens once.</p>
            {habitOffer}
          </div>
        )}

        {habit ? (
          <>
            <DaysField form={when} onChange={changeWhen} />
            <TimeFields form={when} onChange={changeWhen} day={today} />
            <HabitDates form={when} onChange={changeWhen} />
            {notes}
          </>
        ) : (
          <>
            <ClearableInput
              type="date"
              label={when.mode === 'range' ? 'First day' : 'Date'}
              value={when.mode === 'none' ? '' : when.mode === 'date' ? when.date : when.start}
              onChange={(date) => {
                changeWhen(
                  date === ''
                    ? { mode: 'none', time: '', endTime: '' }
                    : { mode: when.mode === 'range' ? 'range' : 'date', date, start: date },
                );
              }}
            />
            {when.mode !== 'range' && (
              <DayChips
                today={today}
                value={when.mode === 'date' ? when.date : ''}
                onChange={(date) => {
                  changeWhen({ mode: 'date', date, start: date });
                }}
              />
            )}
            <TimeFields form={when} onChange={changeWhen} day={day ?? today} />
          </>
        )}
        {projectId !== undefined && milestone}

        <Advanced what={habit ? 'Project, reminder' : 'Project, reminder, notes, several days'}>
          <ProjectField
            projectId={target}
            onChange={(id) => {
              setPlace({ projectId: id, milestoneId: '', touched: true });
            }}
          />
          {projectId === undefined && milestone}
          {canRemind ? (
            <div className="azu-field">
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
                        setReminder({
                          delivery,
                          lead: e.target.value,
                          touched: true,
                        });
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
            </div>
          ) : (
            <p className="azu-muted">Set a start time above to add a reminder or an alarm.</p>
          )}
          {!habit && (
            <>
              {notes}
              <div className="azu-field">
                <ClearableInput
                  type="date"
                  label="Last day, if it takes several"
                  value={when.mode === 'range' ? when.end : ''}
                  onChange={(end) => {
                    const start =
                      when.mode === 'date'
                        ? when.date
                        : when.mode === 'range'
                          ? when.start
                          : (day ?? today);
                    changeWhen(
                      end === '' ? { mode: 'date', date: start } : { mode: 'range', start, end },
                    );
                  }}
                />
                {when.mode === 'range' && (
                  <div className="azu-offer" role="note">
                    <p>This stays one task until it is done. To do it again each day:</p>
                    {habitOffer}
                  </div>
                )}
              </div>
            </>
          )}
        </Advanced>

        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <div className="azu-submit-bar">
          <p className="azu-happens" aria-live="polite">
            {schedule.ok &&
              whatHappens({
                name: found && found.title !== text.trim() ? found.title : undefined,
                schedule: schedule.value,
                today,
                project: inProject,
                delivery: canRemind ? delivery : 'none',
                lead: Number(reminder.lead),
              })}
          </p>
          <button
            type="submit"
            className="azu-button azu-submit"
            disabled={title === '' || titleError !== null || busy}
          >
            {habit ? 'Add habit' : 'Add task'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
