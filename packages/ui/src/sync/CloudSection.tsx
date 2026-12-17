import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { consentPlan } from '@azu/core';
import type {
  AccountResult,
  CloudDeviceCode,
  CloudSyncApi,
  SyncChoice,
  SyncCounts,
} from '../api.js';
import { useApp } from '../context.js';
import { pendingText, useCloudView } from './cloud-view.js';
import { SyncProgress, useShownActivity } from './SyncProgress.js';
import { ConsentPanel, PasswordAsk } from './parts.js';

type Step =
  | { readonly kind: 'idle' }
  | { readonly kind: 'signing' }
  | { readonly kind: 'key'; readonly found: boolean }
  | {
      readonly kind: 'choose';
      readonly mine: SyncCounts;
      readonly theirs: SyncCounts;
      readonly canReplace: boolean;
    }
  | { readonly kind: 'confirm'; readonly items: number }
  | { readonly kind: 'leave' }
  | { readonly kind: 'add' }
  | { readonly kind: 'code'; readonly code: CloudDeviceCode }
  | { readonly kind: 'working'; readonly text: string; readonly moving?: 'download' | 'upload' };

const WARNINGS = {
  use_other:
    "Replace everything on this device with the data in Google Drive? This device's data is saved on it first.",
  keep_this:
    "Replace everything in Google Drive with this device's data? What is in Google Drive now is deleted, and your other devices will ask what to keep.",
};

/** Settings → Google Drive sync (DESIGN.md §9.3). Hidden where cloud sync does not exist. */
export function CloudSection() {
  const { api } = useApp();
  return api.cloud ? <CloudPanel cloud={api.cloud} /> : null;
}

