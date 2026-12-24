import { describe, expect, it } from 'vitest';
import {
  FREE_LIMITS,
  limitsOf,
  needsPlus,
  PLUS_LIMITS,
  plusState,
  recordPlus,
  type PlusOwned,
} from '../src/index.js';

const DAY = 86_400_000;
const T = Date.parse('2026-12-25T00:00:00Z');
const monthly: PlusOwned = { lifetime: false, subscription: { renews: true } };
const lifetime: PlusOwned = { lifetime: true, subscription: null };

describe('Questline Plus', () => {
  it('is free until something is bought', () => {
    const r = recordPlus(null, null, T);
    expect(r).toBeNull();
    expect(plusState(r, T)).toEqual({ kind: 'free', lapsed: false });
    expect(limitsOf(plusState(r, T))).toBe(FREE_LIMITS);
  });

  it('keeps working for 7 days after it ends, counted from the first "gone"', () => {
    let r = recordPlus(null, monthly, T);
    expect(plusState(r, T).kind).toBe('plus');
    r = recordPlus(r, null, T + DAY);
    r = recordPlus(r, null, T + 5 * DAY);
    expect(plusState(r, T + 8 * DAY - 1)).toEqual({ kind: 'grace', untilUtc: T + 8 * DAY });
    expect(limitsOf(plusState(r, T + 8 * DAY - 1))).toBe(PLUS_LIMITS);
    expect(plusState(r, T + 8 * DAY)).toEqual({ kind: 'free', lapsed: true });
    // Bought again.
    expect(plusState(recordPlus(r, monthly, T + 9 * DAY), T + 9 * DAY).kind).toBe('plus');
  });

  it('trusts lifetime offline for good and a subscription for 30 days', () => {
    expect(plusState(recordPlus(null, lifetime, T), T + 900 * DAY).kind).toBe('plus');
    const sub = recordPlus(null, monthly, T);
    expect(plusState(sub, T + 30 * DAY).kind).toBe('plus');
    expect(plusState(sub, T + 31 * DAY).kind).toBe('free');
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
