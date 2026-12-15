/**
 * Which profile a sync or import talks to, and what the consent screen offers (DESIGN.md §9.3).
 * Pure rules shared by every transport.
 */

export interface ProfileIdentity {
  readonly profileId: string;
  /** Already normalised (lower case) by the accounts registry. */
  readonly username: string;
}

export interface LocalProfile extends ProfileIdentity {
  readonly hasPassword: boolean;
}

export type ProfileMatch =
  /** Same profile on both devices: normal sync. */
  | { readonly kind: 'same'; readonly local: LocalProfile }
  /** Nothing like it here: import creates it with the same `profileId`. */
  | { readonly kind: 'new' }
  /** Same username, different `profileId`: refused, never merged into the wrong profile. */
  | { readonly kind: 'similar_exists'; readonly message: string }
  /** Same `profileId` under another username: the registries disagree; refused. */
  | { readonly kind: 'mismatch'; readonly message: string };

export const SIMILAR_PROFILE_MESSAGE = 'A similar profile already exists on this device';

/** Passwords are per device and never synced, so they are not part of the match. */
export function matchProfile(
  incoming: ProfileIdentity,
  local: readonly LocalProfile[],
): ProfileMatch {
  const byId = local.find((p) => p.profileId === incoming.profileId);
  if (byId) {
    return byId.username === incoming.username
      ? { kind: 'same', local: byId }
      : { kind: 'mismatch', message: 'This profile has a different username on this device.' };
  }
  if (local.some((p) => p.username === incoming.username)) {
    return { kind: 'similar_exists', message: SIMILAR_PROFILE_MESSAGE };
  }
  return { kind: 'new' };
}

export type SyncBlocker = 'no_password' | 'no_recovery_key';

/** Sync and import only for password-locked profiles with a saved recovery key. */
export function syncBlocker(p: {
  readonly hasPassword: boolean;
  readonly hasRecoveryKey: boolean;
}): SyncBlocker | null {
  if (!p.hasPassword) return 'no_password';
  if (!p.hasRecoveryKey) return 'no_recovery_key';
  return null;
}

export interface SideCounts {
  readonly projects: number;
  readonly tasks: number;
  readonly notes: number;
  readonly attachments: number;
  /** UTC ms of the newest change, `null` when the side is empty. */
  readonly newestChangeUtc: number | null;
}

export type ConsentChoice = 'merge' | 'use_other' | 'keep_this';

export type ConsentPlan =
  /** Both sides have data: the user picks; Merge is the default. */
  | { readonly kind: 'choose'; readonly choices: readonly ConsentChoice[] }
  /** Only this device has data: one confirm to send it. */
  | { readonly kind: 'confirm_send' }
  /** Only the other device has data: apply with no question, nothing local can be lost. */
  | { readonly kind: 'apply_silently' }
  | { readonly kind: 'nothing_to_do' };

const isEmpty = (c: SideCounts): boolean => c.projects + c.tasks + c.notes + c.attachments === 0;

export function consentPlan(local: SideCounts, other: SideCounts): ConsentPlan {
  const l = isEmpty(local);
  const o = isEmpty(other);
  if (l && o) return { kind: 'nothing_to_do' };
  if (l) return { kind: 'apply_silently' };
  if (o) return { kind: 'confirm_send' };
  return { kind: 'choose', choices: ['merge', 'use_other', 'keep_this'] };
}
