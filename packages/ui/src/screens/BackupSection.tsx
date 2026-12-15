import { useEffect, useState } from 'react';
import type { BackupStatus, RestoreOutcome } from '../api.js';
import { useApp } from '../context.js';

const DAY = 86_400_000;

export function daysSince(utc: number | null, now: number): number | null {
  return utc === null ? null : Math.max(0, Math.floor((now - utc) / DAY));
}

export function lastBackupText(days: number | null): string {
  if (days === null) return 'No backup yet';
  if (days === 0) return 'Last backup: today';
  return days === 1 ? 'Last backup: yesterday' : `Last backup: ${String(days)} days ago`;
}

/**
 * Backups in Profile (§9.2, §11.1 item 7). Restore asks first, because it
 * replaces everything; the app keeps a copy of the current data before it does.
 */
export function BackupSection() {
  const { api, refresh, now } = useApp();
  const backups = api.backups;
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [secret, setSecret] = useState('');

  useEffect(() => {
    let live = true;
    backups?.status().then(
      (s) => {
        if (live) setStatus(s);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [backups, message]);

  if (!backups) return null;

  const restored = (r: RestoreOutcome): string | null => {
    setLocked(r.outcome === 'locked');
    if (r.outcome === 'restored') {
      setSecret('');
      refresh();
    }
    switch (r.outcome) {
      case 'cancelled':
        return null;
      case 'locked':
        return null;
      case 'restored':
        return `Restored ${String(r.rows)} items.`;
      case 'failed':
        return `That file could not be restored: ${r.message}. Nothing was changed.`;
    }
  };

  const act = (label: string, f: () => Promise<string | null>) => () => {
    setBusy(true);
    setMessage(null);
    f().then(
      (m) => {
        setBusy(false);
        setMessage(m);
      },
      (e: unknown) => {
        setBusy(false);
        setMessage(`${label} failed: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  };

  return (
    <section className="azu-group" aria-labelledby="azu-backups">
      <h2 id="azu-backups" className="azu-group-title">
        Backups
      </h2>
      <p>{lastBackupText(daysSince(status?.lastBackupUtc ?? null, now()))}</p>
      <p className="azu-muted">
        Your data lives only on this device. A backup file is the copy that survives a lost or reset
        device.
      </p>
      <div className="azu-form">
        <button
          type="button"
          className="azu-button"
          disabled={busy}
          onClick={act('Export', async () =>
            (await backups.exportNow()) ? 'Backup saved.' : null,
          )}
        >
          Export backup
        </button>
        {backups.pickFolder && (
          <button
            type="button"
            className="azu-text-button"
            disabled={busy}
            onClick={act('Choosing a folder', async () =>
              (await backups.pickFolder?.())
                ? 'Questline will save a backup there every day you make changes.'
                : null,
            )}
          >
            {status?.folderSet ? 'Change backup folder' : 'Pick a backup folder'}
          </button>
        )}
        {locked && backups.unlock && (
          <form
            className="azu-form"
            onSubmit={(e) => {
              e.preventDefault();
              const unlock = backups.unlock;
              if (!unlock || !secret) return;
              act('Restore', async () => {
                const r = await unlock(secret);
                // A wrong secret keeps the backup waiting, so keep the field open.
                if (r.outcome === 'failed' && /does not open/.test(r.message)) {
                  setLocked(true);
                  return 'That password or recovery key does not open this backup.';
                }
                return restored(r);
              })();
            }}
          >
            <p>
              This backup is locked. Enter the password of the profile that made it, or its recovery
              key.
            </p>
            <label className="azu-field">
              <span>Password or recovery key</span>
              <input
                type="password"
                autoComplete="off"
                className="azu-input"
                value={secret}
                onChange={(e) => {
                  setSecret(e.target.value);
                }}
              />
            </label>
            <div className="azu-actions">
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  setLocked(false);
                  setSecret('');
                }}
              >
                Cancel
              </button>
              <button type="submit" className="azu-button" disabled={busy || !secret}>
                Unlock and restore
              </button>
            </div>
          </form>
        )}
        {confirming ? (
          <div role="alertdialog" aria-labelledby="azu-restore-q" className="azu-hero">
            <p id="azu-restore-q">
              Replace everything on this device with the backup you pick? Your current data is saved
              on the device first.
            </p>
            <div className="azu-actions">
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  setConfirming(false);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="azu-button"
                disabled={busy}
                onClick={act('Restore', async () => {
                  setConfirming(false);
                  return restored(await backups.restore());
                })}
              >
                Choose backup and replace
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="azu-text-button azu-danger"
            onClick={() => {
              setConfirming(true);
            }}
          >
            Restore from backup…
          </button>
        )}
      </div>
      {message && (
        <p role="status" className="azu-muted">
          {message}
        </p>
      )}
    </section>
  );
}
