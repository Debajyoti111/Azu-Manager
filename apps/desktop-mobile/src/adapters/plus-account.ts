import { invoke } from '@tauri-apps/api/core';
import type { PlusAccount, PlusReceipts } from '@azu/app-shell';

/** The Google account Plus goes through, over the Rust commands in cloud/plus.rs. */
export const tauriPlusAccount: PlusAccount = {
  status: () => invoke<{ available: boolean; account: string | null }>('plus_link_status'),
  connect: (test, receipt) => invoke<PlusReceipts>('plus_link_connect', { test, receipt }),
  read: () => invoke<PlusReceipts>('plus_link_read'),
  write: (test, receipt) => invoke('plus_link_write', { test, receipt }),
  forget: () => invoke('plus_link_forget'),
  cancel: () => invoke('plus_link_cancel'),
};
