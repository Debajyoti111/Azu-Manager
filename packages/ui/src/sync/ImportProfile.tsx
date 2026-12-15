import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { matchProfile } from '@azu/core';
import type { AccountsApi, AccountsState, LanSyncApi, SyncCode, SyncPeer } from '../api.js';
import { passwordProblem } from '../account-rules.js';
import { QrCode, RecoveryKeySetup } from './parts.js';

type Step =
  | { readonly kind: 'start' }
  | { readonly kind: 'showing'; readonly code: SyncCode }
  | { readonly kind: 'working'; readonly text: string }
  | { readonly kind: 'password'; readonly peer: SyncPeer }
  | { readonly kind: 'recovery'; readonly password: string };

/**
 * Onboarding "Import existing profile" (DESIGN.md §9.3.1): connect to the device that has the
 * profile, check it is not already here, set a new password, receive the full copy, then save
 * a recovery key. A phone scans; a PC shows a code for the other device to scan.
 */
export function ImportProfile({
  lan,
  accounts,
  state,
  onDone,
  onCancel,
}: {
  readonly lan: LanSyncApi;
  readonly accounts: AccountsApi;
  readonly state: AccountsState;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}) {
  const [step, setStep] = useState<Step>({ kind: 'start' });
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  const fail = (message: string | null) => {
    void lan.stop();
    if (!live.current) return;
    setStep({ kind: 'start' });
    setError(message);
  };

  const connected = (peer: SyncPeer) => {
    if (peer.import) {
      fail('That device has no profile either. Open its Settings → Sync.');
      return;
    }
    const match = matchProfile(peer, state.accounts);
    if (match.kind === 'same') {
      fail('This profile is already on this device. Sync it from Settings.');
      return;
    }
    if (match.kind !== 'new') {
      fail(match.message);
      return;
    }
    setStep({ kind: 'password', peer });
  };

  const begin = () => {
    setError(null);
    void (async () => {
      if (lan.canScan) {
        const text = await lan.scan();
        if (text === null) {
          fail(null);
          return;
        }
        setStep({ kind: 'working', text: 'Connecting…' });
        const peer = await lan.connect(null, text, true);
        if (!peer.ok) {
          fail(peer.message);
          return;
        }
        connected(peer.value);
      } else {
        const code = await lan.showCode(null, true);
        if (!code.ok) {
          fail(code.message);
          return;
        }
        setStep({ kind: 'showing', code: code.value });
        const peer = await lan.waitForPeer();
        if (!peer.ok) {
          fail(peer.code === 'stopped' ? null : peer.message);
          return;
        }
        connected(peer.value);
      }
    })();
  };

  const problem = passwordProblem(password) ?? (password === again ? null : 'They do not match.');
  const receive = (e: SyntheticEvent) => {
    e.preventDefault();
    if (problem) return;
    setStep({ kind: 'working', text: 'Receiving the profile…' });
    void lan.receiveProfile(password).then((r) => {
      void lan.stop();
      if (!r.ok) {
        fail(r.message);
        return;
      }
      setStep({ kind: 'recovery', password });
    });
  };

  return (
    <div className="azu-form">
      <h1>Import existing profile</h1>
      {step.kind === 'start' && (
        <>
          <p className="azu-muted">
            Put both devices on the same Wi-Fi. On the device that has the profile, open Settings →
            Sync with another device.
            {lan.canScan
              ? ' Tap Show code there, then scan it here.'
              : ' Then scan the code below with it.'}
          </p>
          {error && (
            <p className="azu-error" role="alert">
              {error}
            </p>
          )}
          <div className="azu-actions">
            <button type="button" className="azu-text-button" onClick={onCancel}>
              Back
            </button>
            <button type="button" className="azu-button" onClick={begin}>
              {lan.canScan ? 'Scan code' : 'Show code'}
            </button>
          </div>
        </>
      )}
      {step.kind === 'showing' && (
        <>
          <QrCode code={step.code} />
          <p role="status">Waiting for the other device…</p>
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              fail(null);
            }}
          >
            Stop
          </button>
        </>
      )}
      {step.kind === 'working' && <p role="status">{step.text}</p>}
      {step.kind === 'password' && (
        <form className="azu-form" onSubmit={receive}>
          <p>
            Importing <strong>@{step.peer.username}</strong> from {step.peer.deviceName}.
          </p>
          <p className="azu-muted">
            Other device: <span className="azu-mono">{step.peer.fingerprint}</span>. Set a password
            for this profile on this device. Passwords are never copied between devices.
          </p>
          <label className="azu-field">
            <span>New password or PIN</span>
            <input
              autoFocus
              type="password"
              autoComplete="new-password"
              className="azu-input"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </label>
          <label className="azu-field">
            <span>Type it again</span>
            <input
              type="password"
              autoComplete="new-password"
              className="azu-input"
              value={again}
              onChange={(e) => {
                setAgain(e.target.value);
              }}
            />
          </label>
          {password !== '' && problem && <p className="azu-error">{problem}</p>}
          <div className="azu-actions">
            <button
              type="button"
              className="azu-text-button"
              onClick={() => {
                fail(null);
              }}
            >
              Cancel
            </button>
            <button type="submit" className="azu-button" disabled={problem !== null}>
              Import
            </button>
          </div>
        </form>
      )}
      {step.kind === 'recovery' && accounts.createRecoveryKey && (
        <RecoveryKeySetup
          create={accounts.createRecoveryKey.bind(accounts)}
          password={step.password}
          onDone={onDone}
        />
      )}
    </div>
  );
}
