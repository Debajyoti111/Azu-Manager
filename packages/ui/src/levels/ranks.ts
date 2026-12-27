import { MAX_LEVEL, type StatsView } from '@azu/core';

/** A name for every stretch of the road. */
export const RANKS = [
  { level: 1, name: 'Wanderer' },
  { level: 10, name: 'Pathfinder' },
  { level: 20, name: 'Trailblazer' },
  { level: 30, name: 'Questmaster' },
  { level: 50, name: 'Champion' },
  { level: MAX_LEVEL, name: 'Legend' },
] as const;

/** 0 for the first rank, 5 for the last. */
export const rankAt = (level: number): number =>
  RANKS.reduce((at, r, i) => (level >= r.level ? i : at), 0);

export const rankName = (level: number): string => RANKS[rankAt(level)]?.name ?? '';

/** How much of the current level is done, 0 to 1; full at the highest level. */
export const levelShare = (s: StatsView): number =>
  s.xpForNextLevel === null ? 1 : s.xpIntoLevel / s.xpForNextLevel;
