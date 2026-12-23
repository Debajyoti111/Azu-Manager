import { useState } from 'react';
import type { EntityId } from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { motionAllowed } from '../effects.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';
import { Empty, Loading, Screen } from '../components/Screen.js';
import { TaskRow } from '../components/TaskRow.js';
import { useToast } from '../components/UndoToast.js';

/** How long a checked-off task stays, ticked, before it leaves the list. */
const LEAVE_MS = 420;

export function InboxScreen() {
  const { api, refresh } = useApp();
  const nav = useNav();
  const toast = useToast();
  const data = useData((a) => a.inbox(), 'inbox');
  // Ticked and on their way out; the list reloads once the row has moved away.
  const [gone, setGone] = useState<ReadonlySet<EntityId>>(() => new Set());
  return (
    <Screen title="Inbox" onBack={nav.close}>
      {data.state === 'loading' && <Loading />}
      {data.state === 'error' && <p role="alert">{data.error}</p>}
      {data.state === 'ready' &&
        (data.data.length === 0 ? (
          <Empty icon="inbox" title="Capture now, plan later">
            <p className="azu-muted">Tasks without a date wait here until you give them one.</p>
          </Empty>
        ) : (
          <ul className="azu-list">
            {data.data.map((t) => (
              <TaskRow
                key={t.id}
                title={t.title}
                done={gone.has(t.id)}
                leaving={gone.has(t.id)}
                onToggle={() => {
                  if (gone.has(t.id)) return;
                  tick();
                  setGone((s) => new Set(s).add(t.id));
                  void api.setCompleted(t.id, true).then((r) => {
                    if (r.ok) {
                      setTimeout(refresh, motionAllowed() ? LEAVE_MS : 0);
                      return;
                    }
                    setGone((s) => new Set([...s].filter((id) => id !== t.id)));
                    toast({ message: errorText(r.error) });
                  });
                }}
                onOpen={() => {
                  nav.open({ kind: 'editor', taskId: t.id });
                }}
              />
            ))}
          </ul>
        ))}
    </Screen>
  );
}
