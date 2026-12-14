import { useState, type SyntheticEvent } from 'react';
import type { EntityId, Result } from '@azu/core';
import { errorText, type TaskDetail } from '../api.js';
import { useApp, useData } from '../context.js';
import { useConfirm } from '../components/Confirm.js';
import { Loading } from '../components/Screen.js';
import { Sheet } from '../components/Sheet.js';
import { useToast } from '../components/UndoToast.js';
import { RemindersSection } from './RemindersSection.js';
import { ProjectFields, scheduleFrom, WhenFields, whenFrom, type WhenForm } from './task-form.js';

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
  const set = (patch: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setError(null);
  };
  const id = detail.task.id;

  const save = (e: SyntheticEvent) => {
    e.preventDefault();
    const schedule = scheduleFrom(when, detail.task.schedule);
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

  const remove = async () => {
    const sure = await confirm({
      title: `Delete “${detail.task.title}”?`,
      message: 'It moves to Trash, where you can restore it for 30 days.',
      confirmLabel: 'Delete',
    });
    if (!sure) return;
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

      <WhenFields
        form={when}
        allowKind={false}
        onChange={(patch) => {
          setWhen((w) => ({ ...w, ...patch }));
          setError(null);
        }}
      />

      <ProjectFields projectId={form.projectId} milestoneId={form.milestoneId} onChange={set} />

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
        <button
          type="button"
          className="azu-text-button azu-danger"
          onClick={() => {
            void remove();
          }}
        >
          Delete
        </button>
        <button type="submit" className="azu-button">
          Save
        </button>
      </div>
    </form>
  );
}
