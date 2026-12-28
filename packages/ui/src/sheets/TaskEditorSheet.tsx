import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import type { EntityId, Result, Subtask } from '@azu/core';
import { errorText, type TaskDetail } from '../api.js';
import { useApp, useData } from '../context.js';
import { useConfirm } from '../components/Confirm.js';
import { Icon } from '../components/Icon.js';
import { useNav } from '../navigation.js';
import { Loading } from '../components/Screen.js';
import { Sheet } from '../components/Sheet.js';
import { useToast } from '../components/UndoToast.js';
import { RemindersSection } from './RemindersSection.js';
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
  /** Adds the reminder that is filled in but not added yet; an error text when that failed. */
  const openReminder = useRef<(() => Promise<string | null>) | null>(null);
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
    newSubtask.trim() !== '';
  const close = () => {
    leaving.current = true;
    onClose();
  };
  const save = async (withReminder = false) => {
    const schedule = scheduleFrom(when);
    if (!schedule.ok) {
      setError(schedule.error);
      return;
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
    if (newSubtask.trim() !== '') {
      const step = await api.addSubtask(id, newSubtask);
      if (!step.ok) {
        setError(errorText(step.error));
        return;
      }
      setNewSubtask('');
    }
    const problem = withReminder ? await openReminder.current?.() : null;
    if (problem) {
      setError(problem);
      return;
    }
    refresh();
    close();
    const moved = JSON.stringify(schedule.value) !== JSON.stringify(detail.task.schedule);
    const { title, description, projectId, milestoneId } = detail.task;
    toast({
      message: moved && !habit ? `Saved. ${placeOf(r.value, today).text}` : 'Saved.',
      ...(dirty
        ? {
            undo: () => {
              void api
                .updateTask(id, {
                  title,
                  description,
                  schedule: detail.task.schedule,
                  projectId,
                  milestoneId: milestoneId ?? null,
                })
                .then(refresh);
            },
          }
        : {}),
    });
  };
  // Closing keeps what was changed, as a note does; Undo on the message takes it back.
  useEffect(() => {
    const { guardRef } = nav;
    guardRef.current = () => {
      if (leaving.current || !dirty) return false;
      if (scheduleFrom(when).ok && form.title.trim() !== '') void save();
      else
        void confirm({
          title: 'Leave without saving?',
          message:
            form.title.trim() === ''
              ? 'It has no title, so it can not be saved.'
              : 'Its date or time is not complete, so it can not be saved.',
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
    void save(true);
  };

  const remove = async () => {
    const sure = await confirm({
      title: `Move “${detail.task.title}” to Trash?`,
      message: 'You can restore it from Trash for 30 days.',
      confirmLabel: 'Move to Trash',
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

  const addStep = () => {
    if (newSubtask.trim() === '') return;
    after(api.addSubtask(id, newSubtask));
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

      <RemindersSection detail={detail} onChanged={refresh} openRef={openReminder} />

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
