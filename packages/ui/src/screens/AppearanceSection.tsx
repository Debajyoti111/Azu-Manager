import { useEffect, useState } from 'react';
import type { ThemeMode, ThemePref } from '../api.js';
import { useApp } from '../context.js';

const MODES: readonly { mode: ThemeMode; label: string }[] = [
  { mode: 'system', label: 'System' },
  { mode: 'light', label: 'Light' },
  { mode: 'dark', label: 'Dark' },
];

/** Puts the preference on <html>, where azu.css reads it. */
export function applyTheme(t: ThemePref): void {
  const root = document.documentElement;
  if (t.mode === 'system') delete root.dataset['theme'];
  else root.dataset['theme'] = t.mode;
}

/** Applies the saved theme once at start. */
export function useSavedTheme(): void {
  const { api } = useApp();
  useEffect(() => {
    applyTheme(api.theme());
  }, [api]);
}

export function AppearanceSection() {
  const { api } = useApp();
  const [theme, setTheme] = useState<ThemePref>(() => api.theme());
  const choose = (t: ThemePref) => {
    setTheme(t);
    api.setTheme(t);
    applyTheme(t);
  };
  return (
    <section className="azu-group" aria-labelledby="azu-appearance">
      <h2 id="azu-appearance" className="azu-group-title">
        Appearance
      </h2>
      <div className="azu-form">
        <div className="azu-segmented" role="group" aria-label="Theme">
          {MODES.map(({ mode, label }) => (
            <button
              key={mode}
              type="button"
              aria-pressed={theme.mode === mode}
              onClick={() => {
                choose({ ...theme, mode });
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
