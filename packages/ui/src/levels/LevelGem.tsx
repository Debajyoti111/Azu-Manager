import { rankAt } from './ranks.js';

/**
 * The level in its gem, which gains a part with every rank. Plain strokes and fills only: live
 * gradients crashed Android's software renderer.
 */
export function LevelGem({ level, locked = false }: { level: number; locked?: boolean }) {
  const rank = rankAt(level);
  return (
    <span
      className={`azu-gem is-rank-${String(rank)}${locked ? ' is-locked' : ''}`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 120 120">
        {rank >= 2 && (
          <path className="azu-gem-wing" d="M17 34L4 46v28l13 12M103 34l13 12v28l-13 12" />
        )}
        <path className="azu-gem-body" d="M60 10l43 25v50L60 110 17 85V35z" />
        {rank >= 1 && (
          <path className="azu-gem-inner" d="M60 21l33.500 19.500v39L60 99 26.500 79.500v-39z" />
        )}
        {rank >= 4 && (
          <path className="azu-gem-star" d="M60 98l5 9 10 2-7 7 2 4H50l2-4-7-7 10-2z" />
        )}
        {rank >= 3 && <path className="azu-gem-crown" d="M42 13l4-12 9 7 5-8 5 8 9-7 4 12z" />}
      </svg>
      <strong>{level}</strong>
    </span>
  );
}
