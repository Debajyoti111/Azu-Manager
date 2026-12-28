import type { TrashItem } from '@azu/core';
import { errorText } from '../api.js';
import { useApp, useData } from '../context.js';
import { useNav } from '../navigation.js';
import { Empty, Loading, Screen } from '../components/Screen.js';
import { useToast } from '../components/UndoToast.js';

const DAY = 86_400_000;
const KIND: Record<TrashItem['kind'], string> = {
  task: 'Task',
  habit: 'Habit',
  project: 'Project',
  milestone: 'Milestone',
  note: 'Note',
  diary: 'Diary',
  page: 'Page',
  attachment: 'File',
  link: 'Link',
};

/** Trash (§6.5): what was deleted stays restorable until the retention purge removes them. */
export function TrashScreen() {
  const { api, refresh, now } = useApp();
  const nav = useNav();
  const toast = useToast();
  const data = useData((a) => a.trash(), 'trash');
  return (
    <Screen title="Trash" onBack={nav.close}>
      {data.state === 'loading' && <Loading />}
      {data.state === 'error' && <p role="alert">{data.error}</p>}
      {data.state === 'ready' &&
        (data.data.length === 0 ? (
          <Empty icon="trash" title="Trash is empty">
            <p className="azu-muted">
              What you delete waits here for 30 days before it goes for good.
            </p>
          </Empty>
        ) : (
          <>
            <p className="azu-muted">Each item goes for good 30 days after you delete it.</p>
            <ul className="azu-list">
              {data.data.map((t) => {
                const kind = KIND[t.kind];
                const days = Math.floor((now() - t.deletedAtUtc) / DAY);
                return (
                  <li key={t.root.id} className="azu-row">
                    <div className="azu-row-body azu-row-pad">
                      <span className="azu-row-title">{t.title}</span>
                      <span className="azu-row-detail">
                        {kind}
                        {t.from ? ` from ${t.from}` : ''} · deleted{' '}
                        {days === 0
                          ? 'today'
                          : days === 1
                            ? 'yesterday'
                            : `${String(days)} days ago`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="azu-text-button"
                      aria-label={`Restore ${t.title}`}
                      onClick={() => {
                        void api.restore(t.root).then((r) => {
                          if (r.ok) {
                            toast({ message: `“${t.title}” is back where it was.` });
                            refresh();
                          } else toast({ message: errorText(r.error) });
                        });
                      }}
                    >
                      Restore
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ))}
    </Screen>
  );
}
