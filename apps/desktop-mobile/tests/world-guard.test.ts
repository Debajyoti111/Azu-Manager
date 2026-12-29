import { describe, expect, it } from 'vitest';
import { worldGuard } from '../src/adapters/world-guard.js';

const store = () => {
  const kept = new Map<string, string>();
  return {
    get: (k: string) => kept.get(k) ?? null,
    set: (k: string, v: string) => {
      kept.set(k, v);
    },
  };
};

describe('worldGuard', () => {
  it('gives 3D up after two starts in a row that never got through it', () => {
    const prefs = store();
    worldGuard(prefs).trying();
    expect(worldGuard(prefs).allowed()).toBe(true);
    worldGuard(prefs).trying();
    expect(worldGuard(prefs).allowed()).toBe(false);
  });

  it('forgets one bad start as soon as 3D works', () => {
    const prefs = store();
    worldGuard(prefs).trying();
    const next = worldGuard(prefs);
    next.trying();
    next.worked();
    worldGuard(prefs).trying();
    expect(worldGuard(prefs).allowed()).toBe(true);
  });
});
