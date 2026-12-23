import { useEffect, useState } from 'react';
import { blocksToText, type EntityId, type LogsView, noteBlocks } from '@azu/core';
import { Icon } from '../components/Icon.js';
import { Empty, Loading } from '../components/Screen.js';
import { TabHeader } from '../components/TabHeader.js';
import { useApp, useData } from '../context.js';
import { plural } from '../dates.js';
import { useNav } from '../navigation.js';
import { Book, NoteColumns } from './LogCard.js';

type Show = 'all' | 'notes' | 'diaries';
const SEARCH_AFTER_MS = 200;

/** Ids of the notes and diaries whose words match; null while there is nothing to look for. */
function useMatches(text: string): ReadonlySet<EntityId> | null {
  const { api, version } = useApp();
  const [found, setFound] = useState<ReadonlySet<EntityId> | null>(null);
  const query = text.trim().toLowerCase();
  useEffect(() => {
    if (query === '') return;
    let live = true;
    const timer = setTimeout(() => {
      api.notes().then(
        (all) => {
          if (!live) return;
          const hits = all.filter((n) =>
            `${n.title}\n${n.subtitle}\n${blocksToText(noteBlocks(n))}`
              .toLowerCase()
              .includes(query),
          );
          // A page is found through its diary.
          setFound(new Set(hits.map((n) => n.bookId ?? n.id)));
        },
        () => undefined,
      );
    }, SEARCH_AFTER_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, version, query]);
  return query === '' ? null : found;
}

/** The Logs tab: diaries on a shelf, notes below. */
export function LogsScreen() {
  const nav = useNav();
  const data = useData((a) => a.logs(), 'logs');
  const [show, setShow] = useState<Show>('all');
  const [searching, setSearching] = useState(false);
  const [text, setText] = useState('');
  const matches = useMatches(searching ? text : '');
  const all = data.state === 'ready' ? data.data : null;
  const keep = (l: { note: { id: EntityId } }) => matches === null || matches.has(l.note.id);
  const notes = show === 'diaries' ? [] : (all?.notes ?? []).filter(keep);
  const diaries = show === 'notes' ? [] : (all?.diaries ?? []).filter(keep);
  const none = all !== null && all.notes.length + all.diaries.length === 0;
  const chip = (value: Show, label: string, icon?: 'notes' | 'book') => (
    <button
      type="button"
      className="azu-chip"
      aria-pressed={show === value}
      onClick={() => {
        setShow(value);
      }}
    >
      {icon && <Icon name={icon} />}
      {label}
    </button>
  );
  return (
    <>
      <TabHeader
        title="Logs"
        subtitle={
          all && !none
            ? [
                ...(all.notes.length ? [plural(all.notes.length, 'note')] : []),
                ...(all.diaries.length ? [plural(all.diaries.length, 'diary', 'diaries')] : []),
              ].join(', ')
            : undefined
        }
        actions={
          none ? undefined : (
            <button
              type="button"
              className="azu-icon-button"
              aria-label={searching ? 'Close search' : 'Search logs'}
              title={searching ? 'Close search' : 'Search logs'}
              aria-expanded={searching}
              onClick={() => {
                setSearching(!searching);
                setText('');
              }}
            >
              <Icon name={searching ? 'close' : 'search'} />
            </button>
          )
        }
      />
      <div className="azu-content azu-logs">
        {data.state === 'loading' && <Loading />}
        {data.state === 'error' && <p role="alert">{data.error}</p>}
        {none && (
          <Empty icon="notes" title="Write it down">
            <p className="azu-muted">
              A note for an idea or a list. A diary for the days: every page gets its date.
            </p>
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                nav.open({ kind: 'newLog' });
              }}
            >
              Write something
            </button>
          </Empty>
        )}
        {all && !none && (
          <>
            {searching && (
              <input
                className="azu-input azu-log-search"
                type="search"
                aria-label="Search logs"
                placeholder="Search every note and diary page"
                autoFocus
                maxLength={200}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                }}
              />
            )}
            <div className="azu-lens-row azu-log-chips" role="group" aria-label="Show">
              {chip('all', 'All')}
              {chip('notes', 'Notes', 'notes')}
              {chip('diaries', 'Diaries', 'book')}
            </div>
            {(diaries.length > 0 || (show === 'diaries' && matches === null)) && (
              <section className="azu-shelf" aria-label="Diaries">
                <h2 className="azu-group-title">Diaries</h2>
                <ul className="azu-list azu-books">
                  {diaries.map((d) => (
                    <li key={d.note.id}>
                      <Book log={d} />
                    </li>
                  ))}
                  {matches === null && (
                    <li>
                      <button
                        type="button"
                        className="azu-book azu-book-new"
                        onClick={() => {
                          nav.open({ kind: 'diaryDetails' });
                        }}
                      >
                        <span className="azu-book-cover">
                          <Icon name="plus" />
                          New diary
                        </span>
                      </button>
                    </li>
                  )}
                </ul>
                {matches === null && <WeekStrip all={all} />}
              </section>
            )}
            {notes.length > 0 && (
              <section aria-label="Notes">
                <h2 className="azu-group-title">Notes</h2>
                <NoteColumns logs={notes} />
              </section>
            )}
            {matches !== null && notes.length + diaries.length === 0 && (
              <Empty icon="search" title="Nothing found" />
            )}
            {matches === null && show === 'notes' && notes.length === 0 && (
              <Empty icon="notes" title="No notes yet" />
            )}
          </>
        )}
      </div>
    </>
  );
}

/** The last seven days as small bars; it opens the latest diary on today's page. */
function WeekStrip({ all }: { readonly all: LogsView }) {
  const nav = useNav();
  const latest = [...all.diaries].sort((a, b) =>
    (b.lastPage ?? '').localeCompare(a.lastPage ?? ''),
  )[0];
  if (!latest) return null;
  const total = all.week.reduce((n, d) => n + d.pages, 0);
  const today = (all.week.at(-1)?.pages ?? 0) > 0;
  return (
    <button
      type="button"
      className="azu-card azu-week-strip"
      onClick={() => {
        nav.open({ kind: 'diary', diaryId: latest.note.id, write: true });
      }}
    >
      <span>
        <strong>{plural(total, 'page')} this week</strong>
        <span className="azu-row-detail">
          {today ? 'Today has its page' : `Write today in ${latest.note.title}`}
        </span>
      </span>
      <span className="azu-week-bars" aria-hidden="true">
        {all.week.map((d, i) => (
          <span
            key={d.date}
            className={`${d.pages > 0 ? 'is-written' : ''}${i === all.week.length - 1 ? ' is-today' : ''}`}
          />
        ))}
      </span>
    </button>
  );
}
