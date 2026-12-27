import { describe, expect, it } from 'vitest';
import {
  addDays,
  computeStreak,
  countedXp,
  dailySweepXp,
  daysToLevel,
  habitStrength,
  levelFor,
  levelProgress,
  MAX_LEVEL,
  meanProgress,
  occurrenceXp,
  onceTaskXp,
  revokesSubtaskXpOnDelete,
  subtaskXp,
  taskProgress,
  XP,
  xpForLevel,
  type CivilDate,
  type DaySummary,
} from '../src/index.js';
import { d } from './helpers.js';

describe('XP rules and caps', () => {
  it('awards one-off tasks by effort, capped at 80', () => {
    expect(onceTaskXp(null)).toBe(20);
    expect(onceTaskXp(3)).toBe(30);
    expect(onceTaskXp(8)).toBe(80);
  });
  it('gives habit XP only for the day being lived (no back-fill XP)', () => {
    const today = d('2026-12-09');
    expect(occurrenceXp(today, today, today)).toBe(15);
    // 01:00 with dayStartsAt 03:00: effective today is the 8th, calendar today the 9th.
    expect(occurrenceXp(d('2026-12-08'), d('2026-12-08'), today)).toBe(15);
    expect(occurrenceXp(d('2026-12-08'), today, today)).toBe(0);
    expect(occurrenceXp(d('2026-12-01'), today, today)).toBe(0);
  });
  it('caps subtask XP at 25 per task', () => {
    let total = 0;
    for (let i = 0; i < 200; i++) total += subtaskXp(total);
    expect(total).toBe(25);
    expect(subtaskXp(23)).toBe(2);
  });
  it('revokes subtask XP when the task is deleted within 24 hours', () => {
    expect(revokesSubtaskXpOnDelete(0, 3_600_000)).toBe(true);
    expect(revokesSubtaskXpOnDelete(0, 86_400_000)).toBe(false);
  });
  it('needs at least two due habits for the Daily Sweep', () => {
    expect(dailySweepXp(0, 0)).toBe(0);
    expect(dailySweepXp(1, 1)).toBe(0);
    expect(dailySweepXp(2, 1)).toBe(0);
    expect(dailySweepXp(2, 2)).toBe(30);
  });
  it('counts 100 XP of a day at most, and leaves the days before the cap as they were', () => {
    expect(countedXp(XP.dailyCapFrom, 99)).toBe(99);
    expect(countedXp(XP.dailyCapFrom, 240)).toBe(100);
    expect(countedXp(d('2026-12-26'), 240)).toBe(240);
  });
  it('reaches the highest level in 90 full days, and in five months of two habits a day', () => {
    expect([10, 20, 30, 50, 70].map((l) => daysToLevel(0, l))).toEqual([5, 13, 25, 54, 90]);
    expect(xpForLevel(MAX_LEVEL) / (2 * XP.occurrence + XP.dailySweep)).toBe(150);
    expect(daysToLevel(XP.dailyCap * 20, 30)).toBe(5);
    expect(daysToLevel(XP.dailyCap * 60, 30)).toBe(0);
  });
  it('makes every level cost at least as much as the one before, and stops at 70', () => {
    let last = 0;
    for (let l = 2; l <= MAX_LEVEL; l++) {
      const cost = xpForLevel(l) - xpForLevel(l - 1);
      // Rounding to whole XP may take one off.
      expect(cost).toBeGreaterThanOrEqual(last - 1);
      expect(levelFor(xpForLevel(l))).toBe(l);
      expect(levelFor(xpForLevel(l) - 1)).toBe(l - 1);
      last = cost;
    }
    expect(levelProgress(9_999_999)).toMatchObject({ level: 70, xpForNextLevel: null });
  });
  it('takes no level away from anyone who used the earlier curve', () => {
    for (let xp = 0; xp < 60_000; xp += 37)
      expect(levelFor(xp)).toBeGreaterThanOrEqual(
        Math.min(MAX_LEVEL, Math.floor(Math.sqrt(xp / 100)) + 1),
      );
    // Betas 16 to 18: the XP at which each level started, up to a highest level of 100.
    const steepness = Math.log(45 / 7) / Math.log(29 / 9);
    for (let l = 2; l <= 100; l++)
      expect(levelFor(Math.round(700 * ((l - 1) / 9) ** steepness))).toBeGreaterThanOrEqual(
        Math.min(MAX_LEVEL, l),
      );
  });
  it('measures the way through a level', () => {
    expect(levelProgress(0)).toEqual({ level: 1, xpIntoLevel: 0, xpForNextLevel: xpForLevel(2) });
    expect(levelProgress(xpForLevel(7) + 5)).toMatchObject({ level: 7, xpIntoLevel: 5 });
  });
  it('computes plain mean progress', () => {
    expect(taskProgress(4, 1, false)).toBe(0.25);
    expect(taskProgress(0, 0, true)).toBe(1);
    expect(taskProgress(0, 0, false)).toBe(0);
    expect(meanProgress([1, 0, 0.5])).toBe(0.5);
    expect(meanProgress([])).toBe(0);
  });
});

