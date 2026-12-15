import { compareHlc, type Hlc } from '../value-objects/hlc.js';

/**
 * One row of another device's `sync_changelog`, as carried in an op file (DESIGN.md §9.3).
 * The transport (Wi-Fi now, Drive later) only moves these; it never interprets them.
 */
export interface SyncOp {
  readonly entityType: string;
  readonly entityId: string;
  readonly operation: 'upsert' | 'delete';
  /** Changed fields only. Empty for a delete. */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly hlc: Hlc;
  readonly originDeviceId: string;
}

export interface FieldValue {
  readonly value: unknown;
  readonly hlc: Hlc;
  readonly originDeviceId: string;
}

/** What the engine knows of one row: each field with the HLC that last wrote it. */
export interface EntityState {
  readonly fields: Readonly<Record<string, FieldValue>>;
  readonly deletedHlc: Hlc | null;
}

export type EntityKey = `${string}:${string}`;
export const entityKey = (entityType: string, entityId: string): EntityKey =>
  `${entityType}:${entityId}`;

export type MergeConflict =
  /** An edit newer than the delete: the row stays deleted until the user decides. */
  | { readonly kind: 'edited_after_delete'; readonly key: EntityKey; readonly op: SyncOp }
  /** Both sides changed the same long text since the last sync; the loser becomes a copy. */
  | {
      readonly kind: 'text_conflict';
      readonly key: EntityKey;
      readonly field: string;
      readonly kept: FieldValue;
      readonly lost: FieldValue;
    };

export interface MergeOptions {
  /** Fields whose losing side is kept as a conflicted copy instead of dropped. */
  readonly longTextFields: ReadonlySet<string>;
  /** Highest HLC both devices had seen at the last sync; `null` on a first sync. */
  readonly lastSyncHlc: Hlc | null;
}

export interface MergeResult {
  readonly state: ReadonlyMap<EntityKey, EntityState>;
  /** Rows whose stored values changed and must be written. */
  readonly touched: ReadonlySet<EntityKey>;
  readonly conflicts: readonly MergeConflict[];
}

const EMPTY: EntityState = { fields: {}, deletedHlc: null };

const newerThan = (h: Hlc, base: Hlc | null): boolean => base === null || compareHlc(h, base) > 0;

/**
 * Field-level last-writer-wins ordered by HLC (DESIGN.md §9.3). Pure and order-independent:
 * applying the same ops in any order, or twice, gives the same state, so a retried or
 * partial transfer is safe. Remote ops are never rejected; invariant checks run afterwards.
 */
export function mergeOps(
  current: ReadonlyMap<EntityKey, EntityState>,
  ops: readonly SyncOp[],
  options: MergeOptions,
): MergeResult {
  const state = new Map(current);
  const touched = new Set<EntityKey>();
  const conflicts: MergeConflict[] = [];
  // Sorting makes "edited after delete" independent of arrival order.
  const sorted = [...ops].sort((a, b) => compareHlc(a.hlc, b.hlc));

  for (const op of sorted) {
    const key = entityKey(op.entityType, op.entityId);
    const before = state.get(key) ?? EMPTY;

    if (op.operation === 'delete') {
      if (before.deletedHlc !== null && compareHlc(before.deletedHlc, op.hlc) >= 0) continue;
      state.set(key, { ...before, deletedHlc: op.hlc });
      touched.add(key);
      continue;
    }

    const fields: Record<string, FieldValue> = { ...before.fields };
    let changed = false;
    for (const [name, value] of Object.entries(op.fields)) {
      const incoming: FieldValue = { value, hlc: op.hlc, originDeviceId: op.originDeviceId };
      const existing = fields[name];
      const cmp = existing ? compareHlc(incoming.hlc, existing.hlc) : 1;
      if (cmp === 0) continue; // Same write seen twice.
      const [winner, loser] = cmp > 0 ? [incoming, existing] : [existing as FieldValue, incoming];
      if (
        loser &&
        options.longTextFields.has(name) &&
        loser.originDeviceId !== winner.originDeviceId &&
        loser.value !== winner.value &&
        newerThan(loser.hlc, options.lastSyncHlc) &&
        newerThan(winner.hlc, options.lastSyncHlc)
      ) {
        conflicts.push({ kind: 'text_conflict', key, field: name, kept: winner, lost: loser });
      }
      if (cmp > 0) {
        fields[name] = incoming;
        changed = true;
      }
    }

    if (before.deletedHlc !== null && compareHlc(op.hlc, before.deletedHlc) > 0) {
      conflicts.push({ kind: 'edited_after_delete', key, op });
    }
    if (changed) {
      state.set(key, { fields, deletedHlc: before.deletedHlc });
      touched.add(key);
    }
  }
  return { state, touched, conflicts };
}
