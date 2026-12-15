import { useEffect, useRef, useState } from 'react';
import type { SyncChoice, SyncCode, SyncCounts, SyncPeer, SyncSessionApi } from '../api.js';
import { useApp } from '../context.js';
import { ConsentPanel, PasswordAsk, QrCode, RecoveryKeySetup } from './parts.js';

type Step =
  | { readonly kind: 'idle' }
  | { readonly kind: 'recovery' }
  | { readonly kind: 'ask'; readonly mode: 'show' | 'scan' }
  | { readonly kind: 'showing'; readonly code: SyncCode }
  | { readonly kind: 'send'; readonly peer: SyncPeer }
  | {
      readonly kind: 'consent';
      readonly peer: SyncPeer;
      readonly mine: SyncCounts;
      readonly theirs: SyncCounts;
      readonly answer: (c: SyncChoice | null) => void;
    }
  | { readonly kind: 'working'; readonly text: string };

const OUTCOME: Record<string, string> = {
  merge: 'Synced. Both devices now have the same data.',
  use_other: "This device now has the other device's data.",
  keep_this: "The other device now has this device's data.",
  cancelled: 'Nothing was changed.',
  nothing: 'Both devices are empty. Nothing to sync.',
};

/**
 * Settings → Sync with another device (DESIGN.md §9.3.1). Only for a password-locked profile
 * with a saved recovery key; the password is asked again before a code is shown or scanned.
 */
