import { err, ok, type Result } from '../result.js';
import { validation, type ValidationError } from '../errors.js';
import type { CivilDate } from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { SyncMeta } from './sync-meta.js';

export type ProjectStatus = 'active' | 'completed' | 'archived';

export interface ProjectDates {
  readonly start: CivilDate;
  /** null = ongoing project ("Health", "Home"): only the start bound applies (§6.1). */
  readonly end: CivilDate | null;
}

export interface Project extends SyncMeta {
  readonly id: EntityId;
  readonly title: string;
  readonly description: string;
  readonly dates: ProjectDates;
  readonly status: ProjectStatus;
  readonly colorToken: string;
  readonly iconToken: string;
  /** The attachment shown as the project's picture. */
  readonly coverId: EntityId | null;
  /** Project settings: whether the page has a Files tab, and diaries next to notes. */
  readonly attachmentsOn: boolean;
  readonly diariesOn: boolean;
}

/** What the project's settings page can change; a field left out keeps its value. */
export interface ProjectEdit {
  readonly title?: string;
  readonly description?: string;
  readonly dates?: ProjectDates;
  readonly status?: ProjectStatus;
  readonly attachmentsOn?: boolean;
  readonly diariesOn?: boolean;
}

export interface ProjectDraft {
  readonly title: string;
  readonly description?: string;
  readonly dates: ProjectDates;
  readonly colorToken?: string;
  readonly iconToken?: string;
}

export function validateProjectDraft(d: ProjectDraft): Result<ProjectDraft, ValidationError> {
  const title = d.title.trim();
  if (title.length < 1 || title.length > 200)
    return err(validation('title', 'title must be 1 to 200 characters'));
  if ((d.description ?? '').length > 20_000)
    return err(validation('description', 'description is too long'));
  if (d.dates.end !== null && d.dates.start > d.dates.end)
    return err(validation('dates', 'start must not be after end'));
  return ok({ ...d, title });
}
