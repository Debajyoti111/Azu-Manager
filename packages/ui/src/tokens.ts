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
  readonly onAccent: string;
  readonly danger: string;
  readonly border: string;
}

export const tokens = {
  light: {
    surface: '#f7f7fb',
    surfaceRaised: '#ffffff',
    text: '#16161d',
    textMuted: '#55556a',
    accent: '#4338ca',
    onAccent: '#ffffff',
    danger: '#b42318',
    border: '#d9d9e3',
  },
  dark: {
    surface: '#111118',
    surfaceRaised: '#1c1c26',
    text: '#f2f2f7',
    textMuted: '#a9a9bc',
    accent: '#a5b4fc',
    onAccent: '#14143a',
    danger: '#fda29b',
    border: '#34344a',
  },
  space: (n: number): string => `${n * 4}px`,
  radius: { sm: '8px', md: '12px', lg: '20px' },
  motion: { fast: '120ms', normal: '200ms' },
  minTouch: '48px',
} as const satisfies { light: ThemeTokens; dark: ThemeTokens } & Record<string, unknown>;
