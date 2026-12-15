import { useData } from '../context.js';
import { useNav } from '../navigation.js';
import { Empty, Loading } from '../components/Screen.js';

const preview = (body: string) => body.replace(/\s+/g, ' ').trim().slice(0, 140);

/** Notes tab: pinned first, then by last edit. A note opens in its editor sheet. */
export function NotesScreen() {
  const nav = useNav();
  const data = useData((a) => a.notes(), 'notes');
  return (
    <>
      <header className="azu-header">
        <h1>Notes</h1>
        <button
          type="button"
          className="azu-outline-button"
          onClick={() => {
            nav.open({ kind: 'note' });
          }}
        >
          New note
        </button>
      </header>
      <div className="azu-content">
        {data.state === 'loading' && <Loading />}
        {data.state === 'error' && <p role="alert">{data.error}</p>}
        {data.state === 'ready' &&
          (data.data.length === 0 ? (
            <Empty title="Keep ideas next to your tasks">
              <p className="azu-muted">
                Notes stay on this device, like everything else in Questline.
              </p>
            </Empty>
          ) : (
            <ul className="azu-list azu-note-grid">
              {data.data.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    className="azu-card"
                    onClick={() => {
                      nav.open({ kind: 'note', noteId: n.id });
                    }}
                  >
                    <strong>
                      {n.pinned && <span aria-label="Pinned">📌 </span>}
                      {n.title}
                    </strong>
                    {n.body && <span className="azu-muted">{preview(n.body)}</span>}
                  </button>
                </li>
              ))}
            </ul>
          ))}
      </div>
    </>
  );
}
