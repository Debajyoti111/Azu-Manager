import { useEffect, useState } from 'react';
import type { ThemeMode, ThemePref, UiStyle } from '../api.js';
import { useApp } from '../context.js';
import { PlusAsk } from '../plus/PlusAsk.js';
import { useLimits } from '../plus/use-plus.js';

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

const STYLES: readonly { style: UiStyle; label: string }[] = [
  { style: 'neon', label: 'Neon' },
  { style: 'minimal', label: 'Minimal' },
];

/** Puts the account's look on <html>; Neon is the stylesheet's default. */
export function applyStyle(style: UiStyle): void {
  const root = document.documentElement;
  if (style === 'neon') delete root.dataset['style'];
  else root.dataset['style'] = style;
}

/** Applies the saved theme and the account's style once at start. */
export function useSavedTheme(): void {
  const { api } = useApp();
  useEffect(() => {
    applyTheme(api.theme());
    applyStyle(api.profile().style);
  }, [api]);
}

export function AppearanceSection() {
  const { api, refresh } = useApp();
  const [theme, setTheme] = useState<ThemePref>(() => api.theme());
  const style = api.profile().style;
  const { allStyles } = useLimits();
  const [asked, setAsked] = useState(false);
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
        <div className="azu-segmented" role="group" aria-label="Style">
          {STYLES.map((s) => (
            <button
              key={s.style}
              type="button"
              aria-pressed={style === s.style}
              onClick={() => {
                const locked = !allStyles && s.style !== 'neon' && s.style !== style;
                setAsked(locked);
                if (locked) return;
                applyStyle(s.style);
                void api.updateProfile({ style: s.style }).then(refresh);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        {asked && !allStyles && <PlusAsk what="style" />}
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
