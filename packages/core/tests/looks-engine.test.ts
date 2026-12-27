import { describe, expect, it } from 'vitest';
import { AVATARS, FRAMES, looksBetween, MAX_LEVEL, mayWear } from '../src/index.js';

describe('avatars and frames', () => {
  const all = [...AVATARS, ...FRAMES];
  const earned = all.filter((l) => l.level > 1).sort((a, b) => a.level - b.level);

  it('starts with three avatars and no frame', () => {
    const open = all.filter((l) => mayWear(l, 1));
    expect(open.map((l) => l.id)).toEqual(['kira', 'yuki', 'ren']);
  });

  it('unlocks one thing every two or three levels, up to the highest level', () => {
    const levels = earned.map((l) => l.level);
    expect(levels[0]).toBe(2);
    expect(levels.at(-1)).toBe(MAX_LEVEL);
    const gaps = levels.slice(1).map((l, i) => l - (levels[i] ?? 0));
    expect(new Set(gaps)).toEqual(new Set([2, 3]));
    expect(all.every((l) => mayWear(l, MAX_LEVEL))).toBe(true);
  });

  it('unlocks everything still before anything that moves', () => {
    const moves = earned.map((l) => l.moves);
    expect(moves.indexOf(true)).toBe(moves.lastIndexOf(false) + 1);
    expect(moves.filter(Boolean)).toHaveLength(14);
  });

  it('leaves people what they wore before', () => {
    const [seraph] = looksBetween(all, MAX_LEVEL - 1, MAX_LEVEL);
    if (!seraph) throw new Error('nothing at the highest level');
    expect(mayWear(seraph, 1)).toBe(false);
    expect(mayWear(seraph, 1, [seraph.id])).toBe(true);
  });

  it('has an id once', () => {
    expect(new Set(all.map((l) => l.id)).size).toBe(all.length);
  });
});
