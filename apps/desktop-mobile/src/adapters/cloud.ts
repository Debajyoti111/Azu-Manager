import { invoke } from '@tauri-apps/api/core';
import type { CloudNativeStatus, CloudWire } from '@azu/app-shell';

type PullResult = Awaited<ReturnType<CloudWire['pull']>>;
type Unlocked = Awaited<ReturnType<CloudWire['unlock']>>;
type Connected = { next: boolean };

/** Cloud sync over the Rust commands in cloud.rs. */
export const tauriCloud: CloudWire = {
  status: () => invoke<CloudNativeStatus>('cloud_status'),
  connect: () => invoke<Connected>('cloud_connect'),
  connectProject: (project, email, secret, create) =>
    invoke<Connected>('cloud_connect_project', { project, email, secret, create }),
  sendCode: (project, email) => invoke('cloud_send_code', { project, email }),
  setupText: () => invoke<{ sql: string; rules: string }>('cloud_setup_text'),
  discardNext: () => invoke('cloud_discard_next'),
  commit: () => invoke<{ othersTold: boolean }>('cloud_commit'),
  cancel: () => invoke('cloud_cancel'),
  lookup: (next = false) => invoke<boolean>('cloud_lookup', { next }),
  newSyncKey: () => invoke<string>('cloud_new_sync_key'),
  unlock: (secret, next = false, password) =>
    invoke<Unlocked>('cloud_unlock', { secret, next, password: password ?? null }),
  addDeviceCode: (password) =>
    invoke<{ code: string; expiresAtMs: number }>('cloud_add_device_code', { password }),
  pull: (cursors, { next = false, leaving = false } = {}) =>
    invoke<PullResult>('cloud_pull', { cursors, next, leaving }),
  activate: (replace, next = false) => invoke<string>('cloud_activate', { replace, next }),
  backupLocal: () => invoke('cloud_backup_local'),
  push: (seq, payload, next = false) => invoke('cloud_push', { seq, payload, next }),
  changeKey: (password) => invoke<string>('cloud_change_key', { password }),
  confirmKey: () => invoke<string>('cloud_confirm_key'),
  replaceExposed: () => invoke<string>('cloud_replace_exposed'),
  checkKey: (secret) => invoke<boolean>('cloud_check_key', { secret }),
  dismissKeyNotice: () => invoke('cloud_dismiss_key_notice'),
  disconnect: () => invoke('cloud_disconnect'),
  deleteData: (confirm, password) => invoke('cloud_delete_data', { confirm, password }),
};
