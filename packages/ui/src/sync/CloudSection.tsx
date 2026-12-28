import { useEffect, useRef, useState, type ReactNode } from 'react';
import { consentPlan } from '@azu/core';
import type {
  AccountResult,
  CloudDeviceCode,
  CloudUnlocked,
  CloudSyncApi,
  CloudView,
  SyncChoice,
  SyncCounts,
} from '../api.js';
import { useApp } from '../context.js';
import { DeleteDialog } from '../components/DeleteDialog.js';
import { PasswordFirst } from './PasswordFirst.js';
import { pendingText, providerName, useCloudView } from './cloud-view.js';
import { MovePanel } from './MovePanel.js';
import { SecretAsk } from './SecretAsk.js';
import { SyncKeyCard } from './SyncKeyCard.js';
import { SyncKeyTask, type KeyTask } from './sync-key.js';
import { SyncProgress, useShownActivity } from './SyncProgress.js';
import { ConsentPanel, PasswordAsk } from './parts.js';

type Step =
  | { readonly kind: 'idle' }
  | { readonly kind: 'signing' }
  | { readonly kind: 'key' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'anyway' }
  | { readonly kind: 'first_key'; readonly syncKey: string }
  | { readonly kind: 'task'; readonly task: KeyTask }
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

const warnings = (where: string) => ({
  use_other: `Replace everything on this device with the data in ${where}? This device's data is saved on it first.`,
  keep_this: `Replace everything in ${where} with this device's data? What is in ${where} now is deleted, and your other devices will ask what to keep.`,
});

