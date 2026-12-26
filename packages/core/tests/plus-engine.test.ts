import { describe, expect, it } from 'vitest';
import {
  atLevel,
  AVATARS,
  FRAMES,
  FREE_LIMITS,
  LAST_LOOK_LEVEL,
  limitsOf,
  looksBetween,
  mayWear,
  needsPlus,
  PLUS_LIMITS,
  plusState,
  recordPlus,
  REWARD_LEVELS,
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

  it('refuses the third project, and the next one of someone already over', () => {
    expect(needsPlus(FREE_LIMITS, 'projects', 1)).toBeNull();
    expect(needsPlus(FREE_LIMITS, 'projects', 2)).toEqual({
      kind: 'plus_needed',
      what: 'projects',
      limit: 2,
    });
    expect(needsPlus(FREE_LIMITS, 'projects', 8)).not.toBeNull();
    expect(needsPlus(PLUS_LIMITS, 'projects', 800)).toBeNull();
  });

  it.each([
    [1, 2, 1],
    [9, 2, 1],
    [10, 3, 2],
    [20, 4, 3],
    [30, 5, 4],
    [100, 5, 4],
  ])('has room at level %i for %i projects and %i diaries', (level, projects, diaries) => {
    expect(atLevel(FREE_LIMITS, level)).toMatchObject({ projects, diaries, profiles: 1 });
    expect(atLevel(PLUS_LIMITS, level).projects).toBe(Infinity);
  });

  it('counts files by their size, and never offers Plus to someone who has it', () => {
    const free = FREE_LIMITS.fileBytes;
    expect(needsPlus(FREE_LIMITS, 'fileBytes', free - 10, 10)).toBeNull();
    expect(needsPlus(FREE_LIMITS, 'fileBytes', free - 10, 11)).toMatchObject({ limit: free });
    expect(needsPlus(PLUS_LIMITS, 'fileBytes', PLUS_LIMITS.fileBytes, 1)).toBeNull();
  });
});

describe('avatars and frames', () => {
  const all = [...AVATARS, ...FRAMES];
  const earned = all.flatMap((l) => (l.level !== null && l.level > 1 ? [l.level] : []));

  it('starts with three avatars and no frame', () => {
    const open = all.filter((l) => mayWear(l, 1, FREE_LIMITS));
    expect(open.map((l) => l.id)).toEqual(['kira', 'yuki', 'ren']);
  });

  it('unlocks one thing at a time, at uneven gaps, until level 50', () => {
    const levels = [...earned].sort((a, b) => a - b);
    expect(levels.at(-1)).toBe(LAST_LOOK_LEVEL);
    const before = levels.filter((l) => l < LAST_LOOK_LEVEL);
    expect(new Set(before).size).toBe(before.length);
    const gaps = before.slice(1).map((l, i) => l - (before[i] ?? 0));
    expect(new Set(gaps).size).toBeGreaterThan(3);
    for (const l of REWARD_LEVELS) expect(earned).not.toContain(l);
  });

  it('gives one animated avatar and one animated frame, both at level 50', () => {
    for (const looks of [AVATARS, FRAMES])
      expect(looks.filter((l) => l.moves && l.level !== null).map((l) => l.level)).toEqual([50]);
    expect(looksBetween(all, 49, 50).map((l) => l.id)).toEqual(['ember', 'orbit']);
  });

  it('opens everything with Plus at any level, and Plus alone has its own', () => {
    expect(all.every((l) => mayWear(l, 1, PLUS_LIMITS))).toBe(true);
    const never = all.filter((l) => !mayWear(l, 100, FREE_LIMITS));
    expect(never).toHaveLength(10);
    expect(never.every((l) => l.moves)).toBe(true);
  });

  it('has an id once', () => {
    expect(new Set(all.map((l) => l.id)).size).toBe(all.length);
  });
});
