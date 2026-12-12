import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tokens } from '../src/tokens.js';

const css = readFileSync(join(import.meta.dirname, '..', 'src', 'azu.css'), 'utf8');
const VARS = {
  surface: '--azu-surface',
  surfaceRaised: '--azu-raised',
  text: '--azu-text',
  textMuted: '--azu-muted',
  accent: '--azu-accent',
  onAccent: '--azu-on-accent',
  danger: '--azu-danger',
  border: '--azu-border',
} as const;

function block(theme: 'light' | 'dark'): string {
  const dark = css.indexOf('@media (prefers-color-scheme: dark)');
  return theme === 'light' ? css.slice(0, dark) : css.slice(dark, css.indexOf('}', dark));
}

/** WCAG relative luminance contrast ratio. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, bl] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [
      number,
      number,
      number,
    ];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('design tokens', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`azu.css matches tokens.ts in ${theme}`, () => {
      for (const [key, name] of Object.entries(VARS)) {
        expect(block(theme)).toContain(`${name}: ${tokens[theme][key as keyof typeof VARS]};`);
      }
    });

    it(`text pairs meet WCAG AA in ${theme}`, () => {
      const t = tokens[theme];
      for (const [fg, bg] of [
        [t.text, t.surface],
        [t.text, t.surfaceRaised],
        [t.textMuted, t.surface],
        [t.textMuted, t.surfaceRaised],
        [t.onAccent, t.accent],
        [t.accent, t.surfaceRaised],
        [t.danger, t.surfaceRaised],
      ] as const)
        expect(contrast(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    });
  }
});

describe('accent choices', () => {
  const light = { teal: '#0f766e', rose: '#be123c', amber: '#b45309', green: '#15803d' };
  const dark = { teal: '#5eead4', rose: '#fda4af', amber: '#fcd34d', green: '#86efac' };
  it('azu.css uses these values', () => {
    for (const v of [...Object.values(light), ...Object.values(dark)])
      expect(css).toContain(`--azu-accent: ${v};`);
  });
  it('meet WCAG AA with their text and surfaces', () => {
    for (const v of Object.values(light)) {
      expect(contrast(tokens.light.onAccent, v)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v, tokens.light.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
    }
    for (const v of Object.values(dark)) {
      expect(contrast(tokens.dark.onAccent, v)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(v, tokens.dark.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
