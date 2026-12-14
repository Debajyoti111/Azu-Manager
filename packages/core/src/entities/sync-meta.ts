import type { EntityId } from '../value-objects/entity-id.js';
import type { Hlc } from '../value-objects/hlc.js';

/** Shared by every mutable entity (DESIGN.md §4.2). `hlc` orders writes; timestamps are for display. */
export interface SyncMeta {
  readonly createdAtUtc: number;
  readonly updatedAtUtc: number;
  readonly deletedAtUtc: number | null;
  readonly hlc: Hlc;
  readonly deletedByCascadeOf: EntityId | null;
}

export function newSyncMeta(nowUtcMs: number, hlc: Hlc): SyncMeta {
  return {
    createdAtUtc: nowUtcMs,
    updatedAtUtc: nowUtcMs,
    deletedAtUtc: null,
    hlc,
    deletedByCascadeOf: null,
  };
}
