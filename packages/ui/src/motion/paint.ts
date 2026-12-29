import type { UiStyle } from '../api.js';

type Rgb = readonly [number, number, number];

/** The style on screen and its colours, for what is drawn by hand on a canvas. */
export interface Paint {
  readonly look: UiStyle;
  readonly dark: boolean;
  readonly bg: string;
  readonly text: string;
  readonly accent: string;
  /** What is due now: red, yellow or orange, by style. */
  readonly now: string;
  readonly rule: string;
  readonly lift: string;
  readonly font: string;
  readonly rgb: (colour: string) => Rgb;
}

/** Any CSS colour as three numbers from 0 to 1. Drawn once, because `color-mix` can't be parsed. */
function toRgb(colour: string): Rgb {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return [0, 0, 0];
  g.fillStyle = colour;
  g.fillRect(0, 0, 1, 1);
  const [r = 0, green = 0, b = 0] = g.getImageData(0, 0, 1, 1).data;
  return [r / 255, green / 255, b / 255];
}

/** Reads the style from <html>, where azu.css reads it too. */
export function readPaint(): Paint {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const look = (root.dataset['style'] ?? 'neon') as UiStyle;
  const bg = read('--azu-surface');
  const accent = read('--azu-accent');
  const [r, g, b] = toRgb(bg);
  return {
    look,
    dark: r * 0.3 + g * 0.6 + b * 0.1 < 0.5,
    bg,
    text: read('--azu-text'),
    accent,
    // Neon's second colour is its "now"; Minimal has only one.
    now: read('--azu-now') || (look === 'neon' ? read('--azu-accent-2') : accent),
    rule: read('--azu-line'),
    lift: read('--azu-lift'),
    font: read('--azu-font-display'),
    rgb: toRgb,
  };
}
