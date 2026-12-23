import type { EntityId } from '@azu/core';
import { Icon } from '../components/Icon.js';
import { Sheet } from '../components/Sheet.js';
import { hueOf } from '../components/Cover.js';
import { useData } from '../context.js';
import { useNav } from '../navigation.js';

/** Asks which kind of log to make, or which diary to go on with. */
export function NewLogSheet({
  projectId,
  diaries = true,
}: {
  readonly projectId?: EntityId | undefined;
  readonly diaries?: boolean | undefined;
}) {
  const nav = useNav();
  const data = useData((a) => a.logs(), 'logs');
  const own =
    data.state === 'ready' && diaries
      ? data.data.diaries.filter((d) => projectId === undefined || d.note.projectId === projectId)
      : [];
  const here = projectId === undefined ? {} : { projectId };
  return (
    <Sheet title="What are you writing?" onClose={nav.close}>
      <div className="azu-log-kinds">
        <button
          type="button"
          data-autofocus
          className="azu-log-kind"
          onClick={() => {
            nav.replace({ kind: 'note', ...here });
          }}
        >
          <svg viewBox="0 0 56 68" className="azu-art-note" aria-hidden="true">
            <path className="azu-art-sheet" d="M0 0h42l14 14v54H0z" />
            <path className="azu-art-ink" d="M10 26h36M10 37h36M10 48h24" />
          </svg>
          <span>
            <strong>Note</strong>
            <span className="azu-muted">One page for an idea, a list or a plan.</span>
          </span>
          <Icon name="next" />
        </button>
        {diaries && (
          <button
            type="button"
            className="azu-log-kind"
            onClick={() => {
              nav.replace({ kind: 'diaryDetails', ...here });
            }}
          >
            <svg viewBox="0 0 56 68" className="azu-art-book" aria-hidden="true">
              <path className="azu-art-pages" d="M8 6h48v62H8z" />
              <path className="azu-art-cover" d="M0 0h50v62H0z" />
              <path className="azu-art-spine" d="M0 0h8v62H0z" />
            </svg>
            <span>
              <strong>Diary</strong>
              <span className="azu-muted">A book of pages. Each new page gets today’s date.</span>
            </span>
            <Icon name="next" />
          </button>
        )}
      </div>
      {own.length > 0 && (
        <div className="azu-continue">
          <p className="azu-muted">Continue a diary</p>
          <div className="azu-chips">
            {own.map((d) => (
              <button
                key={d.note.id}
                type="button"
                className="azu-chip"
                onClick={() => {
                  nav.replace({ kind: 'diary', diaryId: d.note.id, write: true });
                }}
              >
                <span className="azu-diamond" style={hueOf(d.note.id)} aria-hidden="true" />
                {d.note.title}
              </button>
            ))}
          </div>
        </div>
      )}
    </Sheet>
  );
}
