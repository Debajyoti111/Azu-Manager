import type { EntityId } from '../value-objects/entity-id.js';
import type { SyncMeta } from './sync-meta.js';

export interface Subtask extends SyncMeta {
  readonly id: EntityId;
  readonly taskId: EntityId;
  readonly text: string;
  readonly isDone: boolean;
  readonly sortKey: string;
}
