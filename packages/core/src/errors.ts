import type { Result } from './result.js';

export interface ValidationError {
  readonly kind: 'validation';
  readonly field: string;
  readonly message: string;
}

export interface RangeConflict {
  readonly entityId: string;
  readonly reason: string;
}

export interface RangeConflictError {
  readonly kind: 'range_conflict';
  readonly conflicts: readonly RangeConflict[];
}

export interface NotFoundError {
  readonly kind: 'not_found';
  readonly entity: string;
  readonly id: string;
}

/** A task can only be done when its subtasks are; the caller may ask to finish them too. */
export interface OpenSubtasksError {
  readonly kind: 'open_subtasks';
  readonly subtasks: readonly string[];
}

/** The free version holds no more of these; nothing was made. */
export interface PlusNeededError {
  readonly kind: 'plus_needed';
  readonly what: 'projects' | 'diaries' | 'fileBytes';
  /** In bytes for `fileBytes`. */
  readonly limit: number;
}

export type DomainError =
  ValidationError | RangeConflictError | NotFoundError | OpenSubtasksError | PlusNeededError;

export const validation = (field: string, message: string): ValidationError => ({
  kind: 'validation',
  field,
  message,
});

/** Unwraps a Result the caller has already proven ok (tests, constants). Throws otherwise. */
export function unwrap<T, E>(r: Result<T, E>): T {
  if (r.ok) return r.value;
  throw new Error(`unwrap on error: ${JSON.stringify(r.error)}`);
}
