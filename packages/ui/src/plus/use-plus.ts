import { useSyncExternalStore } from 'react';
import { PLUS_LIMITS, type PlanLimits } from '@azu/core';
import type { PlusView } from '../api.js';
import { useApp } from '../context.js';

const nothing = () => () => undefined;

/** Questline Plus as it stands now; null where it is not sold, and nothing is limited there. */
export function usePlus(): PlusView | null {
  const { plus } = useApp().api;
  const view = useSyncExternalStore(
    plus ? (listener) => plus.subscribe(listener) : nothing,
    () => plus?.view() ?? null,
  );
  return view?.selling ? view : null;
}

export const useLimits = (): PlanLimits => usePlus()?.limits ?? PLUS_LIMITS;