/** Settings → online sync (DESIGN.md §9.3). Hidden where cloud sync does not exist. */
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
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  if (view.state === 'loading' || view.state === 'unavailable') return null;

  const blocked = !api.profile().hasPassword;
  const provider = view.provider ?? 'drive';
  const where = providerName(provider);
  const short = provider === 'drive' ? 'Drive' : where;
  const driveMissing = view.driveAvailable === false;
  const switchingTo = view.switchingTo ?? null;

  const go = (next: Step) => {
    setError(null);
    setMessage(null);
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
    // A refusal because the profile moved has its own notice.
    const quiet = r.ok || r.code === 'cancelled' || r.code === 'moved';
    setError(quiet || cloud.view().state === 'ready' ? null : r.message);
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
  const newKey = () => {
    go({ kind: 'working', text: 'Making your sync key…' });
    void cloud.newSyncKey().then((r) => {
      if (!live.current) return;
      if (r.ok) go({ kind: 'first_key', syncKey: r.value });
      else settle(r);
    });
  };
  const look = () => {
    go({ kind: 'working', text: `Checking ${where}…`, moving: 'download' });
    void cloud.lookup().then((r) => {
      if (!live.current) return;
      if (!r.ok) settle(r);
      else if (r.value) go({ kind: 'key' });
      else newKey();
    });
  };
  const consent = ({ mine, theirs, canReplace, unreadable }: CloudUnlocked) => {
    if (unreadable) {
      go({ kind: 'unreadable' });
      return;
    }
    const plan = consentPlan(mine, theirs);
    if (plan.kind === 'choose') go({ kind: 'choose', mine, theirs, canReplace });
    else if (plan.kind === 'confirm_send')
      go({ kind: 'confirm', items: mine.projects + mine.tasks + mine.notes });
    // Nothing here can be lost, so there is nothing to ask.
    else finish('merge');
  };
  const unlock = (secret: string, back: Step) => {
    go({ kind: 'working', text: 'Checking…', moving: 'download' });
    void cloud.unlock(secret).then((r) => {
      if (!live.current) return;
      if (r.ok) consent(r.value);
      else if (r.code === 'moved') idle();
      else {
        setStep(back);
        setError(r.message);
      }
    });
  };
  const useAnyway = (password: string) => {
    setBusy(true);
    setError(null);
    void cloud.takeOver(password).then((r) => {
      if (!live.current) return;
      setBusy(false);
      if (r.ok) consent(r.value);
      else setError(r.message);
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
        {view.state === 'disconnected' && driveMissing ? 'Online sync' : `${where} sync`}
      </h2>

      {step.kind === 'idle' && view.state === 'disconnected' && driveMissing && (
        <p className="azu-muted">
          To sync online, use your own Supabase or Firebase project: turn on Developer options at
          the bottom of Settings.
        </p>
      )}
      {step.kind === 'idle' && view.state === 'disconnected' && !driveMissing && (
        <>
          <p className="azu-lead">Keep your phone and PC the same. Encrypted before it leaves.</p>
          {blocked ? (
            <PasswordFirst why="Set a password for this profile first. Then sign in with Google here." />
          ) : (
            <div className="azu-form">
              <button type="button" className="azu-button" onClick={connect}>
                Sign in with Google
              </button>
            </div>
          )}
        </>
      )}

      {step.kind === 'idle' && view.state === 'signin_needed' && !switchingTo && (
        <>
          <p className="azu-lead">
            {provider === 'drive'
              ? 'Sign in with Google to keep syncing.'
              : `Sign in to your ${where} project to finish.`}
          </p>
          <p className="azu-muted azu-cloud-account">Use {view.account}</p>
          {provider === 'drive' ? (
            <div className="azu-form">
              <button type="button" className="azu-button" onClick={connect}>
                Sign in with Google
              </button>
            </div>
          ) : (
            <p className="azu-callout" role="note">
              Turn on Developer options at the bottom of Settings. The project is already filled in.
            </p>
          )}
          {more(disconnect)}
        </>
      )}

      {step.kind === 'idle' && view.state === 'setup' && !switchingTo && (
        <>
          <p className="azu-lead">
            You are signed in, but sync is not on yet. Finish the setup to turn it on.
          </p>
          <p className="azu-muted azu-cloud-account">Signed in as {view.account}</p>
          {blocked ? (
            <PasswordFirst why="Set a password for this profile first. Then finish the setup here." />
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

      {switchingTo && (
        <MovePanel
          cloud={cloud}
          from={provider}
          to={switchingTo}
          onDone={(text) => {
            refresh();
            setMessage(text);
          }}
        />
      )}

      {step.kind === 'idle' && view.state === 'ready' && !switchingTo && (
        <>
          <p className="azu-muted azu-cloud-account">{view.account}</p>
          <KeyNotices
            view={view}
            onMake={() => {
              go({ kind: 'task', task: 'change' });
            }}
            cloud={cloud}
          />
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
            {provider === 'drive' &&
            (view.error?.code === 'unauthorized' || view.error?.code === 'wrong_account') ? (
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
                Sync with {short}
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
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              go({ kind: 'task', task: 'change' });
            }}
          >
            Change sync key
          </button>
          {more(
            <>
              <p className="azu-muted">
                Adding a device? On the same Wi-Fi, use &quot;Sync with another device&quot; and
                scan its code. Otherwise make an add-device code here.
              </p>
              <button
                type="button"
                className="azu-outline-button"
                onClick={() => {
                  go({ kind: 'add' });
                }}
              >
                Add a device
              </button>
              <button
                type="button"
                className="azu-outline-button"
                onClick={() => {
                  go({ kind: 'task', task: 'check' });
                }}
              >
                Check my sync key
              </button>
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  go({ kind: 'task', task: 'exposed' });
                }}
              >
                My sync key was exposed
              </button>
              {provider !== 'drive' && !driveMissing && (
                <button type="button" className="azu-outline-button" onClick={connect}>
                  Use Google Drive instead
                </button>
              )}
              {view.error?.code === 'moved' && provider === 'drive' && (
                <p className="azu-muted">Set up the new storage under Developer options.</p>
              )}
              {disconnect}
              {provider === 'drive' ? (
                <div className="azu-danger-zone">
                  <h3 className="azu-subtitle">Delete online data</h3>
                  <p className="azu-muted">
                    Deletes what Questline keeps for this profile in your Google Drive. What is on
                    this device stays.
                  </p>
                  <button
                    type="button"
                    className="azu-outline-button azu-outline-danger"
                    disabled={view.syncing}
                    onClick={() => {
                      setDeleting(true);
                    }}
                  >
                    Delete online data
                  </button>
                  <OwnProjectNote />
                </div>
              ) : (
                <OwnProjectNote name={where} />
              )}
            </>,
          )}
        </>
      )}

      {deleting && (
        <DeleteDialog
          title="Delete your data in Google Drive?"
          message={
            <>
              This deletes the online copy of this profile: tasks, habits, projects, notes and
              files. It can not be undone. Everything on this device stays, and sync is turned off
              here. Your other devices keep their own data and stop syncing too.
            </>
          }
          action="Delete online data"
          run={cloud.deleteData.bind(cloud)}
          onDeleted={() => {
            refresh();
            if (!live.current) return;
            setDeleting(false);
            // The section gets much shorter, and the message would be left off the screen.
            document.getElementById('azu-cloud')?.scrollIntoView({ block: 'start' });
            go({ kind: 'idle' });
            setMessage(
              'Your data in Google Drive is deleted and sync is off. Everything on this device is still here.',
            );
          }}
          onClose={() => {
            setDeleting(false);
          }}
        />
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
          label="Code from your other device"
          hint={`Easiest: on the same Wi-Fi, scan the code under "Sync with another device". Otherwise, on a linked device open ${where} sync, More, Add a device. No linked device left? Enter your sync key (it starts with SU), or your recovery key if you never made a sync key.`}
          onSubmit={(s) => {
            unlock(s, { kind: 'key' });
          }}
          onCancel={idle}
        />
      )}

      {step.kind === 'first_key' && (
        <SyncKeyCard
          syncKey={step.syncKey}
          action="Turn sync on"
          onSaved={() => {
            unlock(step.syncKey, { kind: 'first_key', syncKey: step.syncKey });
          }}
          onCancel={idle}
        />
      )}

      {step.kind === 'task' && (
        <SyncKeyTask
          cloud={cloud}
          task={step.task}
          where={where}
          onDone={(text) => {
            go({ kind: 'idle' });
            setMessage(text);
          }}
        />
      )}

      {step.kind === 'idle' && view.moved && !switchingTo && (
        <div className="azu-form">
          <p className="azu-callout" role="alert">
            {view.moved}
          </p>
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              go({ kind: 'anyway' });
            }}
          >
            Use this storage anyway
          </button>
        </div>
      )}

      {step.kind === 'anyway' && (
        <div className="azu-form">
          <p className="azu-muted">
            Only if the other storage is lost or you no longer want it. It, and any device on it,
            will no longer sync with this one. Enter your profile password.
          </p>
          <PasswordAsk
            label="Your password"
            action="Use this storage"
            busy={busy}
            error={error}
            onSubmit={useAnyway}
            onCancel={idle}
          />
        </div>
      )}

      {step.kind === 'unreadable' && (
        <div className="azu-form" role="alertdialog" aria-labelledby="azu-damaged">
          <p id="azu-damaged" className="azu-error">
            Some of the data in {where} cannot be read. Replace everything there with this
            device&apos;s data?
          </p>
          <button
            type="button"
            className="azu-button azu-button-danger"
            onClick={() => {
              finish('keep_this');
            }}
          >
            Replace
          </button>
          <button type="button" className="azu-text-button" onClick={idle}>
            Cancel
          </button>
        </div>
      )}

      {step.kind === 'choose' && (
        <ConsentPanel
          mine={step.mine}
          theirs={step.theirs}
          otherName={where}
          title="Both have data"
          warnings={warnings(where)}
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
            Upload {String(step.items)} {step.items === 1 ? 'item' : 'items'} to {where}, encrypted?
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
            Stop syncing with {where}? Your data stays on this device and in {where}.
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
      {message && (
        <p className="azu-ok" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Who looks after data in the person's own project: they do, deleting included. */
export function OwnProjectNote({ name }: { readonly name?: string }) {
  return (
    <p className="azu-muted">
      {name
        ? `The data in your ${name} project is managed completely by you. Questline does not delete it: to remove it, delete it in ${name} yourself.`
        : 'Data in your own Supabase or Firebase project is not touched. You manage it completely, and delete it there yourself.'}
    </p>
  );
}

function whenText(utc: number): string {
  const d = new Date(utc);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? `today, ${time}`
    : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

/** What the person should know about their sync key right now. */
function KeyNotices({
  view,
  cloud,
  onMake,
}: {
  readonly view: Extract<CloudView, { state: 'ready' }>;
  readonly cloud: CloudSyncApi;
  readonly onMake: () => void;
}) {
  return (
    <>
      {view.keyPrompt && (
        <div className="azu-callout" role="note">
          <p>
            Online data now has its own sync key, separate from your recovery key. Make one when you
            have a moment; sync keeps working meanwhile.
          </p>
          <button type="button" className="azu-text-button" onClick={onMake}>
            Make sync key
          </button>
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              cloud.dismissKeyPrompt();
            }}
          >
            Not now
          </button>
        </div>
      )}
      {view.keyState === 'pending' && (
        <p className="azu-callout" role="status">
          Your new sync key is not active yet. The previous one works until the next successful
          sync.
        </p>
      )}
      {view.keyNotice && (
        <div className="azu-callout" role="alert">
          <p>
            {view.keyNotice === 'lost'
              ? 'Another device changed the sync key at the same moment. The key you just saved is not the active one: use the other one, or change it again.'
              : 'The sync key was changed on another device. A key you saved earlier no longer works.'}
          </p>
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              cloud.dismissKeyNotice();
            }}
          >
            OK
          </button>
        </div>
      )}
    </>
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
