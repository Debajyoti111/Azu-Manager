import {
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  type CivilDate,
  civilDateParts,
  type EntityId,
  hasOwnTitle,
  type Note,
  noteBlocks,
  parseCivilDate,
} from '@azu/core';
import { useConfirm } from '../components/Confirm.js';
import { hueOf } from '../components/Cover.js';
import { Icon } from '../components/Icon.js';
import { Menu } from '../components/Menu.js';
import { useRemove } from '../components/remove.js';
import { RichView } from '../components/RichView.js';
import { Loading } from '../components/Screen.js';
import { useToast } from '../components/UndoToast.js';
import { useApp, useData } from '../context.js';
import { dayName, monthYear, plural } from '../dates.js';
import { motionAllowed, useWide } from '../effects.js';
import { useNav } from '../navigation.js';
import { RichEditor } from './NoteScreen.js';
import { GrowingText, SaveNote } from './parts.js';
import { type OpenLog, type SaveState, useLog } from './use-log.js';

/** A page that is stored, or the new one that is not written on yet. */
type Page =
  | { readonly kind: 'stored'; readonly note: Note }
  | { readonly kind: 'new'; readonly date: CivilDate };
const keyOf = (p: Page) => (p.kind === 'new' ? 'new' : p.note.id);
const dateOf = (p: Page): CivilDate => (p.kind === 'new' ? p.date : (p.note.pageDate as CivilDate));

/** A little longer than the turn in azu.css. */
const TURN_MS = 420;
/** A sideways pull of this much turns the page. */
const SWIPE_PX = 56;

export function DiaryScreen({
  diaryId,
  write = false,
  pageId,
}: {
  readonly diaryId: EntityId;
  readonly write?: boolean | undefined;
  /** The page to open on; the last one when left out. */
  readonly pageId?: EntityId | undefined;
}) {
  const nav = useNav();
  const data = useData(
    async (a) => ({ diary: await a.note(diaryId), pages: await a.pages(diaryId) }),
    `diary:${diaryId}`,
  );
  if (data.state !== 'ready' || !data.data.diary)
    return (
      <div className="azu-screen-layer" role="region" aria-label="Diary">
        <header className="azu-header azu-log-head">
          <button type="button" className="azu-icon-button" aria-label="Back" onClick={nav.close}>
            <Icon name="back" />
          </button>
        </header>
        {data.state === 'loading' && <Loading />}
        {data.state === 'error' && <p role="alert">{data.error}</p>}
        {data.state === 'ready' && <p className="azu-content azu-muted">This diary was deleted.</p>}
      </div>
    );
  return <Diary diary={data.data.diary} pages={data.data.pages} write={write} pageId={pageId} />;
}

