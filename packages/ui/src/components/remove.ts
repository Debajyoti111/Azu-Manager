import { useCallback } from 'react';
import type { EntityId, TreeRoot } from '@azu/core';
import { errorText } from '../api.js';
import { useApp } from '../context.js';
import { useToast } from './UndoToast.js';

/** Moves something to the Trash and offers to take that back. Resolves whether it worked. */
export function useRemove(): (
  type: Exclude<TreeRoot['type'], 'task'>,
  id: EntityId,
  what: string,
) => Promise<boolean> {
  const { api, refresh } = useApp();
  const toast = useToast();
  return useCallback(
    async (type, id, what) => {
      const r = await api.remove({ type, id });
      if (!r.ok) {
        toast({ message: errorText(r.error) });
        return false;
      }
      refresh();
      toast({
        message: `${what} moved to Trash.`,
        undo: () => {
          void api.restore({ type, id }).then((back) => {
            if (back.ok) refresh();
            else toast({ message: errorText(back.error) });
          });
        },
      });
      return true;
    },
    [api, refresh, toast],
  );
}
