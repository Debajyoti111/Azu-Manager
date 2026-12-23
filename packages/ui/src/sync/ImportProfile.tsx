import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { matchProfile } from '@azu/core';
import type {
  AccountsApi,
  AccountsState,
  DataSummary,
  LanSyncApi,
  LinkOffer,
  LinkResult,
  SyncCode,
  SyncPeer,
} from '../api.js';
import { passwordProblem } from '../account-rules.js';
import {
  LinkQuestion,
  linkText,
  QrCode,
  RecoveryKeySetup,
  Steps,
  summaryText,
  Waiting,
} from './parts.js';

type Step =
  | { readonly kind: 'start' }
  | { readonly kind: 'showing'; readonly code: SyncCode }
  | { readonly kind: 'working'; readonly text: string }
  | { readonly kind: 'password'; readonly peer: SyncPeer }
  | { readonly kind: 'receiving'; readonly peer: SyncPeer }
  | {
      readonly kind: 'link';
      readonly password: string;
      readonly peer: SyncPeer;
      readonly moved: DataSummary;
      readonly offer: LinkOffer;
    }
  | {
      readonly kind: 'recovery';
      readonly password: string;
      readonly peer: SyncPeer;
      readonly moved: DataSummary;
      readonly link: LinkResult;
    };

const STEP_OF: Record<Step['kind'], number> = {
  start: 0,
  showing: 0,
  working: 0,
  password: 1,
  receiving: 2,
  link: 3,
  recovery: 3,
};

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
  const cancelled = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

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

  const cancel = () => {
    cancelled.current = true;
    void lan.stop();
  };

  const begin = () => {
    setError(null);
    cancelled.current = false;
    void (async () => {
      if (lan.canScan) {
        const text = await lan.scan();
        if (text === null) {
          fail('No code was scanned. Nothing was added to this device.');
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
    })().catch((e: unknown) => {
      fail(e instanceof Error ? e.message : String(e));
    });
  };

  const problem = passwordProblem(password) ?? (password === again ? null : 'They do not match.');
  const receive = (e: SyntheticEvent, peer: SyncPeer) => {
    e.preventDefault();
    if (problem) return;
    setStep({ kind: 'receiving', peer });
    void lan.receiveProfile(password).then((r) => {
      void lan.stop();
      if (!r.ok) {
        fail(
          cancelled.current
            ? 'You cancelled. Nothing was added to this device.'
            : `${r.message} Nothing was added to this device.`,
        );
        return;
      }
      if (!live.current) return;
      const { moved, link } = r.value;
      setStep(
        typeof link === 'object'
          ? { kind: 'link', password, peer, moved, offer: link }
          : { kind: 'recovery', password, peer, moved, link },
      );
    });
  };

  return (
    <div className="azu-form">
      <h1>Import existing profile</h1>
      <Steps
        current={STEP_OF[step.kind]}
        steps={[
          lan.canScan
            ? 'Scan the code on the device that has the profile'
            : 'Scan this PC’s code with the device that has the profile',
          'Set a password here',
          'Click Send profile on the device that has the profile',
          'Save a recovery key, then the profile opens',
        ]}
      />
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
          <p role="status">
            On the other device, open Settings → Sync with another device and scan this code.
          </p>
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
      {step.kind === 'working' && <Waiting onCancel={cancel}>{step.text}</Waiting>}
      {step.kind === 'receiving' && (
        <Waiting onCancel={cancel}>
          Now go to {step.peer.deviceName} and click Send profile. It should show the code{' '}
          {step.peer.myFingerprint}. Keep both devices open.
        </Waiting>
      )}
      {step.kind === 'password' && (
        <form
          className="azu-form"
          onSubmit={(e) => {
            receive(e, step.peer);
          }}
        >
          <p>
            Importing <strong>@{step.peer.username}</strong> from {step.peer.deviceName}.
          </p>
          <p className="azu-muted">
            This device: <span className="azu-mono">{step.peer.myFingerprint}</span>.{' '}
            {step.peer.deviceName} shows the same code when it asks to send. Set a password for this
            profile here; passwords are never copied between devices.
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
      {step.kind === 'link' && (
        <LinkQuestion
          offer={step.offer}
          from={step.peer.deviceName}
          answer={(keep) => {
            const { password, peer, moved } = step;
            setStep({ kind: 'working', text: 'Finishing…' });
            void lan.keepLink(keep).then((r) => {
              if (!live.current) return;
              const link = r.ok ? r.value : 'failed';
              setStep({ kind: 'recovery', password, peer, moved, link });
            });
          }}
        />
      )}
      {step.kind === 'recovery' && accounts.createRecoveryKey && (
        <>
          <div role="status">
            <h2 className="azu-subtitle">
              Imported @{step.peer.username} from {step.peer.deviceName}
            </h2>
            <p>Received {summaryText(step.moved)}.</p>
            <p className="azu-muted">{linkText(step.link, step.peer.deviceName)}</p>
            <p className="azu-muted">Last step: after the recovery key, the profile opens.</p>
          </div>
          <RecoveryKeySetup
            create={accounts.createRecoveryKey.bind(accounts)}
            password={step.password}
            onDone={onDone}
          />
        </>
      )}
    </div>
  );
}
