import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Icon } from './Icon.js';

export interface Reward {
  readonly kind: 'level' | 'sweep' | 'plus';
  readonly title: string;
  readonly text: string;
  readonly level: number;
}

const SHOW_MS = 2600;

/**
 * The one big reward moment, for a Daily Sweep and a level-up (§11.2). It never takes input and
 * leaves by itself; under prefers-reduced-motion it only fades. The text is announced either way.
 */
export function useCelebration(level: number | null, swept: boolean | null): Reward | null {
  const prev = useRef<{ level: number | null; swept: boolean | null }>({ level, swept });
  const [reward, setReward] = useState<Reward | null>(null);

  useEffect(() => {
    const before = prev.current;
    prev.current = { level, swept };
    // Only changes seen while the app is open count, never the first load.
    if (before.level !== null && level !== null && level > before.level)
      setReward({
        kind: 'level',
        title: `Level ${String(level)}`,
        text: 'You earned it, one quest at a time.',
        level,
      });
    else if (before.swept === false && swept === true)
      setReward({
        kind: 'sweep',
        title: 'Daily sweep!',
        text: 'Everything is done.',
        level: level ?? 0,
      });
  }, [level, swept]);

  useEffect(() => {
    if (!reward) return;
    const t = setTimeout(() => {
      setReward(null);
    }, SHOW_MS);
    return () => {
      clearTimeout(t);
    };
  }, [reward]);

  return reward;
}

const PIECES = 30;
/** Pieces fly out in a ring and stop outside the middle, so they never cover the words. */
const CONFETTI = Array.from({ length: PIECES }, (_, i) => {
  const angle = (i / PIECES) * 2 * Math.PI + (i % 3) * 0.09;
  const reach = 54 + ((i * 17) % 26);
  return {
    '--x': `${(Math.cos(angle) * reach).toFixed(1)}vmin`,
    '--y': `${(Math.sin(angle) * reach * 1.25).toFixed(1)}vmin`,
    '--turn': `${String(200 + ((i * 83) % 420))}deg`,
    animationDelay: `${String((i % 5) * 35)}ms`,
  } as CSSProperties;
});

export function Celebration({ reward }: { readonly reward: Reward | null }) {
  return (
    <div role="status" aria-live="polite">
      {reward && (
        <div className={`azu-reward is-${reward.kind}`}>
          <span className="azu-reward-rays" aria-hidden="true" />
          {CONFETTI.map((style, i) => (
            <span key={i} className="azu-confetti" style={style} aria-hidden="true" />
          ))}
          <span className="azu-reward-badge" aria-hidden="true">
            {reward.kind === 'level' ? (
              <>
                <svg viewBox="0 0 100 112">
                  <path d="M50 3l46 26.5v53L50 109 4 82.5v-53z" />
                </svg>
                <span>{reward.level}</span>
              </>
            ) : (
              <Icon name="star" />
            )}
          </span>
          <p className="azu-reward-title">{reward.title}</p>
          <p className="azu-reward-text">{reward.text}</p>
        </div>
      )}
    </div>
  );
}
