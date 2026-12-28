import type { PrefsPort } from '@azu/app-shell';
import type { WorldGuard } from '@azu/ui';

const KEY = 'azu.world.failed';
/** Leaving the app in the middle of the opening looks the same as a crash, so one is no proof. */
const LIMIT = 2;

/**
 * Counts the starts that ended while 3D was being tried. After two in a row the app does without
 * it, so a broken graphics driver can never keep anyone out of their tasks.
 */
export function worldGuard(prefs: PrefsPort): WorldGuard {
  const failed = () => Number(prefs.get(KEY)) || 0;
  return {
    allowed: () => failed() < LIMIT,
    trying: () => {
      prefs.set(KEY, String(failed() + 1));
    },
    worked: () => {
      prefs.set(KEY, '0');
    },
  };
}
