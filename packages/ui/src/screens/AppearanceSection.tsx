import { useEffect, useState } from 'react';
import type { ThemeMode, ThemePref, UiStyle } from '../api.js';
import { StylePicker } from '../components/StylePicker.js';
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

const isDark = (t: ThemePref): boolean =>
  t.mode === 'dark' ||
  (t.mode === 'system' &&
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-color-scheme: dark)').matches);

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
    // The phone's own bars follow the app's theme, not only the phone's.
    const bars = () => {
      api.device?.setBarStyle(isDark(api.theme())).catch(() => undefined);
    };
    bars();
    const scheme =
      typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
    scheme?.addEventListener('change', bars);
    return () => {
      scheme?.removeEventListener('change', bars);
    };
  }, [api]);
}

export function AppearanceSection() {
  const { api, refresh } = useApp();
  const [theme, setTheme] = useState<ThemePref>(() => api.theme());
  const style = api.profile().style;
  const choose = (t: ThemePref) => {
    setTheme(t);
    api.setTheme(t);
    applyTheme(t);
    api.device?.setBarStyle(isDark(t)).catch(() => undefined);
  };
  return (
    <section className="azu-group" aria-labelledby="azu-appearance">
      <h2 id="azu-appearance" className="azu-group-title">
        Appearance
      </h2>
      <div className="azu-form">
        <StylePicker
          value={style}
          onPick={(next) => {
            applyStyle(next);
            void api.updateProfile({ style: next }).then(refresh);
          }}
        />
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
