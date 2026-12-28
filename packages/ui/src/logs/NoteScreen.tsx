import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { type EntityId, type Note, noteBlocks } from '@azu/core';
import { hueOf } from '../components/Cover.js';
import { Icon } from '../components/Icon.js';
import { Menu } from '../components/Menu.js';
import { useRemove } from '../components/remove.js';
import { Loading } from '../components/Screen.js';
import { useToast } from '../components/UndoToast.js';
import { useApp, useData } from '../context.js';
import { useNav } from '../navigation.js';
import { GrowingText, SaveNote } from './parts.js';
import { useLog } from './use-log.js';

/** Loaded when the first log opens, so the app's start does not carry the editor. */
export const RichEditor = lazy(() => import('./RichEditor.js'));

const words = (n: Note) => JSON.stringify([n.title, n.subtitle, n.body, n.pinned, n.projectId]);

/** A note on the whole screen, ready to write on. It saves itself. */
export function NoteScreen({
  noteId,
  projectId,
}: {
  readonly noteId?: EntityId | undefined;
  readonly projectId?: EntityId | undefined;
}) {
  const data = useData(
    (a) => (noteId === undefined ? Promise.resolve(null) : a.note(noteId)),
    `note:${noteId ?? 'new'}`,
  );
  // The version on screen. A change from another device replaces it only when nothing is typed.
  const [shown, setShown] = useState<{ readonly note: Note | null; readonly n: number } | null>(
    null,
  );
  if (data.state === 'ready' && shown === null) setShown({ note: data.data, n: 0 });
  if (shown === null)
    return (
      <div className="azu-screen-layer" role="region" aria-label="Note">
        {data.state === 'error' ? <p role="alert">{data.error}</p> : <Loading />}
      </div>
    );
  return (
    <NoteEditor
      key={shown.n}
      note={shown.note}
      gone={noteId !== undefined && shown.note === null}
      stored={data.state === 'ready' ? data.data : null}
      projectId={projectId}
      onNewer={(note) => {
        setShown({ note, n: shown.n + 1 });
      }}
    />
  );
}

