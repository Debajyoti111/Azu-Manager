import { useState, type SyntheticEvent } from 'react';
import { describeSchedule, parseQuickAdd, type EntityId } from '@azu/core';
import { errorText } from '../api.js';
import { useApp } from '../context.js';
import { Sheet } from '../components/Sheet.js';

const EXAMPLES = [
  'Call mum tomorrow 6pm',
  'Gym mon wed fri 7am',
  'Read every day',
  'Pay rent 1 Jan',
];

/** Text in, live preview of exactly what will be created (§11.1 item 6). */
export function QuickAddSheet({
  projectId,
  initialText = '',
  onClose,
  onCreated,
}: {
  readonly projectId?: EntityId | undefined;
  readonly initialText?: string | undefined;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}) {
  const { api } = useApp();
  const [text, setText] = useState(initialText);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parsed = text.trim() === '' ? null : parseQuickAdd(text, api.quickAddContext());

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (!parsed?.ok || busy) return;
    setBusy(true);
    void api.createTask({ ...parsed.value, ...(projectId ? { projectId } : {}) }).then((r) => {
      setBusy(false);
      if (r.ok) onCreated();
      else setError(errorText(r.error));
    });
  };

  return (
    <Sheet title="Add" onClose={onClose}>
      <form onSubmit={submit} className="azu-form">
        <label className="azu-field">
          <span className="azu-sr">What do you want to do?</span>
          <input
            data-autofocus
            className="azu-input"
            value={text}
            placeholder="e.g. Gym mon wed fri 7am"
            enterKeyHint="done"
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
          />
        </label>
        <div className="azu-preview" aria-live="polite">
          {parsed === null ? (
            <ul className="azu-examples" aria-label="Examples">
              {EXAMPLES.map((x) => (
                <li key={x}>
                  <button
                    type="button"
                    className="azu-chip"
                    onClick={() => {
                      setText(x);
                    }}
                  >
                    {x}
                  </button>
                </li>
              ))}
            </ul>
          ) : parsed.ok ? (
            <p>
              <strong>{parsed.value.title}</strong>
              <br />
              <span className="azu-muted">{describeSchedule(parsed.value.schedule)}</span>
            </p>
          ) : (
            <p className="azu-error">{parsed.error.message}</p>
          )}
          {error && (
            <p className="azu-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <button type="submit" className="azu-button" disabled={!parsed?.ok || busy}>
          Add
        </button>
      </form>
    </Sheet>
  );
}
