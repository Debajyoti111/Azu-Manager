import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';
import { Empty, Loading, Screen } from '../components/Screen.js';
import { TaskRow } from '../components/TaskRow.js';
import { useToast } from '../components/UndoToast.js';

export function InboxScreen() {
  const { api, refresh } = useApp();
  const nav = useNav();
  const toast = useToast();
  const data = useData((a) => a.inbox(), 'inbox');
  return (
    <Screen title="Inbox" onBack={nav.close}>
      {data.state === 'loading' && <Loading />}
      {data.state === 'error' && <p role="alert">{data.error}</p>}
      {data.state === 'ready' &&
        (data.data.length === 0 ? (
          <Empty title="Capture now, plan later">
            <p className="azu-muted">Tasks without a date wait here until you give them one.</p>
          </Empty>
        ) : (
          <ul className="azu-list">
            {data.data.map((t) => (
              <TaskRow
                key={t.id}
                title={t.title}
                done={false}
                onToggle={() => {
                  tick();
                  void api.setCompleted(t.id, true).then((r) => {
                    if (r.ok) refresh();
                    else toast({ message: errorText(r.error) });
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
