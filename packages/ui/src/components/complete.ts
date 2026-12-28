import { useCallback } from 'react';
import type { EntityId } from '@azu/core';
import { errorText } from '../api.js';
import { useApp } from '../context.js';
import { useConfirm } from './Confirm.js';
import { useToast } from './UndoToast.js';

/**
 * Ticks a one-off task, or moves it on the board. A task is done when all its steps are, so
 * open steps are asked about first; "no" leaves everything as it was. Resolves whether the task
 * changed. The caller reloads, because some lists let the row leave first.
 */
export function useComplete(): (
  task: { readonly id: EntityId; readonly title: string },
  stage: 'pending' | 'in_progress' | 'completed',
) => Promise<boolean> {
  const { api } = useApp();
  const confirm = useConfirm();
  const toast = useToast();
  return useCallback(
    async (task, stage) => {
      let r = await api.setStage(task.id, stage);
      if (!r.ok && r.error.kind === 'open_subtasks') {
        const steps = r.error.subtasks;
        const all = await confirm({
          title:
            steps.length === 1
              ? 'Finish the open step too?'
              : `Finish ${String(steps.length)} open steps too?`,
          message: `\u201c${task.title}\u201d is done when all its steps are.`,
          items: steps,
          confirmLabel: steps.length === 1 ? 'Finish both' : 'Finish all',
          cancelLabel: 'Keep it open',
          harmless: true,
        });
        if (!all) return false;
        r = await api.setStage(task.id, stage, true);
      }
      if (!r.ok) toast({ message: errorText(r.error) });
      return r.ok;
    },
    [api, confirm, toast],
  );
}

/** Says that a tick was taken back, with the XP that went with it, and offers to undo that. */
export function useSayUndone(): (title: string, xpBefore: number, undo: () => void) => void {
  const { api } = useApp();
  const toast = useToast();
  return useCallback(
    (title, xpBefore, undo) => {
      void api.stats().then(
        ({ totalXp }) => {
          const lost = xpBefore - totalXp;
          const xp = lost > 0 ? ` \u2212${String(lost)} XP.` : '';
          toast({ message: `\u201c${title}\u201d is marked not done.${xp}`, undo });
        },
        () => undefined,
      );
    },
    [api, toast],
  );
}