function Diary({
  diary,
  pages: stored,
  write,
  pageId,
}: {
  readonly diary: Note;
  readonly pages: readonly Note[];
  readonly write: boolean;
  readonly pageId: EntityId | undefined;
}) {
  const { api, refresh } = useApp();
  const nav = useNav();
  const confirm = useConfirm();
  const remove = useRemove();
  const toast = useToast();
  const wide = useWide(1100);
  const { today } = api.quickAddContext();
  // Opened to write: today's page when it is there, else a new one.
  const [start] = useState((): { key: string; fresh: boolean; edit: boolean } => {
    const own = stored.find((p) => p.pageDate === today);
    const at = write ? own : (stored.find((p) => p.id === pageId) ?? stored.at(-1));
    return at ? { key: at.id, fresh: false, edit: write } : { key: 'new', fresh: true, edit: true };
  });
  const [fresh, setFresh] = useState(start.fresh);
  const [current, setCurrent] = useState(start.key);
  // The id a new page got. The page under it stays until the list has it.
  const [made, setMade] = useState<EntityId | null>(null);
  // The writer asked for another new page after that one.
  const [again, setAgain] = useState(false);
  const [editing, setEditing] = useState<string | null>(start.edit ? start.key : null);
  if (made !== null && stored.some((p) => p.id === made)) {
    setMade(null);
    setAgain(false);
    setFresh(again);
    if (again) setEditing('new');
    else if (current === 'new') setCurrent(made);
  }
  /** The page that is written on now. */
  const openRef = useRef<Pick<OpenLog, 'settle' | 'flush' | 'isClean'> | null>(null);
  const [mode, setMode] = useState<'pages' | 'scroll'>('pages');
  const [saveState, setSaveState] = useState<SaveState>({ kind: 'idle' });
  const [turn, setTurn] = useState<{
    readonly from: readonly Page[];
    readonly dir: 1 | -1;
    readonly n: number;
  } | null>(null);

  const pages: readonly Page[] = [
    ...stored.map((note): Page => ({ kind: 'stored', note })),
    ...(fresh ? [{ kind: 'new', date: today } as const] : []),
  ];
  const found = pages.findIndex((p) => keyOf(p) === current);
  // A page that went away (deleted here or on another device) leaves its place to the last one.
  const index = found >= 0 ? found : pages.length - 1;
  const step = wide ? 2 : 1;
  const first = wide ? index - (index % 2) : index;
  const spread = pages.slice(first, first + step);

  useEffect(() => {
    if (!turn) return;
    const t = setTimeout(() => {
      setTurn(null);
    }, TURN_MS);
    return () => {
      clearTimeout(t);
    };
  }, [turn]);

  const go = (to: number) => {
    const next = Math.max(0, Math.min(pages.length - 1, to));
    const page = pages[next];
    if (!page) return;
    const target = wide ? next - (next % 2) : next;
    if (target !== first && motionAllowed())
      setTurn({ from: spread, dir: target > first ? 1 : -1, n: (turn?.n ?? 0) + 1 });
    setEditing(null);
    setCurrent(keyOf(page));
  };
  const newPage = () => {
    if (!fresh && motionAllowed() && mode === 'pages')
      setTurn({ from: spread, dir: 1, n: (turn?.n ?? 0) + 1 });
    setMode('pages');
    setFresh(true);
    setCurrent('new');
    setEditing('new');
  };
  /** Stores the open page. False when that failed: it stays open, so nothing is lost. */
  const store = async (): Promise<{ readonly id: EntityId | undefined } | false> => {
    const log = openRef.current;
    if (!log) return { id: undefined };
    if (!(await log.settle())) return false;
    const id = await log.flush();
    return log.isClean() && { id };
  };
  const done = async () => {
    const page = await store();
    if (!page) return;
    refresh();
    nav.close();
    toast({
      message:
        page.id === undefined
          ? 'That page was empty, so it was not added.'
          : `Page saved in “${diary.title}”.`,
    });
  };
  const previousPage = async (to: number) => {
    if (!(await store())) return;
    // The new page is stored by now, or it was empty and there is no such page.
    if (editing === 'new') setFresh(false);
    refresh();
    go(to);
  };
  /** From writing on to the page after it; after the last one that is a new page. */
  const nextPage = async () => {
    const page = await store();
    if (!page) return;
    if (editing !== 'new') {
      refresh();
      if (index + 1 < pages.length) go(index + 1);
      else newPage();
      return;
    }
    if (page.id === undefined) {
      toast({ message: 'This page is still empty. Write on it first.' });
      return;
    }
    setAgain(true);
    setMade(page.id);
    setEditing(null);
    refresh();
  };

  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swipes = editing
    ? {}
    : {
        onPointerDown: (e: PointerEvent) => {
          swipe.current = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY };
        },
        onPointerUp: (e: PointerEvent) => {
          const s = swipe.current;
          swipe.current = null;
          if (!s) return;
          const dx = e.clientX - s.x;
          if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < 2 * Math.abs(e.clientY - s.y)) return;
          go(first + (dx < 0 ? step : -step));
        },
        onPointerCancel: () => {
          swipe.current = null;
        },
      };

  const page = pages[index];
  const canRead = editing === null;
  const sheet = (p: Page, i: number, still = false) => (
    <article key={keyOf(p)} className="azu-page" aria-label={`Page ${String(i + 1)}`}>
      {!still && editing === keyOf(p) ? (
        <PageEditor
          diaryId={diary.id}
          page={p}
          onState={setSaveState}
          openRef={openRef}
          place={`Page ${String(i + 1)} of ${String(pages.length)}`}
          nextIsNew={i + 1 >= pages.length}
          onPrevious={i > 0 ? () => void previousPage(i - 1) : undefined}
          onNext={() => void nextPage()}
        />
      ) : (
        <PageView
          page={p}
          onEdit={() => {
            if (still) return;
            setCurrent(keyOf(p));
            setEditing(keyOf(p));
          }}
        />
      )}
      <span className="azu-page-number" aria-hidden="true">
        {i + 1}
      </span>
    </article>
  );

  return (
    <div
      className={`azu-screen-layer azu-diary${canRead ? '' : ' is-writing'}`}
      role="region"
      aria-label={diary.title}
      style={hueOf(diary.id)}
      onKeyDown={(e) => {
        if (!canRead || mode !== 'pages' || (e.target as Element).closest('input')) return;
        if (e.key === 'ArrowRight') go(first + step);
        if (e.key === 'ArrowLeft') go(first - step);
      }}
    >
      <header className="azu-header azu-log-head">
        <button type="button" className="azu-icon-button" aria-label="Back" onClick={nav.close}>
          <Icon name="back" />
        </button>
        <h1>{diary.title}</h1>
        {!canRead && <SaveNote state={saveState} />}
        {canRead && (
          <button
            type="button"
            className="azu-icon-button"
            aria-pressed={mode === 'scroll'}
            aria-label={mode === 'pages' ? 'Show all pages in one list' : 'Show one page at a time'}
            title={mode === 'pages' ? 'All pages' : 'One page at a time'}
            onClick={() => {
              setMode(mode === 'pages' ? 'scroll' : 'pages');
            }}
          >
            <Icon name={mode === 'pages' ? 'list' : 'book'} />
          </button>
        )}
        <Menu
          label="More"
          items={[
            {
              label: 'Name and project',
              icon: 'edit',
              run: () => {
                nav.open({ kind: 'diaryDetails', diaryId: diary.id });
              },
            },
            ...(page?.kind === 'stored' && canRead
              ? [
                  {
                    label: 'Move this page to Trash',
                    icon: 'trash' as const,
                    danger: true,
                    run: () => void remove('note', page.note.id, 'Page'),
                  },
                ]
              : []),
            {
              label: 'Move diary to Trash',
              icon: 'trash',
              danger: true,
              run: () => {
                void confirm({
                  title: `Move “${diary.title}” to Trash?`,
                  message: `${plural(stored.length, 'page')} go with it. You can restore it for 30 days.`,
                  confirmLabel: 'Move to Trash',
                  icon: 'trash',
                }).then(async (yes) => {
                  if (yes && (await remove('note', diary.id, 'Diary'))) nav.close();
                });
              },
            },
          ]}
        />
        {!canRead && (
          <button
            type="button"
            className="azu-button azu-head-done"
            title="Save and go back"
            onClick={() => void done()}
          >
            Done
          </button>
        )}
      </header>

      {mode === 'scroll' ? (
        <ol className="azu-list azu-all-pages">
          {pages.map((p, i) => (
            <li key={keyOf(p)}>
              <article className="azu-page">
                <PageView
                  page={p}
                  onEdit={() => {
                    setMode('pages');
                    setCurrent(keyOf(p));
                  }}
                  action={`Open page ${String(i + 1)}`}
                />
              </article>
            </li>
          ))}
        </ol>
      ) : (
        <div className="azu-open-book" {...swipes}>
          <div
            className={`azu-spread${wide ? ' is-wide' : ''}${turn?.dir === -1 ? ' is-turning-back' : ''}`}
          >
            {spread.map((p, i) => sheet(p, first + i))}
            {wide && spread.length === 1 && (
              <div className="azu-page azu-page-blank" aria-hidden="true" />
            )}
            {turn && (
              <div
                key={turn.n}
                className={`azu-turning is-${turn.dir > 0 ? 'forward' : 'back'}`}
                aria-hidden="true"
                inert
              >
                {turn.from.map((p, i) => sheet(p, first + i, true))}
              </div>
            )}
          </div>
        </div>
      )}

      {canRead && (
        <footer className="azu-pager">
          {mode === 'pages' && (
            <>
              <button
                type="button"
                className="azu-icon-button"
                aria-label="Previous page"
                disabled={first === 0}
                onClick={() => {
                  go(first - step);
                }}
              >
                <Icon name="back" />
              </button>
              <label className="azu-pager-place">
                <span>
                  Page {index + 1} of {pages.length}
                </span>
                <input
                  type="range"
                  min={1}
                  max={Math.max(2, pages.length)}
                  value={index + 1}
                  disabled={pages.length < 2}
                  aria-label="Go to page"
                  style={
                    {
                      '--at': pages.length < 2 ? 1 : index / (pages.length - 1),
                    } as CSSProperties
                  }
                  onChange={(e) => {
                    // Sliding shows page after page; only single steps turn.
                    const at = Number(e.target.value) - 1;
                    const p = pages[at];
                    if (p) setCurrent(keyOf(p));
                  }}
                />
              </label>
              <button
                type="button"
                className="azu-outline-button azu-next-page"
                aria-label="Next page"
                disabled={first + step >= pages.length}
                onClick={() => {
                  go(first + step);
                }}
              >
                Next
                <Icon name="next" />
              </button>
            </>
          )}
          <button
            type="button"
            className="azu-button azu-new-page"
            aria-label="New page"
            title="New page"
            onClick={newPage}
          >
            <Icon name="plus" />
            New
          </button>
        </footer>
      )}
    </div>
  );
}

