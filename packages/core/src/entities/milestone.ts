import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { CivilDate } from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { ProjectDates } from './project.js';
import type { SyncMeta } from './sync-meta.js';

/** A dated stage inside a project (§4.2), e.g. "M1 · Design". */
export interface Milestone extends SyncMeta {
  readonly id: EntityId;
  readonly projectId: EntityId;
  /** Shown on task rows; 1 to 32 characters. */
  readonly shortName: string;
  readonly title: string;
  readonly start: CivilDate;
  readonly end: CivilDate;
  readonly sortKey: string;
  /** When it was marked as reached. */
  readonly doneAtUtc: number | null;
}

export interface MilestoneDraft {
  readonly shortName: string;
  readonly title?: string;
  readonly start: CivilDate;
  readonly end: CivilDate;
}

/** A milestone must sit inside its project's dates (§6.1 containment). */
export function validateMilestoneDraft(
  d: MilestoneDraft,
  project: ProjectDates,
): Result<MilestoneDraft, ValidationError> {
  const shortName = d.shortName.trim();
  if (shortName.length < 1 || shortName.length > 32)
    return err(validation('shortName', 'name must be 1 to 32 characters'));
  if ((d.title ?? '').length > 200) return err(validation('title', 'title is too long'));
  if (d.start > d.end) return err(validation('dates', 'start must not be after end'));
  if (d.start < project.start || (project.end !== null && d.end > project.end))
    return err(validation('dates', "a milestone must fit inside its project's dates"));
  return ok({ ...d, shortName, title: (d.title ?? '').trim() });
}
