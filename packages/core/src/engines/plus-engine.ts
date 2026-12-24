import { ATTACHMENT } from '../entities/attachment.js';
import type { PlusNeededError } from '../errors.js';

/**
 * Questline Plus: what each tier may do and who is on it. This table is the only place that
 * says what is free; the screens and the checks both read it.
 */
export interface PlanLimits {
  readonly projects: number;
  readonly diaries: number;
  /** Google Drive, Supabase and Firebase. Wi-Fi sync and backups are free for everyone. */
  readonly cloudSync: boolean;
  readonly handwritingToText: boolean;
  /** What all files and pictures of a profile may take, in bytes. */
  readonly fileBytes: number;
  /** How far back the activity history goes. */
  readonly historyDays: number;
  /** Every style of the app; without it Neon, and the one a profile already has. */
  readonly allStyles: boolean;
  /** AI assistants using the app. Only the Windows app has them, and Plus is not sold there yet. */
  readonly agentAccess: boolean;
}

export const FREE_LIMITS: PlanLimits = {
  projects: 5,
  diaries: 1,
  cloudSync: false,
  handwritingToText: false,
  fileBytes: 20 * 1024 * 1024,
  historyDays: 14 * 7,
  allStyles: false,
  agentAccess: false,
};

export const PLUS_LIMITS: PlanLimits = {
  projects: Infinity,
  diaries: Infinity,
  cloudSync: true,
  handwritingToText: true,
  fileBytes: ATTACHMENT.maxTotal,
  historyDays: 53 * 7,
  allStyles: true,
  agentAccess: true,
};

/** After Plus ends everything keeps working this long. */
export const GRACE_DAYS = 7;
/** A subscription the store could not confirm for this long no longer counts. */
export const UNCONFIRMED_DAYS = 30;
const DAY_MS = 86_400_000;

/** What the store says this person has. */
export interface PlusOwned {
  readonly lifetime: boolean;
  /** `renews` is false once it is cancelled and only runs to its end. */
  readonly subscription: { readonly renews: boolean } | null;
}

/** The last answers of the store, kept on the device so that Plus also works offline. */
export interface PlusRecord {
  readonly owned: PlusOwned;
  readonly confirmedUtc: number;
  /** When the store first said it was gone. */
  readonly endedUtc: number | null;
}

export type PlusState =
  /** `lapsed`: had Plus before. */
  | { readonly kind: 'free'; readonly lapsed: boolean }
  | ({ readonly kind: 'plus' } & PlusOwned)
  | { readonly kind: 'grace'; readonly untilUtc: number };

/** Keeps the store's answer. Call it only with an answer: no answer changes nothing. */
export function recordPlus(
  before: PlusRecord | null,
  owned: PlusOwned | null,
  nowUtc: number,
): PlusRecord | null {
  if (owned && (owned.lifetime || owned.subscription))
    return { owned, confirmedUtc: nowUtc, endedUtc: null };
  if (before?.endedUtc !== null) return before;
  return { ...before, endedUtc: nowUtc };
}

export function plusState(record: PlusRecord | null, nowUtc: number): PlusState {
  if (!record) return { kind: 'free', lapsed: false };
  if (record.endedUtc !== null) {
    const untilUtc = record.endedUtc + GRACE_DAYS * DAY_MS;
    return nowUtc < untilUtc ? { kind: 'grace', untilUtc } : { kind: 'free', lapsed: true };
  }
  if (!record.owned.lifetime && nowUtc - record.confirmedUtc > UNCONFIRMED_DAYS * DAY_MS)
    return { kind: 'free', lapsed: true };
  return { kind: 'plus', ...record.owned };
}

export const limitsOf = (state: PlusState): PlanLimits =>
  state.kind === 'free' ? FREE_LIMITS : PLUS_LIMITS;

/**
 * Null when `adding` more fits, or when Plus has no more room either. What is over the limit
 * already is never touched.
 */
export function needsPlus(
  limits: PlanLimits,
  what: PlusNeededError['what'],
  have: number,
  adding = 1,
): PlusNeededError | null {
  return have + adding <= limits[what] || limits[what] >= PLUS_LIMITS[what]
    ? null
    : { kind: 'plus_needed', what, limit: limits[what] };
}