function PageDate({ date }: { readonly date: CivilDate }) {
  return (
    <div className="azu-page-date">
      <strong>{civilDateParts(date).day}</strong>
      <span>
        <b>{dayName(date)}</b>
        <span>{monthYear(date)}</span>
      </span>
    </div>
  );
}

function PageView({
  page,
  onEdit,
  action = 'Write on this page',
}: {
  readonly page: Page;
  readonly onEdit: () => void;
  readonly action?: string;
}) {
  const note = page.kind === 'stored' ? page.note : null;
  const blocks = note ? noteBlocks(note) : [];
  return (
    // The whole page can be pressed; the button says the same to a keyboard or screen reader.
    <div
      className="azu-page-in"
      onClick={(e) => {
        if (!(e.target as Element).closest('button') && !getSelection()?.toString()) onEdit();
      }}
    >
      <div className="azu-page-head">
        <PageDate date={dateOf(page)} />
        <button
          type="button"
          className="azu-icon-button"
          aria-label={action}
          title={action}
          onClick={onEdit}
        >
          <Icon name="edit" />
        </button>
      </div>
      {note && hasOwnTitle(note) && <h2>{note.title}</h2>}
      <RichView blocks={blocks} />
    </div>
  );
}

function PageEditor({
  diaryId,
  page,
  onState,
  openRef,
  place,
  nextIsNew,
  onPrevious,
  onNext,
}: {
  readonly diaryId: EntityId;
  readonly page: Page;
  readonly onState: (s: SaveState) => void;
  /** Filled while this page is open, for the buttons around it. */
  readonly openRef: RefObject<Pick<OpenLog, 'settle' | 'flush' | 'isClean'> | null>;
  /** Which page this is, for a person who is writing. */
  readonly place: string;
  readonly nextIsNew: boolean;
  readonly onPrevious: (() => void) | undefined;
  readonly onNext: () => void;
}) {
  const { api } = useApp();
  const nav = useNav();
  const note = page.kind === 'stored' ? page.note : null;
  const log = useLog(note, { kind: 'page', bookId: diaryId, pageDate: dateOf(page) });
  const [blocks] = useState(() => (note ? noteBlocks(note) : []));
  const [date, setDate] = useState<CivilDate>(dateOf(page));
  const body = useRef<HTMLDivElement>(null);
  const { state, settle, flush, isClean } = log;
  useEffect(() => {
    const me = { settle, flush, isClean };
    openRef.current = me;
    return () => {
      if (openRef.current === me) openRef.current = null;
    };
  }, [openRef, settle, flush, isClean]);
  useEffect(() => {
    onState(state);
  }, [onState, state]);
  return (
    <div className="azu-page-in">
      <div className="azu-page-head">
        <label className="azu-page-day">
          <PageDate date={date} />
          <input
            type="date"
            aria-label="Date of this page"
            value={date}
            onChange={(e) => {
              const d = parseCivilDate(e.target.value);
              if (!d.ok) return;
              setDate(d.value);
              log.setFields({ pageDate: d.value });
            }}
          />
        </label>
        {onPrevious && (
          <button
            type="button"
            className="azu-icon-button azu-previous-page"
            aria-label="Previous page"
            title="Save, then go to the page before"
            onClick={onPrevious}
          >
            <Icon name="back" />
          </button>
        )}
        <button
          type="button"
          className="azu-outline-button azu-next-page"
          title={nextIsNew ? 'Save, then start a new page' : 'Save, then open the next page'}
          onClick={onNext}
        >
          {nextIsNew ? 'New page' : 'Next page'}
          <Icon name={nextIsNew ? 'plus' : 'next'} />
        </button>
      </div>
      <p className="azu-muted azu-page-place">{place}</p>
      <GrowingText
        className="azu-page-title"
        label="Page title"
        placeholder="Title (optional)"
        value={note && hasOwnTitle(note) ? note.title : ''}
        onChange={log.setTitle}
        onEnter={() => body.current?.querySelector<HTMLElement>('.azu-editor')?.focus()}
      />
      <div ref={body} className="azu-log-body">
        <Suspense fallback={<Loading />}>
          <RichEditor
            api={api}
            blocks={blocks}
            label="Page text"
            placeholder="What happened?"
            autoFocus
            onChange={log.setBody}
            storePicture={log.storePicture}
            holdInk={log.holdInk}
            onOpenPicture={(picture) => {
              nav.open({ kind: 'picture', fileId: picture });
            }}
          />
        </Suspense>
      </div>
    </div>
  );
}
