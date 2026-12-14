import { useState, type SyntheticEvent } from 'react';
import { describeSchedule, parseQuickAdd, type EntityId } from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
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
  const projects = useData((a) => a.projects(), 'projects');
  const tag = parsed?.ok ? parsed.value.projectTag : undefined;
  // "#home" matches a project whose name starts with "home", ignoring case and spaces.
  const tagged =
    tag && projects.state === 'ready'
      ? (projects.data.find((p) =>
          p.project.title.toLowerCase().replace(/\s+/g, '').startsWith(tag),
        ) ?? null)
      : null;

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (!parsed?.ok || busy) return;
    setBusy(true);
    const { title, schedule, reminder } = parsed.value;
    const target = tagged?.project.id ?? projectId;
    void (async () => {
      const r = await api.createTask({ title, schedule, ...(target ? { projectId: target } : {}) });
      if (r.ok && reminder) {
        const added = await api.addReminder(r.value.id, {
          delivery: reminder,
          trigger: { mode: 'at_start' },
        });
        if (!added.ok) {
          setBusy(false);
          setError(`Task added, but the reminder failed: ${errorText(added.error)}`);
          return;
        }
      }
      setBusy(false);
      if (r.ok) onCreated();
      else setError(errorText(r.error));
    })();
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
              {tag && (
                <>
                  <br />
                  <span className={tagged ? 'azu-muted' : 'azu-error'}>
                    {tagged ? `In ${tagged.project.title}` : `No project matches #${tag}`}
                  </span>
                </>
              )}
              {parsed.value.reminder && (
                <>
                  <br />
                  <span className="azu-muted">
                    {parsed.value.reminder === 'alarm' ? 'Alarm' : 'Reminder'} at the start time
                  </span>
                </>
              )}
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
