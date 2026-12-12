import { useState, type SyntheticEvent } from 'react';
import { parseCivilDate, type EntityId } from '@azu/core';
import { errorText } from '../api.js';
import { useApp } from '../context.js';
import { Sheet } from '../components/Sheet.js';

export function NewMilestoneSheet({
  projectId,
  onClose,
  onCreated,
}: {
  readonly projectId: EntityId;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}) {
  const { api } = useApp();
  const today = api.quickAddContext().today;
  const [shortName, setShortName] = useState('');
  const [start, setStart] = useState<string>(today);
  const [end, setEnd] = useState<string>(today);
  const [error, setError] = useState<string | null>(null);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const s = parseCivilDate(start);
    const en = parseCivilDate(end);
    if (!s.ok || !en.ok) {
      setError('Pick a start and an end date.');
      return;
    }
    void api.createMilestone(projectId, { shortName, start: s.value, end: en.value }).then((r) => {
      if (r.ok) onCreated();
      else setError(errorText(r.error));
    });
  };

  return (
    <Sheet title="New milestone" onClose={onClose}>
      <form onSubmit={submit} className="azu-form">
        <label className="azu-field">
          <span>Name</span>
          <input
            data-autofocus
            className="azu-input"
            maxLength={32}
            placeholder="e.g. Design"
            value={shortName}
            onChange={(e) => {
              setShortName(e.target.value);
            }}
          />
        </label>
        <div className="azu-inline">
          <label className="azu-field">
            <span>Starts</span>
            <input
              type="date"
              className="azu-input"
              value={start}
              onChange={(e) => {
                setStart(e.target.value);
              }}
            />
          </label>
          <label className="azu-field">
            <span>Ends</span>
            <input
              type="date"
              className="azu-input"
              value={end}
              onChange={(e) => {
                setEnd(e.target.value);
              }}
            />
          </label>
        </div>
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="azu-button" disabled={shortName.trim() === ''}>
          Add milestone
        </button>
      </form>
    </Sheet>
  );
}
