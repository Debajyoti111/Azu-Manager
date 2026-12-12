import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { SyncMeta } from './sync-meta.js';

/** Free text the user keeps next to tasks, optionally filed under a project. */
export interface Note extends SyncMeta {
  readonly id: EntityId;
  readonly projectId: EntityId | null;
  readonly title: string;
  readonly body: string;
  readonly pinned: boolean;
}

export interface NoteDraft {
  readonly title: string;
  readonly body?: string;
  readonly projectId?: EntityId | null;
  readonly pinned?: boolean;
}

export function validateNoteDraft(d: NoteDraft): Result<NoteDraft, ValidationError> {
  const title = d.title.trim();
  if (title.length < 1 || title.length > 200)
    return err(validation('title', 'title must be 1 to 200 characters'));
  if ((d.body ?? '').length > 100_000) return err(validation('body', 'the note is too long'));
  return ok({ ...d, title });
}
