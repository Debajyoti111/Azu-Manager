import { invoke } from '@tauri-apps/api/core';
import type { BackupsApi, BackupStatus, RestoreOutcome } from '@azu/ui';

interface RustStatus {
  readonly lastBackupUtc: number | null;
  readonly lastBackupVersion: string | null;
  readonly folderSet: boolean;
  readonly appVersion: string;
}

type RustRestore =
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'locked' }
  | { readonly outcome: 'restored'; readonly report: { readonly rows: Record<string, number> } };

/** "azu-2026-12-09.azubackup" in the user's own calendar. */
export function backupFileName(nowMs: number, prefix = 'azu'): string {
  const d = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${prefix}-${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.azubackup`;
}

const rustStatus = () => invoke<RustStatus>('backup_status');

const errorMessage = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'message' in e ? String(e.message) : String(e);

async function restoreWith(call: () => Promise<RustRestore>): Promise<RestoreOutcome> {
  try {
    const r = await call();
    if (r.outcome !== 'restored') return { outcome: r.outcome };
    const rows = Object.values(r.report.rows).reduce((a, b) => a + b, 0);
    return { outcome: 'restored', rows };
  } catch (e) {
    return { outcome: 'failed', message: errorMessage(e) };
  }
}

/** The Rust backup commands behind the screens' port (§9.2). */
export const tauriBackups: BackupsApi = {
  status: async (): Promise<BackupStatus> => {
    const s = await rustStatus();
    return { lastBackupUtc: s.lastBackupUtc, folderSet: s.folderSet };
  },
  exportNow: async () =>
    (await invoke<{ saved: boolean }>('backup_export', { name: backupFileName(Date.now()) })).saved,
  restore: () => restoreWith(() => invoke<RustRestore>('backup_import')),
  unlock: (secret) => restoreWith(() => invoke<RustRestore>('backup_unlock', { secret })),
  pickFolder: () => invoke<boolean>('backup_pick_folder'),
};

const DAY = 86_400_000;

/**
 * The automatic backup into the picked folder (§11.1 item 7): once after a new app version
 * starts (migrations have already succeeded by then), and at most once a day otherwise.
 * "After changes" is approximated by "the app was opened", which is when changes happen.
 */
export async function autoBackupIfDue(nowMs: number): Promise<boolean> {
  const s = await rustStatus();
  if (!s.folderSet) return false;
  const newVersion = s.lastBackupVersion !== null && s.lastBackupVersion !== s.appVersion;
  const stale = s.lastBackupUtc === null || nowMs - s.lastBackupUtc >= DAY;
  if (!newVersion && !stale) return false;
  await invoke('backup_to_folder', { name: backupFileName(nowMs, 'azu-auto') });
  return true;
}
