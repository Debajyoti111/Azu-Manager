import { useEffect, useRef, useState } from 'react';

interface Reward {
  readonly text: string;
  readonly badge: string;
}

/**
 * The one big reward moment, for a Daily Sweep and a level-up (§11.2). It never takes input and
 * leaves by itself; under prefers-reduced-motion it only fades. The text is announced either way.
 */
export function useCelebration(
  level: number | null,
  swept: boolean | null,
): { readonly reward: Reward | null } {
  const prev = useRef<{ level: number | null; swept: boolean | null }>({ level, swept });
  const [reward, setReward] = useState<Reward | null>(null);

  useEffect(() => {
    const before = prev.current;
    prev.current = { level, swept };
    // Only changes seen while the screen is open count, never the first load.
    if (before.level !== null && level !== null && level > before.level)
      setReward({ text: `Level ${String(level)}!`, badge: String(level) });
    else if (before.swept === false && swept === true)
      setReward({ text: 'Daily sweep! Everything is done.', badge: '✓' });
    else return;
    const t = setTimeout(() => {
      setReward(null);
    }, 2500);
    return () => {
      clearTimeout(t);
    };
  }, [level, swept]);

  return { reward };
}

const CONFETTI = Array.from({ length: 24 }, (_, i) => ({
  left: `${String((i * 41) % 100)}%`,
  animationDelay: `${String((i % 6) * 90)}ms`,
}));

export function Celebration({ reward }: { readonly reward: Reward | null }) {
  return (
    <div role="status" aria-live="polite">
      {reward && (
        <div className="azu-reward">
          {CONFETTI.map((style, i) => (
            <span key={i} className="azu-confetti" style={style} aria-hidden="true" />
          ))}
          <span className="azu-reward-badge" aria-hidden="true">
            {reward.badge}
          </span>
          <p className="azu-reward-text">{reward.text}</p>
        </div>
      )}
    </div>
  );
}
