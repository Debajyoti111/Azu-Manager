import { useState, type SyntheticEvent } from 'react';
import { parseCivilDate } from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { useRoom } from '../levels/use-unlocks.js';
import { RoomAsk } from '../plus/PlusAsk.js';
import { Sheet } from '../components/Sheet.js';

export function NewProjectSheet({
  onClose,
  onCreated,
}: {
  readonly onClose: () => void;
  readonly onCreated: () => void;
}) {
  const { api } = useApp();
  const room = useRoom();
  const have = useData((a) => a.projects(), 'projects');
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
        if (r.ok) onCreated();
        else setError(errorText(r.error));
      });
  };

  if (have.state === 'loading' || !room)
    return <Sheet title="New project" onClose={onClose} children={null} />;
  if (have.state === 'ready' && have.data.length >= room.limits.projects)
    return (
      <Sheet title="New project" onClose={onClose}>
        <RoomAsk what="projects" level={room.level} />
      </Sheet>
    );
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
          <span>Ends (optional, leave empty for an ongoing project)</span>
          <input
            type="date"
            className="azu-input"
            value={end}
            onChange={(e) => {
              setEnd(e.target.value);
            }}
          />
        </label>
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="azu-button" disabled={title.trim() === ''}>
          Create project
        </button>
      </form>
    </Sheet>
  );
}
