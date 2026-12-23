import { useEffect, useState } from 'react';
import type { Task } from '@azu/core';
import { useApp } from '../context.js';
import { useNav } from '../navigation.js';
import { Empty, Screen } from '../components/Screen.js';

const DEBOUNCE_MS = 150;

/** Search across task titles and notes; a result opens the task editor. */
export function SearchScreen() {
  const { api } = useApp();
  const nav = useNav();
  const [text, setText] = useState('');
  const [results, setResults] = useState<readonly Task[] | null>(null);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      api.search(text).then(
        (r) => {
          if (live) setResults(text.trim() ? r : null);
        },
        () => undefined,
      );
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, text]);

  return (
    <Screen title="Search" onBack={nav.close}>
      <label className="azu-field azu-search">
        <span className="azu-sr">Search tasks</span>
        <input
          className="azu-input"
          type="search"
          placeholder="Search tasks and notes"
          autoFocus
          maxLength={200}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
      </label>
      <div aria-live="polite">
        {results && results.length === 0 && <Empty icon="search" title="Nothing found" />}
        {results && results.length > 0 && (
          <ul className="azu-list">
            {results.map((t) => (
              <li key={t.id} className="azu-row">
                <button
                  type="button"
                  className="azu-row-body azu-row-pad"
                  onClick={() => {
                    nav.open({ kind: 'editor', taskId: t.id });
                  }}
                >
                  <span className="azu-row-title">{t.title}</span>
                  <span className="azu-row-detail">
                    {t.schedule.kind === 'recurring'
                      ? 'Habit'
                      : t.status === 'completed'
                        ? 'Done'
                        : 'Task'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Screen>
  );
}
