import { invoke } from '@tauri-apps/api/core';
import type { CloudNativeStatus, CloudWire } from '@azu/app-shell';

type PullResult = Awaited<ReturnType<CloudWire['pull']>>;

/** Cloud sync over the Rust commands in cloud.rs. */
export const tauriCloud: CloudWire = {
  status: () => invoke<CloudNativeStatus>('cloud_status'),
  connect: () => invoke('cloud_connect'),
  cancel: () => invoke('cloud_cancel'),
  unlock: (recoveryKey) => invoke('cloud_unlock', { recoveryKey }),
  pull: (cursors) => invoke<PullResult>('cloud_pull', { cursors }),
  activate: (replace) => invoke<string>('cloud_activate', { replace }),
  backupLocal: () => invoke('cloud_backup_local'),
  push: (seq, payload) => invoke('cloud_push', { seq, payload }),
  disconnect: () => invoke('cloud_disconnect'),
};
