import type { AccountResult } from '@azu/ui';

/** Receipts found in the signed-in Google account: untrusted text (plus-receipt.ts). */
export interface PlusReceipts {
  readonly play: string | null;
  readonly test: string | null;
}

/**
 * The Google account that takes Plus from the phone to Windows (Rust `plus_link_*`). It belongs
 * to the device and is separate from the one that syncs. Calls reject with `{ code, message }`.
 */
export interface PlusAccount {
  status(): Promise<{ readonly available: boolean; readonly account: string | null }>;
  /** Asks for an account. The phone leaves `receipt` there; Windows passes null. */
  connect(test: boolean, receipt: string | null): Promise<PlusReceipts>;
  read(): Promise<PlusReceipts>;
  /** Replaces this phone's receipt, or takes it back with null. */
  write(test: boolean, receipt: string | null): Promise<void>;
  forget(): Promise<void>;
  cancel(): Promise<void>;
}

const MESSAGES: Readonly<Partial<Record<string, string>>> = {
  offline: 'Google could not be reached. Check your connection and try again.',
  timeout: 'Google did not answer in time. Try again.',
  cancelled: 'The sign-in was stopped.',
  unauthorized:
    'Google did not let Questline in. Sign in again, and allow the access Questline asks for.',
  quota: 'This Google account has no space left. Free some, then try again.',
  unsupported: 'Google sign-in is not set up in this build of Questline.',
};

export function linkFailure(e: unknown): Extract<AccountResult, { ok: false }> {
  const raw = (e as { code?: unknown } | null)?.code;
  const code = typeof raw === 'string' ? raw : 'internal';
  return {
    ok: false,
    code,
    message: MESSAGES[code] ?? 'That did not work. Try again in a moment.',
  };
}
