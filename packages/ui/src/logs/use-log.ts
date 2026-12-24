import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type EntityId,
  hasOwnTitle,
  type Note,
  type NoteDraft,
  type RichBlock,
  toMarkdown,
} from '@azu/core';
import { errorText, type PickedFile } from '../api.js';
import { useApp } from '../context.js';

/** Long enough to not save in the middle of a word, short enough to never lose a sentence. */
const SAVE_AFTER_MS = 700;

export type SaveState =
  | { readonly kind: 'idle' | 'editing' | 'saved' }
  | { readonly kind: 'failed'; readonly message: string };

type Fields = Pick<NoteDraft, 'pinned' | 'projectId' | 'pageDate'>;

/** What is on screen and not stored yet. */
interface Pending {
  id: EntityId | undefined;
  title: string;
  subtitle: string;
  fields: Fields;
  read: (() => RichBlock[]) | null;
  dirty: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Stores an open handwritten sheet, which only then becomes a part of the text. */
  settle: (() => Promise<void>) | null;
  saves: Promise<void>;
}

/**
 * One open log that saves itself. Saves run one after the other; leaving the screen or the app
 * writes what is still waiting. A new log is created by its first change, so opening an empty
 * one and going back leaves nothing behind.
 */
export function useLog(note: Note | null, start: Omit<NoteDraft, 'title'>) {
  const { api, refresh } = useApp();
  const [saved, setSaved] = useState<Note | null>(note);
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const now = useRef<Pending>({
    id: note?.id,
    title: note && hasOwnTitle(note) ? note.title : '',
    subtitle: note?.subtitle ?? '',
    fields: {},
    read: null,
    dirty: false,
    timer: undefined,
    settle: null,
    saves: Promise.resolve(),
  });
  // What a new log starts as; later renders do not change it.
  const first = useRef(start);

  const write = useCallback(async () => {
    const n = now.current;
    const { read } = n;
    n.dirty = false;
    n.read = null;
    const fallback = first.current.kind === 'page' ? '' : 'Untitled note';
    try {
      const r = await api.saveNote(
        {
          ...(n.id === undefined ? { format: 'markdown', ...first.current } : {}),
          ...n.fields,
          title: n.title.trim() || fallback,
          subtitle: n.subtitle,
          ...(read ? { body: toMarkdown(read()), format: 'markdown' } : {}),
        },
        n.id,
      );
      if (!r.ok) throw new Error(errorText(r.error));
      n.id = r.value.id;
      setSaved(r.value);
      // Typing may have gone on while this was stored.
      setState({ kind: now.current.dirty ? 'editing' : 'saved' });
    } catch (e) {
      // Kept as unsaved: the next change or leaving tries again.
      n.dirty = true;
      n.read ??= read;
      setState({ kind: 'failed', message: e instanceof Error ? e.message : 'Not saved.' });
    }
  }, [api]);

  /** Stores the text as it is, without an open handwritten sheet. */
  const save = useCallback(async (): Promise<EntityId | undefined> => {
    const n = now.current;
    clearTimeout(n.timer);
    n.saves = n.saves.then(() => (n.dirty ? write() : undefined));
    await n.saves;
    return n.id;
  }, [write]);

  /** Stores what is waiting. Resolves the log's id, or undefined when nothing was written. */
  const flush = useCallback(async (): Promise<EntityId | undefined> => {
    await now.current.settle?.();
    return save();
  }, [save]);

  const touch = useCallback(
    (afterMs = SAVE_AFTER_MS) => {
      const n = now.current;
      n.dirty = true;
      setState({ kind: 'editing' });
      clearTimeout(n.timer);
      // Not with the open sheet: each time that one is stored makes a new picture.
      n.timer = setTimeout(() => void save(), afterMs);
    },
    [save],
  );

  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      // The lists behind load again once, not after every pause in typing.
      void flush().then(refresh);
    };
  }, [flush, refresh]);

  return {
    /** The log as it was last stored; null until a new one has its first change. */
    saved,
    state,
    flush,
    setTitle: useCallback(
      (title: string) => {
        now.current.title = title;
        touch();
      },
      [touch],
    ),
    setSubtitle: useCallback(
      (subtitle: string) => {
        now.current.subtitle = subtitle;
        touch();
      },
      [touch],
    ),
    setBody: useCallback(
      (read: () => RichBlock[]) => {
        now.current.read = read;
        touch();
      },
      [touch],
    ),
    setFields: useCallback(
      (fields: Fields) => {
        now.current.fields = { ...now.current.fields, ...fields };
        touch(0);
      },
      [touch],
    ),
    /** True when nothing typed here would be lost by showing another version. */
    isClean: useCallback(() => !now.current.dirty && now.current.settle === null, []),
    /** The editor holds an open handwritten sheet; null when all of it is stored. */
    holdInk: useCallback((settle: (() => Promise<void>) | null) => {
      now.current.settle = settle;
      if (settle) setState({ kind: 'editing' });
    }, []),
    /** False when the open sheet could not be stored, so leaving now would lose it. */
    settle: useCallback(async (): Promise<boolean> => {
      await now.current.settle?.();
      return now.current.settle === null;
    }, []),
    storePicture: useCallback(
      async (file: PickedFile): Promise<{ readonly id: EntityId } | string> => {
        // A picture belongs to a stored log.
        if (now.current.id === undefined) {
          now.current.dirty = true;
          await save();
        }
        const { id } = now.current;
        if (id === undefined) return 'The picture could not be added. Try again.';
        const r = await api.addFile({ noteId: id, role: 'inline' }, file);
        return r.ok ? { id: r.value.id } : errorText(r.error);
      },
      [api, save],
    ),
  };
}

export type OpenLog = ReturnType<typeof useLog>;