export function SyncSection() {
  const { api, refresh } = useApp();
  const sync = api.sync;
  const profile = api.profile();
  const [hasKey, setHasKey] = useState(profile.hasRecoveryKey);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      void sync?.lan.stop();
    };
  }, [sync]);

  if (!sync || !api.accounts) {
    return (
      <section className="azu-group" aria-labelledby="azu-sync">
        <h2 id="azu-sync" className="azu-group-title">
          Sync across devices
        </h2>
        <p className="azu-muted">
          Wi-Fi sync works in the Android and Windows apps. Here, move data with a backup file.
        </p>
      </section>
    );
  }
  const createKey = api.accounts.createRecoveryKey?.bind(api.accounts);

  const finish = (text: string | null, err: string | null = null) => {
    if (!live.current) return;
    setBusy(false);
    setStep({ kind: 'idle' });
    setMessage(text);
    setError(err);
    refresh();
  };

  const session = async (s: SyncSessionApi, peer: SyncPeer, scanned: boolean) => {
    if (peer.import) {
      setStep({ kind: 'send', peer });
      return;
    }
    setStep({ kind: 'working', text: `Connected to ${peer.deviceName}. Comparing…` });
    const r = await s.run(
      scanned,
      (mine, theirs) =>
        new Promise((resolve) => {
          setStep({ kind: 'consent', peer, mine, theirs, answer: resolve });
        }),
    );
    await s.lan.stop();
    if (r.ok) finish(OUTCOME[r.value.choice] ?? null);
    else finish(null, r.message);
  };

  const start = (mode: 'show' | 'scan', password: string) => {
    setBusy(true);
    setError(null);
    void (async () => {
      if (mode === 'show') {
        const code = await sync.lan.showCode(password, false);
        if (!code.ok) {
          finish(null, code.message);
          return;
        }
        setBusy(false);
        setStep({ kind: 'showing', code: code.value });
        const peer = await sync.lan.waitForPeer();
        if (!live.current) return;
        if (!peer.ok) {
          finish(null, peer.code === 'stopped' ? null : peer.message);
          return;
        }
        await session(sync, peer.value, false);
      } else {
        const text = await sync.lan.scan();
        if (text === null) {
          finish(null);
          return;
        }
        setStep({ kind: 'working', text: 'Connecting…' });
        const peer = await sync.lan.connect(password, text, false);
        if (!peer.ok) {
          finish(null, peer.message);
          return;
        }
        await session(sync, peer.value, true);
      }
    })();
  };

  const blocked = !profile.hasPassword
    ? 'Set a password for this profile first, in Account above. Only profiles with a password can sync.'
    : null;

  return (
    <section className="azu-group" aria-labelledby="azu-sync">
      <h2 id="azu-sync" className="azu-group-title">
        Sync with another device
      </h2>
      <p className="azu-lead">Keep this profile the same on your phone and PC.</p>
      <ol className="azu-steps-mini">
        <li>Put both devices on the same Wi-Fi. No internet needed.</li>
        <li>{sync.lan.canScan ? 'One device shows a code.' : 'This PC shows a code.'}</li>
        <li>
          {sync.lan.canScan
            ? 'The other device scans it.'
            : 'Scan it with the Questline app on your phone.'}
        </li>
      </ol>
      {blocked && (
        <p className="azu-callout" role="note">
          {blocked}
        </p>
      )}
      {!blocked && step.kind === 'idle' && (
        <div className="azu-form">
          {!hasKey ? (
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                setStep({ kind: 'recovery' });
              }}
            >
              Set up sync
            </button>
          ) : (
            <>
              <button
                type="button"
                className="azu-button"
                onClick={() => {
                  setStep({ kind: 'ask', mode: 'show' });
                }}
              >
                Show code
              </button>
              {sync.lan.canScan && (
                <button
                  type="button"
                  className="azu-outline-button"
                  onClick={() => {
                    setStep({ kind: 'ask', mode: 'scan' });
                  }}
                >
                  Scan code
                </button>
              )}
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  setStep({ kind: 'recovery' });
                }}
              >
                Make a new recovery key
              </button>
            </>
          )}
        </div>
      )}
      {step.kind === 'recovery' && createKey && (
        <RecoveryKeySetup
          create={createKey}
          onCancel={() => {
            setStep({ kind: 'idle' });
          }}
          onDone={() => {
            setHasKey(true);
            setStep({ kind: 'idle' });
            setMessage('Recovery key saved. Sync is ready.');
          }}
        />
      )}
      {step.kind === 'ask' && (
        <PasswordAsk
          label="Your password"
          action={step.mode === 'show' ? 'Show code' : 'Open camera'}
          busy={busy}
          error={error}
          onSubmit={(p) => {
            start(step.mode, p);
          }}
          onCancel={() => {
            finish(null);
          }}
        />
      )}
      {step.kind === 'showing' && (
        <div className="azu-form">
          <QrCode code={step.code} />
          <p role="status">Scan this with the other device. Waiting…</p>
          <button type="button" className="azu-text-button" onClick={() => void sync.lan.stop()}>
            Stop
          </button>
        </div>
      )}
      {step.kind === 'send' && (
        <div className="azu-form" role="alertdialog" aria-labelledby="azu-send-q">
          <p id="azu-send-q">
            Send this whole profile to {step.peer.deviceName}? It becomes a copy there with its own
            password.
          </p>
          <p className="azu-muted">
            Other device: <span className="azu-mono">{step.peer.fingerprint}</span>
          </p>
          <div className="azu-actions">
            <button
              type="button"
              className="azu-text-button"
              onClick={() =>
                void sync.lan.stop().then(() => {
                  finish(null);
                })
              }
            >
              Cancel
            </button>
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                setStep({ kind: 'working', text: 'Sending…' });
                void sync.sendProfile().then(async (r) => {
                  await sync.lan.stop();
                  finish(r.ok ? 'Profile sent.' : null, r.ok ? null : r.message);
                });
              }}
            >
              Send profile
            </button>
          </div>
        </div>
      )}
      {step.kind === 'consent' && (
        <ConsentPanel
          mine={step.mine}
          theirs={step.theirs}
          otherName={step.peer.deviceName}
          onChoose={(c) => {
            setStep({ kind: 'working', text: c ? 'Syncing…' : 'Cancelling…' });
            step.answer(c);
          }}
        />
      )}
      {step.kind === 'working' && <p role="status">{step.text}</p>}
      {step.kind === 'idle' && error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      {message && step.kind === 'idle' && (
        <p className="azu-muted" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
