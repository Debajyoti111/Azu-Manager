import type { UiStyle } from './api.js';

/** What a new profile starts with. */
export const DEFAULT_STYLE: UiStyle = 'handheld';

/** The styles in the order they are offered. Each has its colours in light and dark. */
export const STYLES: readonly {
  readonly style: UiStyle;
  readonly name: string;
  readonly text: string;
}[] = [
  {
    style: 'handheld',
    name: 'Handheld',
    text: 'Green screen and pixels, like an old pocket console.',
  },
  {
    style: 'line',
    name: 'The Line',
    text: 'Your day as stops on a train line. The yellow stop is next.',
  },
  { style: 'paper', name: 'Squared Paper', text: 'A school notebook, ticked off in pen.' },
  { style: 'neon', name: 'Neon', text: 'Bright signs and cut corners. Best in the dark.' },
  { style: 'minimal', name: 'Minimal', text: 'Plain and rounded.' },
];
