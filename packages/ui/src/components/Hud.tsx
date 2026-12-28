import { useMemo } from 'react';
import { AVATARS, FRAMES, looksBetween } from '@azu/core';
import { useApp, useData } from '../context.js';
import { useXpFloat } from '../effects.js';
import { useNav } from '../navigation.js';
import { Celebration, useCelebration, type Standing } from './Celebration.js';

/**
 * Rewards, shown above whatever screen earned them: XP flying from a check to the level, a
 * level-up, the day's goal and the Daily Sweep. Always about the real today, so an all-done past
 * day is no win.
 */
export function Hud() {
  const nav = useNav();
  const { api } = useApp();
  const data = useData((a) => a.today(), 'hud');
  const ready = data.state === 'ready' ? data.data : null;
  useXpFloat(ready ? ready.stats.totalXp : null);
  const now = useMemo((): Standing | null => {
    if (!ready) return null;
    const { view, stats, today } = ready;
    const open = view.timed.length + view.anytime.length + view.overdue.length;
    return {
      level: stats.level,
      xpToday: stats.xpToday,
      done: view.done.length,
      swept: view.done.length > 0 && open === 0,
      today,
    };
  }, [ready]);
  const reward = useCelebration(
    now,
    (from, to) => looksBetween([...AVATARS, ...FRAMES], from, to).length > 0,
    (level) => api.reachLevel(level),
    (from, to, also) => {
      nav.open({ kind: 'unlock', from, to, also });
    },
  );
  return <Celebration reward={reward} />;
}
