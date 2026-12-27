/**
 * Avatars and the frames around them: what there is and the level that unlocks each. The UI draws
 * them by id (packages/ui/src/avatars). An id is stored in profiles, so it never changes or goes
 * away.
 */
export interface Look {
  readonly id: string;
  readonly name: string;
  /** The level that unlocks it, 1 for everyone. */
  readonly level: number;
  readonly moves: boolean;
}

const look = (id: string, name: string, level: number, moves = false): Look => ({
  id,
  name,
  level,
  moves,
});

/**
 * Together with the frames these are spread evenly from level 2 to `MAX_LEVEL`: one new thing every
 * two or three levels, never two at once. The still ones come first, the moving ones from level 42.
 * The levels are the same for everyone, so a profile has the same things on every device.
 */
export const AVATARS: readonly Look[] = [
  look('kira', 'Kira', 1),
  look('yuki', 'Yuki', 1),
  look('ren', 'Ren', 1),
  look('pip', 'Pip', 2),
  look('sora', 'Sora', 6),
  look('bolt', 'Bolt', 11),
  look('mika', 'Mika', 15),
  look('kit', 'Kit', 17),
  look('jin', 'Jin', 21),
  look('cosmo', 'Cosmo', 25),
  look('boo', 'Boo', 28),
  look('onyx', 'Onyx', 32),
  look('drake', 'Drake', 36),
  look('valor', 'Valor', 40),
  look('ember', 'Ember', 42, true),
  look('nova', 'Nova', 47, true),
  look('tide', 'Tide', 51, true),
  look('glitch', 'Glitch', 55, true),
  look('luna', 'Luna', 57, true),
  look('kage', 'Kage', 62, true),
  look('ronin', 'Ronin', 66, true),
  look('seraph', 'Seraph', 70, true),
];

export const FRAMES: readonly Look[] = [
  look('circuit', 'Circuit', 4),
  look('laurel', 'Laurel', 8),
  look('thorns', 'Thorns', 13),
  look('stardust', 'Stardust', 19),
  look('runes', 'Runes', 23),
  look('crystal', 'Crystal', 30),
  look('crown', 'Crown', 34),
  look('wings', 'Wings', 38),
  look('orbit', 'Orbit', 45, true),
  look('aurora', 'Aurora', 49, true),
  look('blossom', 'Blossom', 53, true),
  look('voltage', 'Voltage', 59, true),
  look('pulse', 'Pulse', 64, true),
  look('flames', 'Flames', 68, true),
];

/** `kept`: ids this person wore before their level unlocked them; those stay theirs. */
export const mayWear = (look: Look, level: number, kept: readonly string[] = []): boolean =>
  look.level <= level || kept.includes(look.id);

/** What the levels above `from`, up to and with `to`, unlock. */
export const looksBetween = (looks: readonly Look[], from: number, to: number): readonly Look[] =>
  looks.filter((l) => l.level > from && l.level <= to);
