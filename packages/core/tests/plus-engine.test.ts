import { describe, expect, it } from 'vitest';
import {
  FREE_LIMITS,
  limitsOf,
  needsPlus,
  PLUS_LIMITS,
  plusState,
  recordPlus,
} from '../src/index.js';

const DAY = 86_400_000;
const T = Date.parse('2026-12-25T00:00:00Z');

describe('Questline Plus', () => {
  it('is free until something is bought', () => {
    const r = recordPlus(null, false, T);
    expect(r).toBeNull();
    expect(plusState(r, T)).toEqual({ kind: 'free', lapsed: false });
    expect(limitsOf(plusState(r, T))).toBe(FREE_LIMITS);
  });

  it('keeps working for 7 days after a refund, counted from the first "gone"', () => {
    let r = recordPlus(null, true, T);
    expect(plusState(r, T).kind).toBe('plus');
    r = recordPlus(r, false, T + DAY);
    r = recordPlus(r, false, T + 5 * DAY);
    expect(plusState(r, T + 8 * DAY - 1)).toEqual({ kind: 'grace', untilUtc: T + 8 * DAY });
    expect(limitsOf(plusState(r, T + 8 * DAY - 1))).toBe(PLUS_LIMITS);
    expect(plusState(r, T + 8 * DAY)).toEqual({ kind: 'free', lapsed: true });
    // Bought again.
    expect(plusState(recordPlus(r, true, T + 9 * DAY), T + 9 * DAY).kind).toBe('plus');
  });

  it('lasts for good without asking the store again', () => {
    expect(plusState(recordPlus(null, true, T), T + 900 * DAY)).toEqual({ kind: 'plus' });
  });

  it('refuses the sixth project, and the next one of someone already over', () => {
    expect(needsPlus(FREE_LIMITS, 'projects', 4)).toBeNull();
    expect(needsPlus(FREE_LIMITS, 'projects', 5)).toEqual({
      kind: 'plus_needed',
      what: 'projects',
      limit: 5,
    });
    expect(needsPlus(FREE_LIMITS, 'projects', 8)).not.toBeNull();
    expect(needsPlus(PLUS_LIMITS, 'projects', 800)).toBeNull();
  });

  it('counts files by their size, and never offers Plus to someone who has it', () => {
    const free = FREE_LIMITS.fileBytes;
    expect(needsPlus(FREE_LIMITS, 'fileBytes', free - 10, 10)).toBeNull();
    expect(needsPlus(FREE_LIMITS, 'fileBytes', free - 10, 11)).toMatchObject({ limit: free });
    expect(needsPlus(PLUS_LIMITS, 'fileBytes', PLUS_LIMITS.fileBytes, 1)).toBeNull();
  });
});
