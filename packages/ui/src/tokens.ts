/**
 * Design tokens (DESIGN.md §11.2): one file, light and dark values, 4 dp spacing grid.
 * Contrast pairs are chosen for WCAG AA (4.5:1) on their surface in both themes.
 */
export interface ThemeTokens {
  readonly surface: string;
  readonly surfaceRaised: string;
  readonly text: string;
  readonly textMuted: string;
  readonly accent: string;
  readonly accent2: string;
  readonly onAccent: string;
  readonly danger: string;
  readonly border: string;
}

export const tokens = {
  light: {
    surface: '#eff1f3',
    surfaceRaised: '#ffffff',
    text: '#0b0d10',
    textMuted: '#4b545e',
    accent: '#0a5cad',
    accent2: '#b83c0a',
    onAccent: '#ffffff',
    danger: '#a8123a',
    border: '#c8ced5',
  },
  dark: {
    surface: '#0b0d10',
    surfaceRaised: '#161a1f',
    text: '#eef1f3',
    textMuted: '#a3adb8',
    accent: '#5cbcff',
    accent2: '#ff7a45',
    onAccent: '#0b0d10',
    danger: '#ff9aa2',
    border: '#2b333c',
  },
  /** The Minimal style's colours (azu.css, `data-style='minimal'`). */
  minimal: {
    light: {
      surface: '#f4f4f3',
      surfaceRaised: '#ffffff',
      text: '#1a1b1a',
      textMuted: '#5a5d5a',
      accent: '#1c6142',
      accent2: '#1a1b1a',
      onAccent: '#ffffff',
      danger: '#b3261e',
      border: '#dcdddb',
    },
    dark: {
      surface: '#121312',
      surfaceRaised: '#1c1d1c',
      text: '#eeefec',
      textMuted: '#a5a8a4',
      accent: '#86c9a3',
      accent2: '#eeefec',
      onAccent: '#121312',
      danger: '#f2a097',
      border: '#313331',
    },
  },
  space: (n: number): string => `${n * 4}px`,
  radius: { sm: '4px', md: '4px', lg: '4px' },
  motion: { fast: '120ms', normal: '200ms' },
  minTouch: '48px',
} as const satisfies { light: ThemeTokens; dark: ThemeTokens } & Record<string, unknown>;
