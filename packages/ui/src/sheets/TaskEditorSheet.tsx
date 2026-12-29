import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import {
  validateReminderFor,
  type EntityId,
  type Reminder,
  type Result,
  type Subtask,
} from '@azu/core';
import { errorText, type TaskDetail } from '../api.js';
import { useApp, useData } from '../context.js';
import { useConfirm } from '../components/Confirm.js';
import { Icon } from '../components/Icon.js';
import { useNav } from '../navigation.js';
import { Loading } from '../components/Screen.js';
import { Sheet } from '../components/Sheet.js';
import { useToast } from '../components/UndoToast.js';
import {
  describeReminder,
  ReminderAccessNotes,
  ReminderPicker,
  reminderProblem,
  type ReminderPick,
} from './reminders.js';
import { NotesField } from '../ink/NotesField.js';
import {
  MilestoneField,
  ProjectField,
  scheduleFrom,
  WhenFields,
  whenFrom,
  type WhenForm,
} from './task-form.js';
import { placeOf } from './what-happens.js';

interface Form {
  title: string;
  description: string;
  projectId: string;
  milestoneId: string;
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
    <Sheet
      title={
        detail.state !== 'ready' || detail.data === null
          ? 'Edit'
          : detail.data.task.schedule.kind === 'recurring'
            ? 'Edit habit'
            : 'Edit task'
      }
      onClose={onClose}
    >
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
  const confirm = useConfirm();
  const habit = detail.task.schedule.kind === 'recurring';
  const [form, setForm] = useState<Form>(() => ({
    title: detail.task.title,
    description: detail.task.description,
    projectId: detail.task.projectId ?? '',
    milestoneId: detail.task.milestoneId ?? '',
  }));
  const [when, setWhen] = useState<WhenForm>(() => whenFrom(detail.task.schedule, today));
  const [error, setError] = useState<string | null>(null);
  const [newSubtask, setNewSubtask] = useState('');
  const nav = useNav();
  /** Chosen, but the saved schedule lacks its time: saved together with the time typed here. */
  const [waiting, setWaiting] = useState<readonly ReminderPick[]>([]);
  /** The reminders a tap is changing; new ones arriving end the wait. */
  const [changing, setChanging] = useState<readonly Reminder[] | null>(null);
  const leaving = useRef(false);
  const [first] = useState(() => ({ form, schedule: JSON.stringify(scheduleFrom(when)) }));
  const set = (patch: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
  };
  const id = detail.task.id;

