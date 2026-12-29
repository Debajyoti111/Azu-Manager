import { useEffect, useLayoutEffect, useState } from 'react';
import type { DeviceApi, ThemeMode, ThemePref, UiStyle } from '../api.js';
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

/** What <html> shows now: its own theme, or without one the device's. */
const isDark = (): boolean => {
  const own = document.documentElement.dataset['theme'];
  if (own) return own === 'dark';
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
};

type Bars = Pick<DeviceApi, 'setBarStyle'>;

/**
 * Keeps the icons in the phone's own bars readable: they follow the theme of the app, not only
 * the phone's. Every first screen needs it, also the ones before a profile is open.
 */
export function useBars(device: Bars | undefined): void {
  useEffect(() => {
    if (!device) return;
    const follow = () => {
      device.setBarStyle(isDark()).catch(() => undefined);
    };
    follow();
    const scheme =
      typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
    scheme?.addEventListener('change', follow);
    const theme = new MutationObserver(follow);
    theme.observe(document.documentElement, { attributeFilter: ['data-theme', 'data-style'] });
    return () => {
      scheme?.removeEventListener('change', follow);
      theme.disconnect();
    };
  }, [device]);
}

/** Puts the account's look on <html>; Neon is the stylesheet's default. */
export function applyStyle(style: UiStyle): void {
  const root = document.documentElement;
  if (style === 'neon') delete root.dataset['style'];
  else root.dataset['style'] = style;
}

/** Applies the saved theme and the account's style once at start. */
export function useSavedTheme(): void {
  const { api } = useApp();
  // Before anything drawn by hand reads its colours from the page.
  useLayoutEffect(() => {
    applyTheme(api.theme());
    applyStyle(api.profile().style);
  }, [api]);
  useBars(api.device);
}

export function AppearanceSection() {
  const { api, refresh } = useApp();
  const [theme, setTheme] = useState<ThemePref>(() => api.theme());
  const style = api.profile().style;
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
