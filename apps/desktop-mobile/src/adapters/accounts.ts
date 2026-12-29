import { releaseBack } from './android-back.js';
import { invoke } from '@tauri-apps/api/core';
import {
  parseAvatar,
  parseStyle,
  type AccountProfile,
  type AccountResult,
  type AccountsApi,
  type AccountsState,
} from '@azu/ui';
import { tauriLanSync } from './lan-sync.js';

/**
 * Set before the restart that a switch causes: "1" shows the account list, an account id opens
 * that account (or its password screen) instead of the last one.
 */
export const PICK_FLAG = 'azu.pick-account';

interface RustError {
  readonly code: string;
  readonly message: string;
  readonly retryAfterMs?: number;
}

function asResult(e: unknown): AccountResult {
  const r = e as Partial<RustError> | null;
  if (r && typeof r.code === 'string' && typeof r.message === 'string')
    return {
      ok: false,
      code: r.code,
      message: r.message,
      ...(typeof r.retryAfterMs === 'number' ? { retryAfterMs: r.retryAfterMs } : {}),
    };
  return { ok: false, code: 'internal', message: String(e) };
}

async function attempt(run: () => Promise<unknown>): Promise<AccountResult> {
  try {
    await run();
    return { ok: true };
  } catch (e) {
    return asResult(e);
  }
}

/** The Rust side's answers are checked like any other input before the UI uses them. */
function profileOf(v: Record<string, unknown>): AccountProfile {
  return {
    id: String(v['id']),
    username: String(v['username']),
    nickname: String(v['nickname']),
    avatar: parseAvatar(v['avatar']),
    style: parseStyle(v['style']),
    hasPassword: v['hasPassword'] === true,
    profileId: String(v['profileId']),
    hasRecoveryKey: v['hasRecoveryKey'] === true,
  };
}

/** Accounts in Rust (accounts.rs): it checks passwords and opens only the chosen database. */
export const tauriAccounts: AccountsApi = {
  passwords: true,
  async state(): Promise<AccountsState> {
    const s = await invoke<{
      accounts: Record<string, unknown>[];
      current: string | null;
      lastUsed: string | null;
      hasEarlierData: boolean;
    }>('accounts_state');
    return { ...s, accounts: s.accounts.map(profileOf) };
  },
  create: (input) => attempt(() => invoke('account_create', { input })),
  open: (id, password) => attempt(() => invoke('account_open', { id, password })),
  update: (patch) => attempt(() => invoke('account_update', { patch })),
  setPassword: (current, next) => attempt(() => invoke('account_set_password', { current, next })),
  async createRecoveryKey(password) {
    try {
      return { ok: true, value: await invoke<string>('account_create_recovery_key', { password }) };
    } catch (e) {
      return asResult(e) as Extract<AccountResult, { ok: false }>;
    }
  },
  resetPassword: (id, recoveryKey, next) =>
    attempt(() => invoke('account_reset_password', { id, recoveryKey, next })),
  deleteAccount: (confirm, password) =>
    attempt(() => invoke('account_delete', { confirm, password })),
  lan: tauriLanSync(/Android/i.test(navigator.userAgent)).lan,
  switchAccount(id) {
    void invoke('account_close').finally(async () => {
      await releaseBack();
      sessionStorage.setItem(PICK_FLAG, id ?? '1');
      window.location.reload();
    });
  },
};
