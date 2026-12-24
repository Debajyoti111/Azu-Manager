import { useSyncExternalStore } from 'react';

/** Whether a pen has touched the screen since the app started: only then is it known to exist. */
let seen = false;
const watchers = new Set<() => void>();

if (typeof document !== 'undefined')
  document.addEventListener(
    'pointerdown',
    function look(e) {
      if (e.pointerType !== 'pen') return;
      seen = true;
      document.removeEventListener('pointerdown', look, true);
      for (const w of watchers) w();
    },
    true,
  );

export const penSeen = (): boolean => seen;

export function usePenSeen(): boolean {
  return useSyncExternalStore((w) => {
    watchers.add(w);
    return () => watchers.delete(w);
  }, penSeen);
}
