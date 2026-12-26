import { LAST_LOOK_LEVEL, MAX_LEVEL, REWARD_LEVELS, type StatsView } from '@azu/core';

/** A name for every stretch of the road. They are for everyone, on every version of the app. */
export const RANKS = [
  { level: 1, name: 'Wanderer' },
  { level: REWARD_LEVELS[0], name: 'Pathfinder' },
  { level: REWARD_LEVELS[1], name: 'Trailblazer' },
  { level: REWARD_LEVELS[2], name: 'Questmaster' },
  { level: LAST_LOOK_LEVEL, name: 'Champion' },
  { level: MAX_LEVEL, name: 'Legend' },
] as const;

/** 0 for the first rank, 5 for the last. */
export const rankAt = (level: number): number =>
  RANKS.reduce((at, r, i) => (level >= r.level ? i : at), 0);

export const rankName = (level: number): string => RANKS[rankAt(level)]?.name ?? '';

/** How much of the current level is done, 0 to 1; full at the highest level. */
export const levelShare = (s: StatsView): number =>
  s.xpForNextLevel === null ? 1 : s.xpIntoLevel / s.xpForNextLevel;
