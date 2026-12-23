import { useData } from '../context.js';
import { useXpFloat } from '../effects.js';
import { Celebration, useCelebration } from './Celebration.js';

/**
 * Rewards, shown above whatever screen earned them: XP rising from a check, a level-up, and the
 * Daily Sweep. Always about the real today, so an all-done past day is no win.
 */
export function Hud() {
  const data = useData((a) => a.today(), 'hud');
  const ready = data.state === 'ready' ? data.data : null;
  const open = ready
    ? ready.view.timed.length + ready.view.anytime.length + ready.view.overdue.length
    : 0;
  useXpFloat(ready ? ready.stats.totalXp : null);
  const reward = useCelebration(
    ready ? ready.stats.level : null,
    ready ? ready.view.done.length > 0 && open === 0 : null,
  );
  return <Celebration reward={reward} />;
}
