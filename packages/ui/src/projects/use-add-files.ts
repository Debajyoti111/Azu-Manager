import { useCallback, useState } from 'react';
import type { EntityId } from '@azu/core';
import { errorText } from '../api.js';
import { useToast } from '../components/UndoToast.js';
import { useApp } from '../context.js';
import { plural } from '../dates.js';
import { readFile } from '../files.js';
import { useNav } from '../navigation.js';

/** Stores picked files with a project. One that is too large leads to adding a link instead. */
export function useAddFiles(projectId: EntityId) {
  const { api, refresh } = useApp();
  const nav = useNav();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const { open } = nav;
  const add = useCallback(
    async (files: readonly File[]) => {
      if (files.length === 0) return;
      setBusy(true);
      let added = 0;
      let tooBig: string | null = null;
      let problem: string | null = null;
      try {
        for (const f of files) {
          const read = await readFile(f);
          if (!read.ok) {
            if (read.problem === 'too_big') tooBig = f.name;
            else problem = `“${f.name}” could not be read.`;
            continue;
          }
          const r = await api.addFile({ projectId, role: 'file' }, read.file);
          if (r.ok) added++;
          else {
            problem = errorText(r.error);
            break;
          }
        }
      } finally {
        setBusy(false);
      }
      if (added > 0) refresh();
      if (problem) toast({ message: problem });
      else if (added > 0) toast({ message: `${plural(added, 'file')} added.` });
      if (tooBig !== null) open({ kind: 'link', projectId, insteadOf: tooBig });
    },
    [api, open, projectId, refresh, toast],
  );
  return { add, busy };
}
