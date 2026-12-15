import type { BackupsApi, RestoreOutcome } from '@azu/ui';
import type { PrefsPort } from '@azu/app-shell';
import type { WorkerDb } from './db/executor.js';

const LAST_KEY = 'azu.lastBackupUtc';
const PRE_RESTORE_PREFIX = 'azu-pre-restore-';
const KEEP_PRE_RESTORE = 3;

/** `azu-2026-12-12-1530.azubackup`, the same name the native apps use. */
export function backupFileName(nowUtc: number): string {
  const d = new Date(nowUtc);
  const p = (n: number) => String(n).padStart(2, '0');
  return `azu-${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.azubackup`;
}

/** A download through a temporary link: works in every browser without extra permission. */
function download(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 30_000);
}

/** Resolves null when the user closes the picker without choosing. */
function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.azubackup,application/zip';
    input.addEventListener('change', () => {
      resolve(input.files?.[0] ?? null);
    });
    input.addEventListener('cancel', () => {
      resolve(null);
    });
    input.click();
  });
}

/**
 * The copy of the current data kept before a restore (§9.2), in the origin's private file
 * system next to the database. The last three are kept.
 */
async function keepPreRestoreCopy(bytes: Uint8Array, nowUtc: number): Promise<void> {
  const dir = await navigator.storage.getDirectory();
  const file = await dir.getFileHandle(`${PRE_RESTORE_PREFIX}${String(nowUtc)}.azubackup`, {
    create: true,
  });
  const w = await file.createWritable();
  await w.write(new Blob([bytes.slice()]));
  await w.close();
  const names: string[] = [];
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys())
    if (name.startsWith(PRE_RESTORE_PREFIX)) names.push(name);
  names.sort();
  for (const old of names.slice(0, Math.max(0, names.length - KEEP_PRE_RESTORE)))
    await dir.removeEntry(old);
}

const MAX_FILE_BYTES = 256 << 20;

/** Browsers forget a chosen folder between visits, so the web has no automatic folder backups. */
export function webBackups(db: WorkerDb, prefs: PrefsPort, appVersion: string): BackupsApi {
  return {
    status: () => {
      const last = Number(prefs.get(LAST_KEY));
      return Promise.resolve({
        lastBackupUtc: Number.isFinite(last) && last > 0 ? last : null,
        folderSet: false,
      });
    },
    async exportNow() {
      const now = Date.now();
      download(await db.exportBackup(appVersion, now), backupFileName(now));
      prefs.set(LAST_KEY, String(now));
      return true;
    },
    async restore(): Promise<RestoreOutcome> {
      const file = await pickFile();
      if (!file) return { outcome: 'cancelled' };
      if (file.size > MAX_FILE_BYTES)
        return { outcome: 'failed', message: 'That file is too large to be a Questline backup.' };
      const bytes = new Uint8Array(await file.arrayBuffer());
      const now = Date.now();
      await keepPreRestoreCopy(await db.exportBackup(appVersion, now), now);
      try {
        const rows = await db.restoreBackup(bytes, now);
        return { outcome: 'restored', rows: Object.values(rows).reduce((a, b) => a + b, 0) };
      } catch (e) {
        if (e instanceof Error && e.cause === 'invalid_backup')
          return { outcome: 'failed', message: `This file is not a usable backup: ${e.message}` };
        throw e;
      }
    },
  };
}
