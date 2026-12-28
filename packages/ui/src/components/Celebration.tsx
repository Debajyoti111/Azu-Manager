import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { XP, type CivilDate } from '@azu/core';
import { motionAllowed, useCountUp } from '../effects.js';
import { buzz } from '../haptics.js';
import { LevelGem } from '../levels/LevelGem.js';
import { rankAt, rankName } from '../levels/ranks.js';
import { Flight } from '../motion/Flight.js';
import { Burst } from './Burst.js';
import { Icon } from './Icon.js';

export interface Reward {
  readonly kind: 'level' | 'goal' | 'sweep';
  readonly title: string;
  readonly text: string;
  readonly level: number;
  /** What else the same check-off earned. */
  readonly also?: readonly string[];
}

/** What the rewards are watched on; null until it is known. */
export interface Standing {
  readonly level: number;
  readonly xpToday: number;
  readonly done: number;
  readonly swept: boolean;
  readonly today: CivilDate;
}

const SHOW_MS = 3000;
const BUZZ = [20, 50, 30, 50, 70] as const;

/**
 * The reward moments of a check-off: a Daily Sweep, the day's XP goal and a level-up (§11.2).
 * One at a time, the biggest, with the others named in it. A level that unlocks something goes to
 * `onUnlock` instead, which has a screen of its own. This one never takes input and leaves by itself;
 * under prefers-reduced-motion it only fades. The text is announced either way.
 */
export function useCelebration(
  now: Standing | null,
  /** Whether these levels unlock more than a new number; a new rank always counts. */
  unlocks: (from: number, to: number) => boolean,
  /** Notes a level as reached; false when it was reached before, so nothing plays twice. */
  reach: (level: number) => boolean,
  onUnlock: (from: number, to: number, also: readonly string[]) => void,
): Reward | null {
  const prev = useRef(now);
  const big = useRef({ unlocks, reach, onUnlock });
  const sweptOn = useRef<CivilDate | null>(null);
  const [reward, setReward] = useState<Reward | null>(null);
  useEffect(() => {
    big.current = { unlocks, reach, onUnlock };
  }, [unlocks, reach, onUnlock]);

  useEffect(() => {
    const before = prev.current;
    prev.current = now;
    const isNew = now !== null && big.current.reach(now.level);
    // Only changes seen while the app is open count, never the first load.
    if (!before || !now) return;
    // Once a day, and only for finishing: deleting the last open task is no win.
    const sweep =
      !before.swept && now.swept && now.done > before.done && sweptOn.current !== now.today;
    if (sweep) sweptOn.current = now.today;
    const goal =
      before.today === now.today && before.xpToday < XP.dailyCap && now.xpToday >= XP.dailyCap;
    const extras = [...(goal ? ['Daily goal'] : []), ...(sweep ? ['Daily sweep'] : [])];
    const { level } = now;
    if (
      isNew &&
      level > before.level &&
      (rankAt(level) > rankAt(before.level) || big.current.unlocks(before.level, level))
    ) {
      big.current.onUnlock(before.level, level, extras);
      return;
    }
    if (isNew && level > before.level)
      setReward({
        kind: 'level',
        title: 'Level up!',
        text: `${rankName(level)}, level ${String(level)}`,
        level,
        also: extras,
      });
    else if (goal)
      setReward({
        kind: 'goal',
        title: 'Daily goal!',
        text: `${String(XP.dailyCap)} XP. That’s the most you can get in a day.`,
        level,
        also: sweep ? ['Daily sweep'] : [],
      });
    else if (sweep)
      setReward({
        kind: 'sweep',
        title: 'Daily sweep!',
        text: 'Nothing left today.',
        level,
      });
    else return;
    buzz(BUZZ);
  }, [now]);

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

/** Rings of light running outwards from the middle. */
export function Shockwaves() {
  return (
    <span className="azu-waves" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span key={i} style={{ '--i': i } as CSSProperties} />
      ))}
    </span>
  );
}

export function Also({ items }: { readonly items: readonly string[] }) {
  return items.length === 0 ? null : (
    <p className="azu-reward-also">
      {items.map((i) => (
        <span key={i}>
          <Icon name="check" />
          {i}
        </span>
      ))}
    </p>
  );
}

export function Celebration({ reward }: { readonly reward: Reward | null }) {
  return (
    <div role="status" aria-live="polite">
      {reward && (
        <div className={`azu-reward is-${reward.kind}`}>
          {reward.kind === 'level' && <Flight kind="level" />}
          <span className="azu-reward-rays" aria-hidden="true" />
          <Shockwaves />
          <Burst rounds={1} />
          <span className="azu-reward-badge" aria-hidden="true">
            {reward.kind === 'level' ? (
              <>
                <LevelGem level={reward.level} />
                <span className="azu-reward-was">{reward.level - 1}</span>
              </>
            ) : reward.kind === 'goal' ? (
              <GoalRing />
            ) : (
              <Icon name="star" />
            )}
          </span>
          <p className="azu-reward-title">{reward.title}</p>
          <p className="azu-reward-text">{reward.text}</p>
          <Also items={reward.also ?? []} />
        </div>
      )}
    </div>
  );
}

/** The day's ring closing while its XP runs up. */
function GoalRing() {
  const [target, setTarget] = useState(motionAllowed() ? 0 : XP.dailyCap);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setTarget(XP.dailyCap);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);
  const shown = useCountUp(target, 900);
  return (
    <span className="azu-goal-ring">
      <svg viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="44" />
        <circle className="is-lit" cx="50" cy="50" r="44" pathLength="1" />
      </svg>
      <strong>{shown}</strong>
      <small>XP</small>
    </span>
  );
}
