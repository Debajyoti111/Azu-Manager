import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { CivilDate } from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { SyncMeta } from './sync-meta.js';

/** `note` stands alone, `diary` is a book, `page` is one page of a book. */
export type NoteKind = 'note' | 'diary' | 'page';

/** Notes from before rich text are `plain`: their characters show exactly as typed. */
export type NoteFormat = 'plain' | 'markdown';

/** Free text the user keeps next to tasks, optionally filed under a project. */
export interface Note extends SyncMeta {
  readonly id: EntityId;
  /** Always null for a page: it follows its book. */
  readonly projectId: EntityId | null;
  readonly kind: NoteKind;
  /** The book of a page, null for the others. */
  readonly bookId: EntityId | null;
  /** The day a page is about. */
  readonly pageDate: CivilDate | null;
  /** A page without a title of its own has its date here (see `hasOwnTitle`). */
  readonly title: string;
  readonly subtitle: string;
  /** Rich text as Markdown (rich-text.ts), or plain text. */
  readonly body: string;
  readonly format: NoteFormat;
  readonly pinned: boolean;
}

/** On an edit, a field left out keeps its value; `kind` and `bookId` never change. */
export interface NoteDraft {
  readonly title: string;
  readonly subtitle?: string;
  readonly body?: string;
  readonly format?: NoteFormat;
  readonly projectId?: EntityId | null;
  readonly pinned?: boolean;
  readonly kind?: NoteKind;
  readonly bookId?: EntityId;
  readonly pageDate?: CivilDate;
}

export const NOTE_BODY_MAX = 100_000;

export const hasOwnTitle = (n: Pick<Note, 'title' | 'pageDate'>): boolean => n.title !== n.pageDate;

export function validateNoteDraft(d: NoteDraft): Result<NoteDraft, ValidationError> {
  if ((d.kind === 'page') !== (d.bookId !== undefined))
    return err(validation('bookId', 'a page belongs to a diary'));
  if (d.kind === 'page' && d.pageDate === undefined)
    return err(validation('pageDate', 'a page needs a date'));
  const title = d.title.trim() || (d.kind === 'page' ? (d.pageDate ?? '') : '');
  if (title.length < 1 || title.length > 200)
    return err(validation('title', 'title must be 1 to 200 characters'));
  if ((d.subtitle ?? '').length > 200)
    return err(validation('subtitle', 'subtitle must be at most 200 characters'));
  if ((d.body ?? '').length > NOTE_BODY_MAX) return err(validation('body', 'the note is too long'));
  return ok({ ...d, title });
}