function CloudPanel({ cloud }: { readonly cloud: CloudSyncApi }) {
  const { api, refresh } = useApp();
  const view = useCloudView(cloud);
  const activity = useShownActivity(view.state === 'ready' ? view.activity : null);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
    ? 'First set a password for this profile, in Account.'
    : !profile.hasRecoveryKey
      ? 'First make a recovery key, with "Set up sync" above.'
      : null;

  const go = (next: Step) => {
    setError(null);
    setStep(next);
  };
  const idle = () => {
    go({ kind: 'idle' });
  };
  const settle = (r: AccountResult) => {
    refresh();
    if (!live.current) return;
    setStep({ kind: 'idle' });
    // Once connected, a failed sync shows through the view; anything else shows here.
    setError(r.ok || r.code === 'cancelled' || cloud.view().state === 'ready' ? null : r.message);
  };
  const run = (next: Step, action: () => Promise<AccountResult>) => {
    go(next);
    void action().then(settle);
  };
  const connect = () => {
    run({ kind: 'signing' }, () => cloud.connect());
  };
  const finish = (choice: SyncChoice) => {
    run({ kind: 'working', text: 'Syncing…', moving: 'upload' }, () => cloud.finish(choice));
  };
  const look = () => {
    go({ kind: 'working', text: 'Checking Google Drive…', moving: 'download' });
    void cloud.lookup().then((r) => {
      if (!live.current) return;
      if (r.ok) go({ kind: 'key', found: r.value });
      else settle(r);
    });
  };
  const unlock = (secret: string, found: boolean) => {
    go({ kind: 'working', text: 'Checking…', moving: 'download' });
    void cloud.unlock(secret).then((r) => {
      if (!live.current) return;
      if (!r.ok) {
        setStep({ kind: 'key', found });
        setError(r.message);
        return;
      }
      const { mine, theirs, canReplace } = r.value;
      const plan = consentPlan(mine, theirs);
      if (plan.kind === 'choose') go({ kind: 'choose', mine, theirs, canReplace });
      else if (plan.kind === 'confirm_send')
        go({ kind: 'confirm', items: mine.projects + mine.tasks + mine.notes });
      // Nothing here can be lost, so there is nothing to ask.
      else finish('merge');
    });
  };
  const makeCode = (password: string) => {
    setBusy(true);
    setError(null);
    void cloud.addDeviceCode(password).then((r) => {
      if (!live.current) return;
      setBusy(false);
      if (r.ok) go({ kind: 'code', code: r.value });
      else setError(r.message);
    });
  };

  const more = (items: ReactNode) => (
    <details className="azu-more">
      <summary>More</summary>
      <div className="azu-form">{items}</div>
    </details>
  );
  const disconnect = (
    <button
      type="button"
      className="azu-text-button"
      onClick={() => {
        go({ kind: 'leave' });
      }}
    >
      Disconnect
    </button>
  );

  return (
    <section className="azu-group azu-cloud" aria-labelledby="azu-cloud">
      <h2 id="azu-cloud" className="azu-group-title">
        Google Drive sync
      </h2>

      {step.kind === 'idle' && view.state === 'disconnected' && (
        <>
          <p className="azu-lead">Keep your phone and PC the same. Encrypted before it leaves.</p>
          <div className="azu-form">
            <button type="button" className="azu-button" onClick={connect}>
              Sign in with Google
            </button>
          </div>
        </>
      )}

      {step.kind === 'idle' && view.state === 'signin_needed' && (
        <>
          <p className="azu-lead">Sign in with Google to keep syncing.</p>
          <p className="azu-muted azu-cloud-account">Use {view.account}</p>
          <div className="azu-form">
            <button type="button" className="azu-button" onClick={connect}>
              Sign in with Google
            </button>
          </div>
          {more(disconnect)}
        </>
      )}

      {step.kind === 'idle' && view.state === 'setup' && (
        <>
          <p className="azu-lead">One more step to start syncing.</p>
          <p className="azu-muted azu-cloud-account">Signed in as {view.account}</p>
          {blocked ? (
            <p className="azu-callout" role="note">
              {blocked}
            </p>
          ) : (
            <div className="azu-form">
              <button type="button" className="azu-button" onClick={look}>
                Finish setup
              </button>
            </div>
          )}
          {more(disconnect)}
        </>
      )}

      {step.kind === 'idle' && view.state === 'ready' && (
        <>
          <p className="azu-muted azu-cloud-account">{view.account}</p>
          {activity ? (
            <SyncProgress activity={activity} />
          ) : view.error ? (
            <p className="azu-error" role="alert">
              {view.error.message}
            </p>
          ) : (
            <p className="azu-lead" role="status">
              {view.syncing
                ? 'Syncing…'
                : view.pending > 0
                  ? pendingText(view.pending)
                  : view.lastSyncedUtc === null
                    ? 'Nothing to upload.'
                    : 'Everything is synced.'}
            </p>
          )}
          {view.lastSyncedUtc !== null && (
            <p className="azu-muted">Last sync {whenText(view.lastSyncedUtc)}</p>
          )}
          <div className="azu-form">
            {view.error?.code === 'unauthorized' || view.error?.code === 'wrong_account' ? (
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
                Sync with Drive
              </button>
            )}
          </div>
          <label className="azu-toggle-row">
            <span>
              Auto-sync
              <small className="azu-muted">Uploads 30 seconds after a change</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={view.autoSync}
              onChange={(e) => {
                cloud.setAutoSync(e.target.checked);
              }}
            />
          </label>
          {more(
            <>
              <button
                type="button"
                className="azu-outline-button"
                onClick={() => {
                  go({ kind: 'add' });
                }}
              >
                Add a device
              </button>
              {disconnect}
            </>,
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

      {step.kind === 'key' && (
        <SecretAsk
          found={step.found}
          onSubmit={(s) => {
            unlock(s, step.found);
          }}
          onCancel={idle}
        />
      )}

      {step.kind === 'choose' && (
        <ConsentPanel
          mine={step.mine}
          theirs={step.theirs}
          otherName="Google Drive"
          title="Both have data"
          warnings={WARNINGS}
          canKeepThis={step.canReplace}
          onChoose={(c) => {
            if (c) finish(c);
            else idle();
          }}
        />
      )}

      {step.kind === 'confirm' && (
        <div className="azu-form" role="alertdialog" aria-labelledby="azu-cloud-upload">
          <p id="azu-cloud-upload">
            Upload {String(step.items)} {step.items === 1 ? 'item' : 'items'} to Google Drive,
            encrypted?
          </p>
          <button
            type="button"
            className="azu-button"
            onClick={() => {
              finish('merge');
            }}
          >
            Upload
          </button>
          <button type="button" className="azu-text-button" onClick={idle}>
            Not now
          </button>
        </div>
      )}

      {step.kind === 'add' && (
        <PasswordAsk
          label="Your password"
          action="Show code"
          busy={busy}
          error={null}
          onSubmit={makeCode}
          onCancel={idle}
        />
      )}

      {step.kind === 'code' && <CodeCard code={step.code} onDone={idle} />}

      {step.kind === 'leave' && (
        <div className="azu-form" role="alertdialog" aria-labelledby="azu-cloud-leave">
          <p id="azu-cloud-leave">
            Stop syncing with Google Drive? Your data stays on this device and in Google Drive.
          </p>
          <button
            type="button"
            className="azu-button"
            onClick={() => {
              run({ kind: 'working', text: 'Disconnecting…' }, () => cloud.disconnect());
            }}
          >
            Disconnect
          </button>
          <button type="button" className="azu-text-button" onClick={idle}>
            Cancel
          </button>
        </div>
      )}

      {step.kind === 'working' &&
        (step.moving ? (
          <SyncProgress
            activity={
              activity ??
              (step.moving === 'upload'
                ? { phase: 'upload', done: 0, total: 1 }
                : { phase: 'download' })
            }
          />
        ) : (
          <p role="status">{step.text}</p>
        ))}
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function whenText(utc: number): string {
  const d = new Date(utc);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? `today, ${time}`
    : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

function SecretAsk({
  found,
  onSubmit,
  onCancel,
}: {
  readonly found: boolean;
  readonly onSubmit: (secret: string) => void;
  readonly onCancel: () => void;
}) {
  const [secret, setSecret] = useState('');
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (secret.trim() !== '') onSubmit(secret);
  };
  return (
    <form className="azu-form" onSubmit={submit}>
      <label className="azu-field">
        <span>{found ? 'Code from your other device' : 'Your recovery key'}</span>
        <input
          autoFocus
          className="azu-input azu-mono"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={secret}
          onChange={(e) => {
            setSecret(e.target.value);
          }}
        />
      </label>
      <p className="azu-muted">
        {found
          ? 'There, open Google Drive sync, More, Add a device. No other device? Enter the recovery key.'
          : 'It locks your data in Google Drive, so only you can read it.'}
      </p>
      <button type="submit" className="azu-button" disabled={secret.trim() === ''}>
        Continue
      </button>
      <button type="button" className="azu-text-button" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function CodeCard({
  code,
  onDone,
}: {
  readonly code: CloudDeviceCode;
  readonly onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="azu-form" role="group" aria-labelledby="azu-cloud-code">
      <p id="azu-cloud-code">Type this on your new device within 10 minutes.</p>
      <p
        className="azu-recovery-key azu-mono azu-cloud-code"
        aria-label={code.code.split('').join(' ')}
      >
        {code.code}
      </p>
      <button
        type="button"
        className="azu-button"
        onClick={() => {
          void navigator.clipboard.writeText(code.code).then(
            () => {
              setCopied(true);
            },
            () => {
              setCopied(false);
            },
          );
        }}
      >
        {copied ? 'Copied' : 'Copy code'}
      </button>
      <button type="button" className="azu-text-button" onClick={onDone}>
        Done
      </button>
    </div>
  );
}
