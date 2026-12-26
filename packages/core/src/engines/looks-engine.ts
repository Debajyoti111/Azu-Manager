import type { PlanLimits } from './plus-engine.js';

/**
 * Avatars and the frames around them: what there is and what each takes. The UI draws them by id
 * (packages/ui/src/avatars). An id is stored in profiles, so it never changes or goes away.
 */
export interface Look {
  readonly id: string;
  readonly name: string;
  /** The level that unlocks it, 1 for everyone; null comes with Plus alone. Plus has them all. */
  readonly level: number | null;
  readonly moves: boolean;
}

const look = (id: string, name: string, level: number | null, moves = false): Look => ({
  id,
  name,
  level,
  moves,
});

/**
 * The gaps are uneven on purpose, so that the next one comes as a surprise. They are fixed rather
 * than random so that a profile has the same things on every device. No level of `REWARD_LEVELS`
 * is in here: those have a reward already.
 */
export const AVATARS: readonly Look[] = [
  look('kira', 'Kira', 1),
  look('yuki', 'Yuki', 1),
  look('ren', 'Ren', 1),
  look('pip', 'Pip', 2),
  look('sora', 'Sora', 5),
  look('bolt', 'Bolt', 8),
  look('mika', 'Mika', 13),
  look('kit', 'Kit', 17),
  look('jin', 'Jin', 22),
  look('cosmo', 'Cosmo', 26),
  look('boo', 'Boo', 31),
  look('onyx', 'Onyx', 35),
  look('drake', 'Drake', 41),
  look('valor', 'Valor', 46),
  look('ember', 'Ember', 50, true),
  look('ronin', 'Ronin', null, true),
  look('seraph', 'Seraph', null, true),
  look('nova', 'Nova', null, true),
  look('tide', 'Tide', null, true),
  look('glitch', 'Glitch', null, true),
  look('luna', 'Luna', null, true),
  look('kage', 'Kage', null, true),
];

export const FRAMES: readonly Look[] = [
  look('circuit', 'Circuit', 3),
  look('laurel', 'Laurel', 7),
  look('thorns', 'Thorns', 11),
  look('stardust', 'Stardust', 19),
  look('runes', 'Runes', 24),
  look('crystal', 'Crystal', 33),
  look('crown', 'Crown', 38),
  look('wings', 'Wings', 45),
  look('orbit', 'Orbit', 50, true),
  look('aurora', 'Aurora', null, true),
  look('flames', 'Flames', null, true),
  look('voltage', 'Voltage', null, true),
  look('blossom', 'Blossom', null, true),
  look('pulse', 'Pulse', null, true),
];

/** The level with the last avatar and frame to earn. */
export const LAST_LOOK_LEVEL = 50;

export const mayWear = (
  look: Look,
  level: number,
  { allLooks }: Pick<PlanLimits, 'allLooks'>,
): boolean => allLooks || (look.level !== null && look.level <= level);

/** What the levels above `from`, up to and with `to`, unlock. */
export const looksBetween = (looks: readonly Look[], from: number, to: number): readonly Look[] =>
  looks.filter((l) => l.level !== null && l.level > from && l.level <= to);