/** Builds summaries from a compact string: one char per day starting at `start`.
 *  'x' done, '.' missed (1 due, 0 done), '-' nothing due, 's' all skipped. */
function days(start: CivilDate, pattern: string): DaySummary[] {
  return [...pattern].map((c, i) => {
    const date = addDays(start, i);
    switch (c) {
      case 'x':
        return { date, completed: 1, due: 1, habitsDue: 1, habitsDone: 1, skipped: 0 };
      case '.':
        return { date, completed: 0, due: 1, habitsDue: 1, habitsDone: 0, skipped: 0 };
      case 's':
        return { date, completed: 0, due: 1, habitsDue: 1, habitsDone: 0, skipped: 1 };
      default:
        return { date, completed: 0, due: 0, habitsDue: 0, habitsDone: 0, skipped: 0 };
    }
  });
}

describe('streaks', () => {
  const mon = d('2026-11-02'); // a Monday
  const end = (n: number): CivilDate => addDays(mon, n - 1);

  it('counts consecutive days and resets on a miss without freezes', () => {
    expect(computeStreak(days(mon, 'xxx'), end(3)).current).toBe(3);
    expect(computeStreak(days(mon, 'xx.x'), end(4))).toMatchObject({ current: 1, best: 2 });
  });
  it('does not break on rest days with nothing due', () => {
    expect(computeStreak(days(mon, 'xx--x'), end(5)).current).toBe(3);
  });
  it('does not break on today while it is still in progress', () => {
    expect(computeStreak(days(mon, 'xx.'), end(3)).current).toBe(2);
  });
  it('tolerates up to two fully skipped days a week', () => {
    expect(computeStreak(days(mon, 'xsxsx'), end(5)).current).toBe(3);
    expect(computeStreak(days(mon, 'xsxsxsx'), end(7)).current).toBe(1); // third skip in a week breaks
    // The allowance resets on the first day of the week (Monday by default).
    expect(computeStreak(days(mon, 'xxxxxss' + 'sx'), end(9)).current).toBe(6);
  });
  it('earns a freeze per 7-day streak (max 2) and spends it on a missed day', () => {
    const r = computeStreak(days(mon, 'xxxxxxx.x'), end(9));
    expect(r).toMatchObject({ current: 8, freezesUsed: 1, freezesAvailable: 0 });
    const many = computeStreak(days(mon, 'x'.repeat(28)), end(28));
    expect(many.freezesAvailable).toBe(2);
    const twoMisses = computeStreak(days(mon, 'x'.repeat(28) + '..x'), end(31));
    expect(twoMisses).toMatchObject({ current: 29, freezesUsed: 2, freezesAvailable: 0 });
  });
  it('counts a completed one-off task as an active day, and strict mode needs all habits', () => {
    const s: DaySummary[] = [
      { date: mon, completed: 1, due: 3, habitsDue: 2, habitsDone: 0, skipped: 0 },
    ];
    expect(computeStreak(s, mon).current).toBe(1);
    expect(computeStreak(s, mon, { strict: true }).current).toBe(0);
  });
});

describe('habit strength', () => {
  it('rises with done days and drops gently after a miss', () => {
    const strong = habitStrength(Array<'done'>(30).fill('done'));
    expect(strong).toBeGreaterThan(95);
    const afterMiss = habitStrength([...Array<'done'>(30).fill('done'), 'missed']);
    expect(afterMiss).toBeLessThan(strong);
    expect(afterMiss).toBeGreaterThan(80);
    expect(habitStrength(['done', 'skipped', 'skipped'])).toBe(habitStrength(['done']));
  });
});
