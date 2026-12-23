import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { SyncMeta } from './sync-meta.js';

/** `inline`: a picture inside a log. `cover`: a project's picture. */
export type AttachmentRole = 'file' | 'inline' | 'cover';

/** A stored file or picture. Its bytes are read separately, only when they are shown. */
export interface Attachment extends SyncMeta {
  readonly id: EntityId;
  readonly projectId: EntityId | null;
  readonly noteId: EntityId | null;
  readonly role: AttachmentRole;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly width: number | null;
  readonly height: number | null;
  /** A small `data:` picture, or empty. */
  readonly thumb: string;
  readonly chunkCount: number;
}

export type AttachmentOwner =
  | { readonly projectId: EntityId; readonly role: 'file' | 'cover' }
  | { readonly noteId: EntityId; readonly role: 'inline' };

export interface AttachmentDraft {
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly thumb?: string;
  /** The bytes as base64, cut every `ATTACHMENT.chunkBytes` bytes. */
  readonly chunks: readonly string[];
}

/** Sizes in bytes. The totals keep a backup small enough to make on a phone. */
export const ATTACHMENT = {
  maxFile: 10 * 1024 * 1024,
  /** Everything a profile keeps, the Trash left out. */
  maxTotal: 60 * 1024 * 1024,
  /** The same with the Trash: deleted files stay restorable, so they still take space. */
  maxStored: 120 * 1024 * 1024,
  /** Divisible by 3, so the base64 of the parts joins without padding in between. */
  chunkBytes: 180 * 1024,
  maxThumbChars: 65_536,
} as const;

const THUMB = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MIME = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;

/** A picture the app shows itself. SVG is left out: it is a document, not a picture. */
export const isPicture = (mime: string): boolean =>
  ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime);

export function validateAttachmentDraft(
  d: AttachmentDraft,
): Result<AttachmentDraft, ValidationError> {
  // Path parts and control characters never belong in a file name.
  const name = [...(d.name.split(/[\\/]/).at(-1) ?? '')]
    .filter((c) => c >= ' ' && c !== '\u007f')
    .join('')
    .trim()
    .slice(0, 200);
  if (name === '') return err(validation('name', 'the file needs a name'));
  if (d.size < 1) return err(validation('size', 'the file is empty'));
  if (d.size > ATTACHMENT.maxFile)
    return err(validation('size', 'the file is over 10 MB; add a link to it instead'));
  const mime = d.mime.toLowerCase();
  if (mime.length > 100 || !MIME.test(mime))
    return err(validation('mime', 'the file type is not readable'));
  const thumb = d.thumb ?? '';
  if (thumb.length > ATTACHMENT.maxThumbChars || (thumb !== '' && !THUMB.test(thumb)))
    return err(validation('thumb', 'the preview is not a small picture'));
  const expected = Math.ceil(d.size / ATTACHMENT.chunkBytes);
  if (d.chunks.length !== expected || !d.chunks.every((c) => BASE64.test(c)))
    return err(validation('chunks', 'the file was not read completely'));
  return ok({ ...d, name, mime, thumb });
}
