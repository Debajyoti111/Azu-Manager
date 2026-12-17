import { useEffect, useRef, useState, useSyncExternalStore, type SyntheticEvent } from 'react';
import { consentPlan } from '@azu/core';
import type { AccountResult, CloudSyncApi, SyncChoice, SyncCounts } from '../api.js';
import { useApp } from '../context.js';
import { ConsentPanel } from './parts.js';

type Step =
  | { readonly kind: 'idle' }
  | { readonly kind: 'signing' }
  | { readonly kind: 'key' }
  | { readonly kind: 'choose'; readonly mine: SyncCounts; readonly theirs: SyncCounts }
  | { readonly kind: 'confirm'; readonly items: number }
  | { readonly kind: 'leave' }
  | { readonly kind: 'working'; readonly text: string };

const WARNINGS = {
  use_other:
    "Replace everything on this device with the data in Google Drive? This device's data is saved on it first.",
  keep_this:
    "Replace everything in Google Drive with this device's data? What is in Google Drive now is deleted, and your other devices will ask what to keep.",
};

/** Settings → Sync → Google Drive (DESIGN.md §9.3). Hidden where cloud sync does not exist. */
export function CloudSection() {
  const { api } = useApp();
  return api.cloud ? <CloudPanel cloud={api.cloud} /> : null;
}

