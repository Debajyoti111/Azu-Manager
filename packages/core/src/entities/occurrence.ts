import type { CivilDate } from '../value-objects/civil-date.js';
import type { EntityId } from '../value-objects/entity-id.js';
import type { SyncMeta } from './sync-meta.js';

/** One per (task, day) of a habit. No row means "not done yet"; un-checking writes a tombstone. */
export interface TaskOccurrence extends SyncMeta {
  readonly id: EntityId;
  readonly taskId: EntityId;
  readonly occurrenceDate: CivilDate;
  readonly state: 'done' | 'skipped';
  readonly completedAtUtc: number;
}
