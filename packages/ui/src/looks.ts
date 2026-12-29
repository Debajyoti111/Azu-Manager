import type { UiStyle } from './api.js';

/** What a new profile starts with. */
export const DEFAULT_STYLE: UiStyle = 'neon';

/**
 * The styles in the order they are offered. Each has its colours in light and dark. The text says
 * in a few words how the style feels and moves; on a phone it has room for two short lines.
 */
export const STYLES: readonly {
  readonly style: UiStyle;
  readonly name: string;
  readonly text: string;
}[] = [
  { style: 'neon', name: 'Neon', text: 'City at night, with flickering signs' },
  { style: 'handheld', name: 'Handheld', text: '8-bit 90s console, choppy on purpose' },
  { style: 'line', name: 'The Line', text: 'Metro map, glides like a train' },
  { style: 'paper', name: 'Squared Paper', text: 'School notebook, ticked off in pen' },
  { style: 'minimal', name: 'Minimal', text: 'Plain and round, small bounce' },
];
