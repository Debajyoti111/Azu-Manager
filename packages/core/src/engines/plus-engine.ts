import { ATTACHMENT } from '../entities/attachment.js';
import type { PlusNeededError } from '../errors.js';

/**
 * Questline Plus: what each tier may do and who is on it. This table is the only place that
 * says what is free; the screens and the checks both read it.
 */
export interface PlanLimits {
  /** On one device. */
  readonly profiles: number;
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
  /** Every avatar and frame at any level, and a picture of one's own (looks-engine.ts). */
  readonly allLooks: boolean;
  /** AI assistants using the app. Only the Windows app has them. */
  readonly agentAccess: boolean;
}

/** At level 1; levels add to it, see `atLevel`. */
export const FREE_LIMITS: PlanLimits = {
  profiles: 1,
  projects: 2,
  diaries: 1,
  cloudSync: false,
  handwritingToText: false,
  fileBytes: 20 * 1024 * 1024,
  historyDays: 14 * 7,
  allStyles: false,
  allLooks: false,
  agentAccess: false,
};

export const PLUS_LIMITS: PlanLimits = {
  profiles: Infinity,
  projects: Infinity,
  diaries: Infinity,
  cloudSync: true,
  handwritingToText: true,
  fileBytes: ATTACHMENT.maxTotal,
  historyDays: 53 * 7,
  allStyles: true,
  allLooks: true,
  agentAccess: true,
};

/** Where Plus is still to come (Windows): the free version, with online sync left on. */
export const TO_COME_LIMITS: PlanLimits = { ...FREE_LIMITS, cloudSync: true };

/** Each of these levels adds one project and one diary to the free version. */
export const REWARD_LEVELS = [10, 20, 30] as const;

/** From this level on, Plus costs less, where the store has the offer (docs/PLUS.md). */
export const PLUS_DISCOUNT = { level: 30, percent: 30 } as const;

export const rewardsAt = (level: number): number => REWARD_LEVELS.filter((l) => l <= level).length;

/** A plan's limits with what this level has unlocked. */
export const atLevel = (limits: PlanLimits, level: number): PlanLimits => ({
  ...limits,
  projects: limits.projects + rewardsAt(level),
  diaries: limits.diaries + rewardsAt(level),
});

/** After Plus ends, such as by a refund, everything keeps working this long. */
export const GRACE_DAYS = 7;
const DAY_MS = 86_400_000;

/** Kept on the device once someone has Plus, so that it also works offline. */
export interface PlusRecord {
  /** When the store first said it was gone; null while they have it. */
  readonly endedUtc: number | null;
}

export type PlusState =
  /** `lapsed`: had Plus before. */
  | { readonly kind: 'free'; readonly lapsed: boolean }
  | { readonly kind: 'plus' }
  | { readonly kind: 'grace'; readonly untilUtc: number };

/** Keeps the store's answer. Call it only with an answer: no answer changes nothing. */
export function recordPlus(
  before: PlusRecord | null,
  owned: boolean,
  nowUtc: number,
): PlusRecord | null {
  if (owned) return { endedUtc: null };
  return before?.endedUtc === null ? { endedUtc: nowUtc } : before;
}

export function plusState(record: PlusRecord | null, nowUtc: number): PlusState {
  if (!record) return { kind: 'free', lapsed: false };
  if (record.endedUtc === null) return { kind: 'plus' };
  const untilUtc = record.endedUtc + GRACE_DAYS * DAY_MS;
  return nowUtc < untilUtc ? { kind: 'grace', untilUtc } : { kind: 'free', lapsed: true };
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