function CloudPanel({ cloud }: { readonly cloud: CloudSyncApi }) {
  const { api, refresh } = useApp();
  const view = useSyncExternalStore(
    (l) => cloud.subscribe(l),
    () => cloud.view(),
  );
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  if (view.state === 'loading' || view.state === 'unavailable') return null;

  const profile = api.profile();
  const blocked = !profile.hasPassword
    ? 'Set a password for this profile first, in Account above. Only profiles with a password can sync.'
    : !profile.hasRecoveryKey
      ? 'Make a recovery key first, with "Set up sync" above. It is what unlocks your data in Google Drive.'
      : null;

  const settle = (r: AccountResult) => {
    refresh();
    if (!live.current) return;
    setStep({ kind: 'idle' });
    // Once connected, a failed sync shows through the view; anything else shows here.
    setError(r.ok || r.code === 'cancelled' || cloud.view().state === 'ready' ? null : r.message);
  };
  const run = (next: Step, action: () => Promise<AccountResult>) => {
    setError(null);
    setStep(next);
    void action().then(settle);
  };
  const connect = () => {
    run({ kind: 'signing' }, () => cloud.connect());
  };
  const finish = (choice: SyncChoice) => {
    run({ kind: 'working', text: 'Syncing…' }, () => cloud.finish(choice));
  };
  const unlock = (recoveryKey: string) => {
    setError(null);
    setStep({ kind: 'working', text: 'Checking what is in Google Drive…' });
    void cloud.unlock(recoveryKey).then((r) => {
      if (!live.current) return;
      if (!r.ok) {
        setStep({ kind: 'key' });
        setError(r.message);
        return;
      }
      const { mine, theirs } = r.value;
      const plan = consentPlan(mine, theirs);
      if (plan.kind === 'choose') setStep({ kind: 'choose', mine, theirs });
      else if (plan.kind === 'confirm_send')
        setStep({ kind: 'confirm', items: mine.projects + mine.tasks + mine.notes });
      // Nothing here can be lost, so there is nothing to ask.
      else finish('merge');
    });
  };
  const idle = () => {
    setError(null);
    setStep({ kind: 'idle' });
  };

  return (
    <section className="azu-group" aria-labelledby="azu-cloud">
      <h2 id="azu-cloud" className="azu-group-title">
        Sync with Google Drive
      </h2>
      {view.state === 'disconnected' && step.kind === 'idle' && (
        <>
          <p className="azu-lead">
            Keep this profile the same on your phone and PC, on any network. Your data is encrypted
            before it leaves this device; Google cannot read it.
          </p>
          {blocked ? (
            <p className="azu-callout" role="note">
              {blocked}
            </p>
          ) : (
            <div className="azu-form">
              <button type="button" className="azu-button" onClick={connect}>
                Connect Google Drive
              </button>
            </div>
          )}
        </>
      )}
      {step.kind === 'signing' && (
        <div className="azu-form">
          <p role="status">Waiting for you to sign in to Google…</p>
          <button type="button" className="azu-text-button" onClick={() => void cloud.cancel()}>
            Cancel
          </button>
        </div>
      )}
      {view.state === 'setup' && step.kind === 'idle' && (
        <>
          <p className="azu-lead">Signed in as {view.account}. Sync has not started yet.</p>
          {blocked ? (
            <p className="azu-callout" role="note">
              {blocked}
            </p>
          ) : null}
          <div className="azu-form">
            {!blocked && (
              <button
                type="button"
                className="azu-button"
                onClick={() => {
                  setError(null);
                  setStep({ kind: 'key' });
                }}
              >
                Finish setup
              </button>
            )}
            <button
              type="button"
              className="azu-text-button"
              onClick={() => {
                setStep({ kind: 'leave' });
              }}
            >
              Disconnect
            </button>
          </div>
        </>
      )}
      {step.kind === 'key' && <RecoveryKeyAsk onSubmit={unlock} onCancel={idle} />}
      {step.kind === 'choose' && (
        <ConsentPanel
          mine={step.mine}
          theirs={step.theirs}
          otherName="Google Drive"
          title="This device and Google Drive both have data"
          warnings={WARNINGS}
          onChoose={(c) => {
            if (c) finish(c);
            else idle();
          }}
        />
      )}
      {step.kind === 'confirm' && (
        <div className="azu-form" role="alertdialog" aria-labelledby="azu-cloud-upload">
          <p id="azu-cloud-upload">
            Google Drive has no data for this profile yet. Upload {String(step.items)}{' '}
            {step.items === 1 ? 'item' : 'items'}, encrypted?
          </p>
          <div className="azu-actions">
            <button type="button" className="azu-text-button" onClick={idle}>
              Not now
            </button>
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                finish('merge');
              }}
            >
              Upload
            </button>
          </div>
        </div>
      )}
      {view.state === 'ready' && step.kind === 'idle' && (
        <>
          <p className="azu-lead">Syncing as {view.account}.</p>
          {view.error ? (
            <p className="azu-error" role="alert">
              {view.error.message}
            </p>
          ) : (
            <p className="azu-muted" role="status">
              {view.syncing
                ? 'Syncing…'
                : view.lastSyncedUtc === null
                  ? 'Not synced yet since the app opened.'
                  : `Last synced ${new Date(view.lastSyncedUtc).toLocaleTimeString()}.`}
            </p>
          )}
          <div className="azu-form">
            {view.error?.code === 'unauthorized' ? (
              <button type="button" className="azu-button" onClick={connect}>
                Sign in again
              </button>
            ) : (
              <button
                type="button"
                className="azu-button"
                disabled={view.syncing}
                onClick={() => void cloud.syncNow()}
              >
                Sync now
              </button>
            )}
            <button
              type="button"
              className="azu-text-button"
              onClick={() => {
                setStep({ kind: 'leave' });
              }}
            >
              Disconnect
            </button>
          </div>
        </>
      )}
      {step.kind === 'leave' && (
        <div className="azu-form" role="alertdialog" aria-labelledby="azu-cloud-leave">
          <p id="azu-cloud-leave">
            Stop syncing this profile with Google Drive? Your data stays on this device, and the
            encrypted copy stays in Google Drive.
          </p>
          <div className="azu-actions">
            <button type="button" className="azu-text-button" onClick={idle}>
              Cancel
            </button>
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                run({ kind: 'working', text: 'Disconnecting…' }, () => cloud.disconnect());
              }}
            >
              Disconnect
            </button>
          </div>
        </div>
      )}
      {step.kind === 'working' && <p role="status">{step.text}</p>}
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function RecoveryKeyAsk({
  onSubmit,
  onCancel,
}: {
  readonly onSubmit: (key: string) => void;
  readonly onCancel: () => void;
}) {
  const [key, setKey] = useState('');
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (key.trim() !== '') onSubmit(key);
  };
  return (
    <form className="azu-form" onSubmit={submit}>
      <label className="azu-field">
        <span>Your recovery key</span>
        <input
          autoFocus
          className="azu-input azu-mono"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
          }}
        />
      </label>
      <p className="azu-muted">
        It locks your data in Google Drive. If another device turned sync on, enter that
        device&apos;s recovery key. Without it, the copy in Google Drive cannot be read.
      </p>
      <div className="azu-actions">
        <button type="button" className="azu-text-button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="azu-button" disabled={key.trim() === ''}>
          Continue
        </button>
      </div>
    </form>
  );
}
