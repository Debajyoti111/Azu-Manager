import { useState } from 'react';
import { useApp } from '../context.js';
import { addSampleHabits, SAMPLE_HABITS } from '../onboarding.js';

/** The sample-habits offer, in onboarding and on an empty Habits tab (§11.2). */
export function SampleHabits({
  onDone,
  addLabel = 'Add these habits',
}: {
  readonly onDone: (added: number) => void;
  readonly addLabel?: string;
}) {
  const { api, refresh } = useApp();
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set([0, 1]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = () => {
    setBusy(true);
    const chosen = SAMPLE_HABITS.filter((_, i) => picked.has(i));
    void addSampleHabits(api, chosen).then((failed) => {
      setBusy(false);
      refresh();
      if (failed > 0) setError('Some habits could not be added. Try again.');
      else onDone(chosen.length);
    });
  };

  return (
    <div className="azu-form">
      <ul className="azu-list" aria-label="Sample habits">
        {SAMPLE_HABITS.map((h, i) => (
          <li key={h.title} className={`azu-pick${picked.has(i) ? ' is-done' : ''}`}>
            <label>
              <input
                type="checkbox"
                checked={picked.has(i)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.currentTarget.checked) next.add(i);
                  else next.delete(i);
                  setPicked(next);
                }}
              />
              <span className="azu-pick-text">
                <span className="azu-row-title">{h.title}</span>
                <span className="azu-row-detail">{h.days}</span>
              </span>
              <span className="azu-check-mark" aria-hidden="true" />
            </label>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        className="azu-button"
        disabled={busy || picked.size === 0}
        onClick={add}
      >
        {addLabel}
      </button>
    </div>
  );
}
