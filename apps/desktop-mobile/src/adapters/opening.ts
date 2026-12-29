import type { PrefsPort } from '@azu/app-shell';

/** Read by public/opening.js at the next start. */
const KEY = 'azu.style';

const root = document.documentElement;
const style = (): string => root.dataset['style'] ?? 'neon';

/**
 * The style on screen and, when the app has a theme of its own, that theme: `line` or `line-dark`.
 * MainActivity.kt has a start screen for each.
 */
export const openingName = (): string => {
  const theme = root.dataset['theme'];
  return theme ? `${style()}-${theme}` : style();
};

/**
 * Keeps what is on screen for the next start, which draws its ground before it can read a profile.
 * `tell` gets the colour of that ground, for a window that is there before the page, and the theme
 * the app has of its own, or null when it follows the system.
 */
export function keepOpening(
  prefs: PrefsPort,
  tell: (ground: string, theme: string | null) => void = () => undefined,
): void {
  const keep = () => {
    prefs.set(KEY, style());
    tell(
      getComputedStyle(root).getPropertyValue('--azu-surface').trim(),
      root.dataset['theme'] ?? null,
    );
  };
  keep();
  new MutationObserver(keep).observe(root, { attributeFilter: ['data-style', 'data-theme'] });
}
