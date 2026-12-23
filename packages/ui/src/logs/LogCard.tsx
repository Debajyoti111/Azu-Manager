import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { LogView } from '@azu/core';
import { hueOf } from '../components/Cover.js';
import { Icon } from '../components/Icon.js';
import { useApp } from '../context.js';
import { ago, plural, relativeDay } from '../dates.js';
import { useNav } from '../navigation.js';

/** A note as a card. Long titles and texts end in an ellipsis; long words break. */
export function NoteCard({
  log,
  plain = false,
}: {
  readonly log: LogView;
  readonly plain?: boolean;
}) {
  const { api, now } = useApp();
  const nav = useNav();
  const { note } = log;
  const { today } = api.quickAddContext();
  return (
    <button
      type="button"
      className="azu-card azu-note-card"
      onClick={() => {
        nav.open({ kind: 'note', noteId: note.id });
      }}
    >
      {log.thumb && <img className="azu-note-thumb" src={log.thumb} alt="" decoding="async" />}
      <span className="azu-note-text">
        <strong className="azu-note-title">
          {note.pinned && (
            <span className="azu-pin" role="img" aria-label="Pinned">
              <Icon name="pin" />
            </span>
          )}
          {note.title}
        </strong>
        {note.subtitle && <span className="azu-note-subtitle">{note.subtitle}</span>}
        {log.preview && <span className="azu-note-preview">{log.preview}</span>}
        <span className="azu-note-foot">
          {!plain && log.projectTitle && note.projectId && (
            <span className="azu-note-project" style={hueOf(note.projectId)}>
              <span className="azu-diamond" aria-hidden="true" />
              <span>{log.projectTitle}</span>
            </span>
          )}
          <span>{ago(note.updatedAtUtc, now(), today)}</span>
        </span>
      </span>
    </button>
  );
}

/** A diary as a book, in its own colour. */
export function Book({ log }: { readonly log: LogView }) {
  const { api } = useApp();
  const nav = useNav();
  const { note, pages, lastPage } = log;
  const { today } = api.quickAddContext();
  return (
    <button
      type="button"
      className="azu-book"
      style={hueOf(note.id)}
      onClick={() => {
        nav.open({ kind: 'diary', diaryId: note.id });
      }}
    >
      <span className="azu-book-cover">
        <strong>{note.title}</strong>
        <span>{plural(pages, 'page')}</span>
      </span>
      <span className="azu-book-when">
        {lastPage === null
          ? 'Empty'
          : lastPage === today
            ? 'Written today'
            : relativeDay(lastPage, today)}
      </span>
    </button>
  );
}

/** How many columns fit, by the text size as well as the width. */
function useColumns(box: RefObject<HTMLElement | null>): number {
  const [n, setN] = useState(2);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const measure = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setN(Math.max(1, Math.min(4, Math.floor(el.clientWidth / (rem * 10)))));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => {
      watch.disconnect();
    };
  }, [box]);
  return n;
}

/** Roughly how tall a card will be, in lines, to keep the columns even. */
const linesOf = (l: LogView): number =>
  3 +
  (l.thumb ? 5 : 0) +
  Math.min(2, Math.ceil(l.note.title.length / 18)) +
  (l.note.subtitle ? 1 : 0) +
  Math.min(5, Math.ceil(l.preview.length / 24));

/** Cards of different heights in even columns, the first ones on top. */
export function NoteColumns({
  logs,
  plain = false,
}: {
  readonly logs: readonly LogView[];
  readonly plain?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const n = useColumns(box);
  const columns = Array.from({ length: n }, () => ({ lines: 0, logs: [] as LogView[] }));
  for (const l of logs) {
    const shortest = columns.reduce((a, b) => (b.lines < a.lines ? b : a));
    shortest.logs.push(l);
    shortest.lines += linesOf(l);
  }
  return (
    <div ref={box} className="azu-note-columns" style={{ '--n': n } as CSSProperties}>
      {columns.map((c, i) => (
        <ul key={i} className="azu-list">
          {c.logs.map((l) => (
            <li key={l.note.id}>
              <NoteCard log={l} plain={plain} />
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
