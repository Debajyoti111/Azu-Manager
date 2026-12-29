import { useState, type SyntheticEvent } from 'react';
import { type EntityId, parseCivilDate } from '@azu/core';
import { errorText } from '../api.js';
import { useApp } from '../context.js';
import { Sheet } from '../components/Sheet.js';
import { Advanced } from './Advanced.js';
import { ClearableInput } from './task-form.js';

export function NewProjectSheet({
  onClose,
  onCreated,
}: {
  readonly onClose: () => void;
  readonly onCreated: (id: EntityId) => void;
}) {
  const { api } = useApp();
  const today = api.quickAddContext().today;
  const [title, setTitle] = useState('');
  const [start, setStart] = useState<string>(today);
  const [end, setEnd] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const s = parseCivilDate(start);
    const en = end === '' ? null : parseCivilDate(end);
    if (!s.ok) {
      setError('Pick a start date.');
      return;
    }
    if (en && !en.ok) {
      setError('The end date is not valid.');
      return;
    }
    void api
      .createProject({ title, dates: { start: s.value, end: en?.value ?? null } })
      .then((r) => {
        if (r.ok) onCreated(r.value.id);
        else setError(errorText(r.error));
      });
  };

  return (
    <Sheet title="New project" onClose={onClose}>
      <form onSubmit={submit} className="azu-form">
        <label className="azu-field">
          <span>Name</span>
          <input
            data-autofocus
            className="azu-input"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </label>
        <Advanced what="Start and end date">
          <div className="azu-pair azu-times">
            <ClearableInput type="date" label="First day" value={start} onChange={setStart} />
            <ClearableInput type="date" label="Last day (optional)" value={end} onChange={setEnd} />
          </div>
        </Advanced>
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <div className="azu-submit-bar">
          <p className="azu-happens">
            The project opens next. Add its tasks, milestones and files there.
          </p>
          <button type="submit" className="azu-button azu-submit" disabled={title.trim() === ''}>
            Create project
          </button>
        </div>
      </form>
    </Sheet>
  );
}