function NoteEditor({
  note,
  gone,
  stored,
  projectId,
  onNewer,
}: {
  readonly note: Note | null;
  readonly gone: boolean;
  readonly stored: Note | null;
  readonly projectId: EntityId | undefined;
  readonly onNewer: (note: Note) => void;
}) {
  const { api } = useApp();
  const nav = useNav();
  const remove = useRemove();
  const toast = useToast();
  const body = useRef<HTMLDivElement>(null);
  const [hasSubtitle, setHasSubtitle] = useState(Boolean(note?.subtitle));
  const log = useLog(note, { kind: 'note', projectId: projectId ?? null });
  const [blocks] = useState(() => (note ? noteBlocks(note) : []));
  const { saved, isClean } = log;
  const [pinned, setPinned] = useState(note?.pinned ?? false);
  const [project, setProject] = useState<EntityId | null>(
    note ? note.projectId : (projectId ?? null),
  );

  useEffect(() => {
    if (
      stored &&
      saved &&
      isClean() &&
      stored.updatedAtUtc > saved.updatedAtUtc &&
      words(stored) !== words(saved)
    )
      onNewer(stored);
  }, [stored, saved, isClean, onNewer]);

  if (gone)
    return (
      <div className="azu-screen-layer" role="region" aria-label="Note">
        <header className="azu-header azu-log-head">
          <button type="button" className="azu-icon-button" aria-label="Back" onClick={nav.close}>
            <Icon name="back" />
          </button>
        </header>
        <p className="azu-content azu-muted">This note was deleted.</p>
      </div>
    );
  /** Stores the note and goes back, saying what became of it. */
  const done = async () => {
    if (!(await log.settle())) return;
    const id = await log.flush();
    if (!log.isClean()) return;
    nav.close();
    toast({
      message: id === undefined ? 'Nothing was written, so no note was made.' : 'Note saved.',
    });
  };
  return (
    <div className="azu-screen-layer azu-log" role="region" aria-label="Note">
      <header className="azu-header azu-log-head">
        <button
          type="button"
          className="azu-icon-button"
          aria-label="Back"
          onClick={() => {
            void log.settle().then((stored) => {
              if (stored) nav.close();
            });
          }}
        >
          <Icon name="back" />
        </button>
        <SaveNote state={log.state} />
        <button
          type="button"
          className="azu-icon-button azu-pin-button"
          aria-label="Pin to the top"
          title="Pin to the top"
          aria-pressed={pinned}
          onClick={() => {
            setPinned(!pinned);
            log.setFields({ pinned: !pinned });
          }}
        >
          <Icon name="pin" />
        </button>
        {(saved !== null || !hasSubtitle) && (
          <Menu
            label="More"
            items={[
              ...(hasSubtitle
                ? []
                : [
                    {
                      label: 'Add a subtitle',
                      icon: 'text' as const,
                      run: () => {
                        setHasSubtitle(true);
                      },
                    },
                  ]),
              ...(saved
                ? [
                    {
                      label: 'Move to Trash',
                      icon: 'trash' as const,
                      danger: true,
                      run: () => {
                        void log
                          .flush()
                          .then(() => remove('note', saved.id, 'Note'))
                          .then((done) => {
                            if (done) nav.close();
                          });
                      },
                    },
                  ]
                : []),
            ]}
          />
        )}
        <button
          type="button"
          className="azu-button azu-head-done"
          title="Save and go back"
          onClick={() => void done()}
        >
          Done
        </button>
      </header>
      <div className="azu-log-page">
        <GrowingText
          className="azu-log-title"
          label="Title"
          placeholder="Title"
          autoFocus={note === null}
          value={note?.title ?? ''}
          onChange={log.setTitle}
          onEnter={() => body.current?.querySelector<HTMLElement>('.azu-editor')?.focus()}
        />
        {hasSubtitle && (
          <GrowingText
            className="azu-log-subtitle"
            label="Subtitle"
            placeholder="Add a subtitle"
            value={note?.subtitle ?? ''}
            onChange={log.setSubtitle}
            autoFocus={!note?.subtitle}
            onEnter={() => body.current?.querySelector<HTMLElement>('.azu-editor')?.focus()}
          />
        )}
        <ProjectPicker
          value={project}
          onChange={(id) => {
            setProject(id);
            log.setFields({ projectId: id });
          }}
        />
        <div ref={body} className="azu-log-body">
          <Suspense fallback={<Loading />}>
            <RichEditor
              api={api}
              blocks={blocks}
              label="Note text"
              placeholder="Write here"
              onChange={log.setBody}
              storePicture={log.storePicture}
              holdInk={log.holdInk}
              onOpenPicture={(id) => {
                nav.open({ kind: 'picture', fileId: id });
              }}
            />
          </Suspense>
        </div>
      </div>
    </div>
  );
}

/** Which project a log is kept with, as a quiet tag that is also the control. */
export function ProjectPicker({
  value,
  onChange,
}: {
  readonly value: EntityId | null;
  readonly onChange: (id: EntityId | null) => void;
}) {
  const projects = useData((a) => a.projects(), 'projects');
  const list = projects.state === 'ready' ? projects.data.map((p) => p.project) : [];
  if (list.length === 0) return null;
  return (
    <label
      className={`azu-project-tag${value ? ' is-set' : ''}`}
      style={value ? hueOf(value) : undefined}
    >
      <span className="azu-diamond" aria-hidden="true" />
      <span className="azu-sr">Project</span>
      <select
        value={value ?? ''}
        onChange={(e) => {
          onChange(e.target.value === '' ? null : (e.target.value as EntityId));
        }}
      >
        <option value="">No project</option>
        {list.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </select>
    </label>
  );
}
