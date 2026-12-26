import { useEffect, useState } from 'react';
import {
  atLevel,
  AVATARS,
  FRAMES,
  FREE_LIMITS,
  looksBetween,
  PLUS_DISCOUNT,
  rewardsAt,
  type Look,
  type PlanLimits,
} from '@azu/core';
import type { IconName } from '../components/Icon.js';
import { useApp, useData } from '../context.js';
import { useLimits, usePlus } from '../plus/use-plus.js';

export interface Unlock {
  readonly icon: IconName;
  readonly title: string;
  readonly text: string;
}

export interface Unlocked {
  readonly room: readonly Unlock[];
  readonly avatars: readonly Look[];
  readonly frames: readonly Look[];
}

const NOTHING: Unlocked = { room: [], avatars: [], frames: [] };

/**
 * False where nothing is limited: with Plus, on the web and in the Android betas. There everything is
 * open from the start, so a level promises nothing but its rank.
 */
export const useLimited = (): boolean => usePlus()?.state.kind === 'free';

/** What this person has room for: the plan's limits with what the level has added. */
export function useRoom(): { readonly level: number; readonly limits: PlanLimits } | null {
  const limits = useLimits();
  const stats = useData((a) => a.stats(), 'stats');
  if (stats.state !== 'ready') return null;
  const { level } = stats.data;
  return { level, limits: atLevel(limits, level) };
}

/** What levels unlock for this person. */
export function useUnlocks(): {
  readonly limited: boolean;
  /** Everything the levels above `from`, up to and with `to`, unlock. */
  readonly between: (from: number, to: number) => Unlocked;
} {
  const { plus } = useApp().api;
  const limited = useLimited();
  /** Undefined until the store has answered. */
  const [offer, setOffer] = useState<string | null | undefined>(
    plus?.view().fromPhone ? null : undefined,
  );
  useEffect(() => {
    if (!limited || !plus) return;
    let live = true;
    void plus.price().then((r) => {
      if (live && r.ok) setOffer(r.value.levelReward);
    });
    return () => {
      live = false;
    };
  }, [limited, plus]);

  const between = (from: number, to: number): Unlocked => {
    if (!limited) return NOTHING;
    const room: Unlock[] = [];
    const more = rewardsAt(to) - rewardsAt(from);
    if (more > 0) {
      const now = atLevel(FREE_LIMITS, to);
      const s = more === 1 ? '' : 's';
      room.push(
        {
          icon: 'projects',
          title: `+${String(more)} project${s}`,
          text: `Room for ${String(now.projects)}`,
        },
        {
          icon: 'book',
          title: more === 1 ? '+1 diary' : `+${String(more)} diaries`,
          text: `Room for ${String(now.diaries)}`,
        },
      );
    }
    // Not promised where the store says it has no such offer.
    if (from < PLUS_DISCOUNT.level && to >= PLUS_DISCOUNT.level && offer !== null)
      room.push({
        icon: 'star',
        title: `${String(PLUS_DISCOUNT.percent)}% off Questline Plus`,
        text: offer === undefined ? 'One payment, yours for life' : `${offer}, yours for life`,
      });
    return {
      room,
      avatars: looksBetween(AVATARS, from, to),
      frames: looksBetween(FRAMES, from, to),
    };
  };
  return { limited, between };
}