  const dirty =
    JSON.stringify(form) !== JSON.stringify(first.form) ||
    JSON.stringify(scheduleFrom(when)) !== first.schedule ||
    newSubtask.trim() !== '' ||
    waiting.length > 0;
  const close = () => {
    leaving.current = true;
    onClose();
  };
  /** Asked for the first time when a reminder is saved (§8.1.1); without it, it stays silent. */
  const allowNotifications = async () => {
    const { notifications } = api;
    if (notifications && !(await notifications.status()).notificationsEnabled)
      await notifications.requestPermission();
  };
  /** `closing`: the person left without pressing Save, so a problem must not hold them here. */
  const save = async (closing: boolean) => {
    const schedule = scheduleFrom(when);
    if (!schedule.ok) {
      setError(schedule.error);
      return;
    }
    const ready = waiting.filter((w) => reminderProblem(w.trigger, when) === null);
    if (ready.length < waiting.length) {
      const why = waiting.map((w) => reminderProblem(w.trigger, when)).find((x) => x !== null);
      const leave =
        closing &&
        (await confirm({
          title: 'Leave without the reminder?',
          message: `It is not set: ${why ?? ''}. Your other changes will be saved.`,
          confirmLabel: 'Leave',
          cancelLabel: 'Keep editing',
        }));
      if (!leave) {
        setError(`Your reminder is not set: ${why ?? ''}. Fill it in, or turn the reminder off.`);
        return;
      }
    }
    const r = await api.updateTask(id, {
      title: form.title,
      description: form.description,
      schedule: schedule.value,
      projectId: form.projectId === '' ? null : (form.projectId as EntityId),
      milestoneId: form.milestoneId === '' ? null : (form.milestoneId as EntityId),
    });
    if (!r.ok) {
      setError(errorText(r.error));
      return;
    }
    const wasDone = detail.task.status === 'completed';
    let step: EntityId | null = null;
    if (newSubtask.trim() !== '') {
      const added = await api.addSubtask(id, newSubtask);
      if (!added.ok) {
        setError(errorText(added.error));
        return;
      }
      step = added.value.id;
      setNewSubtask('');
    }
    const added: Reminder[] = [];
    for (const w of ready) {
      const one = await api.addReminder(id, w);
      if (!one.ok) {
        setWaiting(ready.slice(added.length));
        refresh();
        setError(errorText(one.error));
        return;
      }
      added.push(one.value);
    }
    if (added.length > 0) await allowNotifications();
    const off = detail.reminders.filter(
      (x) => !validateReminderFor(r.value.schedule, x.trigger, x.snoozeMinutes).ok,
    );
    refresh();
    close();
    const moved = JSON.stringify(schedule.value) !== JSON.stringify(detail.task.schedule);
    const { title, description, projectId, milestoneId } = detail.task;
    const undo = async () => {
      await api.updateTask(id, {
        title,
        description,
        schedule: detail.task.schedule,
        projectId,
        milestoneId: milestoneId ?? null,
      });
      for (const x of added) await api.deleteReminder(id, x.id);
      if (step) {
        await api.deleteSubtask(id, step);
        if (wasDone) await api.setStage(id, 'completed');
      }
      refresh();
    };
    toast({
      message: [
        'Saved.',
        ...(moved && !habit ? [placeOf(r.value, today).text] : []),
        ...(step && wasDone ? [reopened(form.title)] : []),
        ...added.map((x) => `Reminder: ${describeReminder(x)}.`),
        ...off.map((x) => `Reminder off, its time is gone: ${describeReminder(x)}.`),
      ].join(' '),
      ...(dirty ? { undo: () => void undo() } : {}),
    });
  };
  // Closing keeps what was changed, as a note does; Undo on the message takes it back.
  useEffect(() => {
    const { guardRef } = nav;
    guardRef.current = () => {
      if (leaving.current || !dirty) return false;
      const schedule = scheduleFrom(when);
      if (schedule.ok && form.title.trim() !== '') void save(true);
      else
        void confirm({
          title: 'Leave without saving?',
          message:
            form.title.trim() === ''
              ? 'It has no title, so it can not be saved.'
              : `${schedule.ok ? '' : schedule.error} It can not be saved like this.`,
          confirmLabel: 'Leave',
          cancelLabel: 'Keep editing',
        }).then((yes) => {
          if (yes) close();
        });
      return true;
    };
    return () => {
      guardRef.current = null;
    };
  });

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    void save(false);
  };

  const remove = async () => {
    const sure = await confirm({
      title: `Move “${detail.task.title}” to Trash?`,
      message: 'You can restore it from Trash for 30 days.',
      confirmLabel: 'Move to Trash',
      icon: 'trash',
    });
    if (!sure) return;
    void api.deleteTask(id).then((r) => {
      if (!r.ok) {
        setError(errorText(r.error));
        return;
      }
      refresh();
      close();
      toast({
        message: `“${detail.task.title}” moved to Trash.`,
        undo: () => {
          void api.restore({ type: 'task', id }).then(refresh);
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

  /** Saves a change to the reminders at once; the picker waits until it shows. */
  const saveReminders = (
    change: () => Promise<Result<unknown, Parameters<typeof errorText>[0]>>,
  ) => {
    setChanging(detail.reminders);
    setError(null);
    void change().then(
      (r) => {
        refresh();
        if (!r.ok) {
          setChanging(null);
          setError(errorText(r.error));
        }
      },
      (e: unknown) => {
        setChanging(null);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  const addReminder = (pick: ReminderPick) => {
    if (
      reminderProblem(pick.trigger, when) !== null ||
      !validateReminderFor(detail.task.schedule, pick.trigger, 10).ok
    ) {
      setWaiting([...waiting, pick]);
      setError(null);
      return;
    }
    saveReminders(async () => {
      const r = await api.addReminder(id, pick);
      if (r.ok) void allowNotifications().then(refresh);
      return r;
    });
  };
  const changeReminder = (old: ReminderPick, next: ReminderPick) => {
    const { id: saved } = old;
    if (saved === undefined) setWaiting(waiting.map((w) => (w === old ? next : w)));
    else if (!validateReminderFor(detail.task.schedule, next.trigger, 10).ok)
      // It was off, for want of a time. The changed one waits for that time like a new one.
      saveReminders(async () => {
        const r = await api.deleteReminder(id, saved);
        if (r.ok) setWaiting([...waiting, { delivery: next.delivery, trigger: next.trigger }]);
        return r;
      });
    else
      saveReminders(() =>
        api.replaceReminder(id, saved, { delivery: next.delivery, trigger: next.trigger }),
      );
  };
  const removeReminders = (gone: readonly ReminderPick[]) => {
    setWaiting(waiting.filter((w) => !gone.includes(w)));
    const saved = detail.reminders.filter((r) => gone.includes(r));
    if (saved.length === 0) return;
    saveReminders(async () => {
      for (const s of saved) {
        const r = await api.deleteReminder(id, s.id);
        if (!r.ok) return r;
      }
      toast({
        message: saved.length === 1 ? 'Reminder removed.' : 'Reminders removed.',
        undo: () => {
          void (async () => {
            for (const s of saved) await api.addReminder(id, s);
            refresh();
          })();
        },
      });
      return { ok: true, value: null };
    });
  };

  const addStep = () => {
    if (newSubtask.trim() === '') return;
    const wasDone = detail.task.status === 'completed';
    after(
      api.addSubtask(id, newSubtask).then((r) => {
        if (r.ok && wasDone)
          toast({
            message: reopened(detail.task.title),
            undo: () => {
              void api
                .deleteSubtask(id, r.value.id)
                .then(() => api.setStage(id, 'completed'))
                .then(refresh);
            },
          });
        return r;
      }),
    );
    setNewSubtask('');
  };

  return (
    <form onSubmit={submit} className="azu-form">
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

      <WhenFields
        form={when}
        onChange={(patch) => {
          setWhen((w) => ({ ...w, ...patch }));
          setError(null);
        }}
      />

      <ProjectField
        projectId={form.projectId}
        onChange={(projectId) => {
          set({ projectId, milestoneId: '' });
        }}
      />
      <MilestoneField
        projectId={form.projectId}
        milestoneId={form.milestoneId}
        onChange={(milestoneId) => {
          set({ milestoneId });
        }}
      />

      <NotesField
        label="Notes"
        rows={3}
        value={form.description}
        onChange={(description) => {
          set({ description });
        }}
      />

      {!habit && (
        <fieldset className="azu-field">
          <legend>Subtasks</legend>
          <ul className="azu-list">
            {detail.subtasks.map((s) => (
              <SubtaskRow
                key={s.id}
                subtask={s}
                onDone={(done) => {
                  after(api.setSubtaskDone(id, s.id, done));
                }}
                onRename={(text) => {
                  after(api.renameSubtask(id, s.id, text));
                }}
                onRemove={() => {
                  after(api.deleteSubtask(id, s.id));
                }}
              />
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
              onKeyDown={(e) => {
                // Enter adds the step instead of saving the whole task.
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                addStep();
              }}
            />
            <button
              type="button"
              className="azu-text-button"
              disabled={newSubtask.trim() === ''}
              onClick={addStep}
            >
              Add
            </button>
          </div>
        </fieldset>
      )}

      <ReminderPicker
        picks={[...detail.reminders, ...waiting]}
        when={when}
        day={today}
        disabled={changing === detail.reminders}
        onWhen={(patch) => {
          setWhen((w) => ({ ...w, ...patch }));
          setError(null);
        }}
        onAdd={addReminder}
        onChange={changeReminder}
        onRemove={removeReminders}
      />
      {waiting.some((w) => reminderProblem(w.trigger, when) === null) && (
        <p className="azu-muted azu-under">Saved with the new time when you save or close this.</p>
      )}
      <ReminderAccessNotes reminders={detail.reminders} />

      {habit && (
        <button
          type="button"
          className="azu-text-button"
          onClick={() => {
            const skip = detail.todayState !== 'skipped';
            after(api.setOccurrence(id, today, skip ? 'skipped' : null));
            toast({
              message: skip ? 'Skipped for today. It is back on its next day.' : 'Back on Today.',
            });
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
      <div className="azu-submit-bar azu-actions">
        <button
          type="button"
          className="azu-text-button azu-danger"
          onClick={() => {
            void remove();
          }}
        >
          <Icon name="trash" />
          Move to Trash
        </button>
        <button type="submit" className="azu-button">
          Save
        </button>
      </div>
    </form>
  );
}

/** A done task has no open steps, so a new one opens it again. */
const reopened = (title: string) => `“${title}” is open again: it has a new step.`;

/** One step: ticked, reworded in place, or removed. */
function SubtaskRow({
  subtask,
  onDone,
  onRename,
  onRemove,
}: {
  readonly subtask: Subtask;
  readonly onDone: (done: boolean) => void;
  readonly onRename: (text: string) => void;
  readonly onRemove: () => void;
}) {
  const [text, setText] = useState(subtask.text);
  return (
    <li className={`azu-step${subtask.isDone ? ' is-done' : ''}`}>
      <button
        type="button"
        className="azu-row-check"
        role="checkbox"
        aria-checked={subtask.isDone}
        aria-label={subtask.text}
        onClick={() => {
          onDone(!subtask.isDone);
        }}
      >
        <span className="azu-check-mark" aria-hidden="true" />
      </button>
      <input
        className="azu-step-text"
        aria-label={`Text of step ${subtask.text}`}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          e.currentTarget.blur();
        }}
        onBlur={() => {
          if (text.trim() === '') setText(subtask.text);
          else if (text !== subtask.text) onRename(text);
        }}
      />
      <button
        type="button"
        className="azu-icon-button"
        aria-label={`Remove step ${subtask.text}`}
        onClick={onRemove}
      >
        <Icon name="close" />
      </button>
    </li>
  );
}
