import { describe, expect, it } from 'vitest';
import {
  EMPTY_INK,
  INK,
  type Ink,
  inkLines,
  type InkStroke,
  putInk,
  takeInk,
  touches,
} from '../src/index.js';

/** The smallest PNG there is: one see-through pixel. */
const PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 100, 96, 248, 95, 15, 0, 2, 135,
  1, 128, 235, 71, 186, 146, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);
const stroke = (points: number[], more: Partial<InkStroke> = {}): InkStroke => ({
  tool: 'pen',
  colour: 0,
  width: 4,
  points,
  ...more,
});
const ink: Ink = {
  paper: 'dots',
  height: 900,
  strokes: [
    stroke([10, 20, 1, 12.5, 19.9, 0, 1000, 850.1, 1]),
    stroke([0, 0, 1], { tool: 'marker', colour: 3, width: 26.5 }),
  ],
};
const stored = (of: Ink) => putInk(PNG, of) ?? new Uint8Array();

describe('handwriting in a picture', () => {
  it('comes back as it was written', () => {
    expect(takeInk(stored(ink))).toEqual(ink);
    expect(takeInk(stored(EMPTY_INK))).toEqual(EMPTY_INK);
  });

  it('leaves the picture itself as it was', () => {
    const out = stored(ink);
    expect(out.subarray(0, PNG.length - 12)).toEqual(PNG.subarray(0, PNG.length - 12));
    expect(out.subarray(-12)).toEqual(PNG.subarray(-12));
  });

  it('finds none in another picture or in no picture', () => {
    expect(takeInk(PNG)).toBeNull();
    expect(takeInk(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(putInk(new Uint8Array([1, 2, 3]), ink)).toBeNull();
  });

  it('refuses what is cut short, changed or out of bounds', () => {
    const whole = stored(ink);
    for (let n = 0; n < whole.length; n++) {
      const cut = takeInk(whole.subarray(0, n));
      if (cut) expect(cut).toEqual(ink);
    }
    // Every single changed byte gives a sheet within bounds or none, and never throws.
    for (let n = 0; n < whole.length; n++) {
      const other = whole.slice();
      other[n] = (other[n] ?? 0) ^ 0xff;
      const got = takeInk(other);
      if (!got) continue;
      expect(got.height).toBeLessThanOrEqual(INK.maxHeight);
      for (const s of got.strokes) expect(s.points.every((p) => p >= 0)).toBe(true);
    }
    expect(takeInk(stored({ ...ink, height: INK.maxHeight + 1 }))).toBeNull();
    expect(takeInk(stored({ ...ink, strokes: [stroke([1200, 5, 1])] }))).toBeNull();
    expect(takeInk(stored({ ...ink, strokes: [stroke([])] }))).toBeNull();
  });
});

describe('working on strokes', () => {
  it('erases what the eraser touches, between points too', () => {
    const s = stroke([0, 100, 1, 200, 100, 1]);
    expect(touches(s, 100, 108, 10)).toBe(true);
    expect(touches(s, 100, 130, 10)).toBe(false);
    expect(touches(stroke([50, 50, 1]), 52, 52, 10)).toBe(true);
  });

  it('splits writing into lines from top to bottom', () => {
    const at = (y: number, x: number) => stroke([x, y, 1, x + 20, y + 30, 1]);
    const [a, b, c] = [at(20, 0), at(24, 40), at(110, 0)];
    const dot = stroke([45, 12, 1]);
    const marker = stroke([0, 20, 1], { tool: 'marker' });
    expect(inkLines([c, a, b, marker, dot])).toEqual([[a, b, dot], [c]]);
    expect(inkLines([])).toEqual([]);
  });
});
