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
    surface: '#f3f2fb',
    surfaceRaised: '#ffffff',
    text: '#14122b',
    textMuted: '#524f78',
    accent: '#006a7a',
    accent2: '#b0127f',
    onAccent: '#ffffff',
    danger: '#b3123c',
    border: '#cdc9ee',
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
      surface: '#f6f7fb',
      surfaceRaised: '#ffffff',
      text: '#15161e',
      textMuted: '#555869',
      accent: '#4338ca',
      accent2: '#0e7490',
      onAccent: '#ffffff',
      danger: '#b91c1c',
      border: '#e2e4ee',
    },
    dark: {
      surface: '#0f1015',
      surfaceRaised: '#181a22',
      text: '#eef0f6',
      textMuted: '#a3a7b8',
      accent: '#a5b4fc',
      accent2: '#67e8f9',
      onAccent: '#0f1015',
      danger: '#fca5a5',
      border: '#2a2d3a',
    },
  },
  space: (n: number): string => `${n * 4}px`,
  radius: { sm: '4px', md: '4px', lg: '4px' },
  motion: { fast: '120ms', normal: '200ms' },
  minTouch: '48px',
} as const satisfies { light: ThemeTokens; dark: ThemeTokens } & Record<string, unknown>;
