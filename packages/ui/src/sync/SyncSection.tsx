import { useEffect, useRef, useState } from 'react';
import type {
  LinkOffer,
  SyncChoice,
  SyncCode,
  SyncCounts,
  SyncOutcome,
  SyncPeer,
  SyncSessionApi,
} from '../api.js';
import { useApp } from '../context.js';
import {
  ConsentPanel,
  LinkQuestion,
  linkText,
  PasswordAsk,
  QrCode,
  RecoveryKeySetup,
  Steps,
  summaryText,
  Waiting,
} from './parts.js';

type Step =
  | { readonly kind: 'idle' }
  | { readonly kind: 'recovery' }
  | { readonly kind: 'ask'; readonly mode: Mode }
  | { readonly kind: 'showing'; readonly code: SyncCode }
  | { readonly kind: 'send'; readonly peer: SyncPeer }
  | {
      readonly kind: 'approve';
      readonly peer: SyncPeer;
      readonly answer: (ok: boolean) => void;
    }
  | {
      readonly kind: 'consent';
      readonly peer: SyncPeer;
      readonly mine: SyncCounts;
      readonly theirs: SyncCounts;
      readonly answer: (c: SyncChoice | null) => void;
    }
  | {
      readonly kind: 'keep';
      readonly offer: LinkOffer;
      readonly from: string;
      readonly answer: (keep: boolean) => void;
    }
  | {
      readonly kind: 'share';
      readonly peer: SyncPeer;
      readonly answer: (ok: boolean) => void;
    }
  | { readonly kind: 'working'; readonly text: string; readonly at: number }
  | {
      readonly kind: 'result';
      readonly mode: Mode;
      readonly title: string;
      readonly lines: readonly string[];
      readonly failed: boolean;
    };

type Mode = 'show' | 'scan';

const STEPS: Record<Mode, readonly string[]> = {
  show: [
    'Show a code here',
    'Scan it on the other device',
    'Allow that device here',
    'Both screens show what moved',
  ],
  scan: [
    'Show a code on the other device',
    'Scan it here',
    'Allow this device over there',
    'Choose here, then both screens show what moved',
  ],
};

/** The title and lines both devices end on. */
function outcomeText(
  o: SyncOutcome,
  them: string,
  scanned: boolean,
  declinedHere: boolean,
): { title: string; lines: string[] } {
  const here = `This device now has ${summaryText(o.totals)}.`;
  switch (o.choice) {
    case 'merge':
      return o.applied + o.sent === 0
        ? {
            title: 'Already up to date',
            lines: [`Nothing needed to move: ${them} has the same data.`, here],
          }
        : {
            title: `Synced with ${them}`,
            lines: [
              `Changed here: ${String(o.applied)}. Changed on ${them}: ${String(o.sent)}.`,
              here,
            ],
          };
    case 'use_other':
      return { title: `This device now has ${them}'s data`, lines: [here] };
    case 'keep_this':
      return {
        title: `${them} now has this device's data`,
        lines: [`Sent: ${summaryText(o.totals)}.`],
      };
    case 'nothing':
      return {
        title: 'Nothing to move',
        lines: [
          'This profile is empty on both devices. Check that you opened the right profile on each.',
        ],
      };
    case 'declined':
      return { title: 'Nothing was changed', lines: [`${them} did not allow this device.`] };
    case 'cancelled':
      return {
        title: 'Nothing was changed',
        lines: [
          declinedHere
            ? `You did not allow ${them}.`
            : scanned
              ? 'You chose Not now.'
              : `${them} chose Not now.`,
        ],
      };
  }
}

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
  /** Set by Cancel, so the failure that follows is not reported as the other device's. */
  const cancelled = useRef(false);
  /** Which side this device is, fixed once a sync has started. */
  const [side, setSide] = useState<Mode>('show');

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

  const show = (next: Step) => {
    if (live.current) setStep(next);
  };
  const working = (text: string, at: number) => {
    show({ kind: 'working', text, at });
  };
  const idle = (err: string | null = null) => {
    if (!live.current) return;
    setBusy(false);
    setStep({ kind: 'idle' });
    setError(err);
  };
  const result = (mode: Mode, title: string, lines: readonly string[], failed = false) => {
    if (!live.current) return;
    setBusy(false);
    show({ kind: 'result', mode, title, lines, failed });
    refresh();
  };
  const failed = (mode: Mode, why: string) => {
    if (cancelled.current)
      result(mode, 'Cancelled', ['You stopped it. It is safe to sync again any time.'], true);
    else result(mode, 'Sync did not finish', [why], true);
  };
  const cancel = () => {
    cancelled.current = true;
    void sync.lan.stop();
  };

  /** After the data: the device with online storage may pass it on. */
  const passLink = async (peer: SyncPeer): Promise<string[]> => {
    const them = peer.deviceName;
    if (peer.link === 'offer') {
      const ok = await new Promise<boolean>((answer) => {
        show({ kind: 'share', peer, answer });
      });
      working(ok ? `Sharing with ${them}…` : 'Finishing…', 3);
      const r = await sync.lan.shareLink(ok);
      if (!r.ok) return [`Online storage was not shared: ${r.message}`];
      return ok
        ? [`${them} can now join your online sync: sign in to the same storage account there.`]
        : ['Your online storage was not shared.'];
    }
    working(`On ${them}, choose whether to share its online storage.`, 3);
    let r = await sync.lan.takeLink();
    if (r.ok && typeof r.value === 'object') {
      const offer = r.value;
      const keep = await new Promise<boolean>((answer) => {
        show({ kind: 'keep', offer, from: them, answer });
      });
      working('Finishing…', 3);
      r = await sync.lan.keepLink(keep);
      if (r.ok && !keep) return ['You did not keep the online storage.'];
    }
    if (!r.ok) return [`No online sync came: ${r.message}`];
    return typeof r.value === 'string' ? [linkText(r.value, them)] : [];
  };

  const session = async (s: SyncSessionApi, peer: SyncPeer, scanned: boolean) => {
    const mode: Mode = scanned ? 'scan' : 'show';
    const them = peer.deviceName;
    if (peer.import) {
      show({ kind: 'send', peer });
      return;
    }
    let declinedHere = false;
    const r = await s.run(
      scanned,
      (mine, theirs) =>
        new Promise((resolve) => {
          show({
            kind: 'consent',
            peer,
            mine,
            theirs,
            answer: (c) => {
              working(c ? `Syncing with ${them}. Keep both devices open.` : 'Cancelling…', 3);
              resolve(c);
            },
          });
        }),
      () =>
        new Promise((resolve) => {
          show({
            kind: 'approve',
            peer,
            answer: (ok) => {
              declinedHere = !ok;
              if (!ok) working('Cancelling…', 3);
              else if (scanned)
                working(
                  `Connected. On ${them}, click Allow. It should show the code ${peer.myFingerprint}.`,
                  2,
                );
              else working(`Now choose what to do on ${them}. This screen shows the result.`, 3);
              resolve(ok);
            },
          });
        }),
    );
    if (!r.ok) {
      await s.lan.stop();
      failed(mode, r.message);
      return;
    }
    const { title, lines } = outcomeText(r.value, them, scanned, declinedHere);
    const stopped = r.value.choice === 'cancelled' || r.value.choice === 'declined';
    if (peer.link !== 'none' && !stopped) lines.push(...(await passLink(peer)));
    await s.lan.stop();
    result(mode, title, lines);
  };

  const sendProfile = async (peer: SyncPeer) => {
    const them = peer.deviceName;
    working(`Sending to ${them}. If it asks for a password, set it there.`, 3);
    const r = await sync.sendProfile();
    await sync.lan.stop();
    if (!r.ok) {
      failed('show', r.message);
      return;
    }
    const sent = `Sent: ${summaryText(r.value.moved)}.`;
    if (r.value.confirmed)
      result('show', `${them} now has this profile`, [sent, `Finish on ${them}.`]);
    else
      result('show', `Sent to ${them}`, [
        sent,
        `${them} runs an older Questline and cannot confirm. Check its screen.`,
      ]);
  };

  const start = (mode: Mode, password: string) => {
    setBusy(true);
    setError(null);
    cancelled.current = false;
    setSide(mode);
    void (async () => {
      if (mode === 'show') {
        const code = await sync.lan.showCode(password, false);
        if (!code.ok) {
          idle(code.message);
          return;
        }
        setBusy(false);
        show({ kind: 'showing', code: code.value });
        const peer = await sync.lan.waitForPeer();
        if (!live.current) return;
        if (!peer.ok) {
          if (peer.code === 'stopped') idle();
          else failed(mode, peer.message);
          return;
        }
        await session(sync, peer.value, false);
      } else {
        const text = await sync.lan.scan();
        if (text === null) {
          idle();
          setMessage('No code was scanned. Nothing was changed.');
          return;
        }
        working('Connecting…', 1);
        const peer = await sync.lan.connect(password, text, false);
        if (!peer.ok) {
          failed(mode, peer.message);
          return;
        }
        await session(sync, peer.value, true);
      }
    })().catch((e: unknown) => {
      void sync.lan.stop();
      failed(mode, e instanceof Error ? e.message : String(e));
    });
  };

  const ask = (mode: Mode) => {
    setMessage(null);
    setError(null);
    setSide(mode);
    setStep({ kind: 'ask', mode });
  };

  const blocked = !profile.hasPassword
    ? 'Set a password for this profile first, in Account above. Only profiles with a password can sync.'
    : null;

  const current =
    step.kind === 'ask'
      ? side === 'show'
        ? 0
        : 1
      : step.kind === 'showing'
        ? 1
        : step.kind === 'approve' || step.kind === 'send'
          ? 2
          : step.kind === 'consent' || step.kind === 'share' || step.kind === 'keep'
            ? 3
            : step.kind === 'working'
              ? step.at
              : undefined;

  return (
    <section className="azu-group" aria-labelledby="azu-sync">
      <h2 id="azu-sync" className="azu-group-title">
        Sync with another device
      </h2>
      <p className="azu-lead">Keep this profile the same on your phone and PC.</p>
      {step.kind === 'idle' && (
        <>
          <Steps
            steps={[
              'Put both devices on the same Wi-Fi. No internet needed.',
              sync.lan.canScan
                ? 'One device shows a code and the other scans it.'
                : 'This PC shows a code. Scan it with Questline on your phone.',
              'Click Allow or Send on the device that shows the code.',
              'Both screens then say what moved.',
            ]}
          />
          <p className="azu-callout" role="note">
            A new phone with no profile: choose Import existing profile on its first screen. Do not
            make a new profile there.
          </p>
        </>
      )}
      {current !== undefined && <Steps steps={STEPS[side]} current={current} />}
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
                  ask('show');
                }}
              >
                Show code
              </button>
              {sync.lan.canScan && (
                <button
                  type="button"
                  className="azu-outline-button"
                  onClick={() => {
                    ask('scan');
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
            idle();
          }}
        />
      )}
      {step.kind === 'showing' && (
        <div className="azu-form">
          <QrCode code={step.code} />
          <p role="status">
            Scan this with the other device. Then come back here to allow it. Waiting…
          </p>
          <button type="button" className="azu-text-button" onClick={() => void sync.lan.stop()}>
            Stop
          </button>
        </div>
      )}
      {step.kind === 'approve' && (
        <Approve
          title={`Allow ${step.peer.deviceName} to sync this profile?`}
          peer={step.peer}
          detail={`${step.peer.deviceName} is waiting. Allow it only if it is your device.`}
          no="Do not allow"
          yes="Allow"
          onAnswer={step.answer}
        />
      )}
      {step.kind === 'send' && (
        <Approve
          title={`Send this whole profile to ${step.peer.deviceName}?`}
          peer={step.peer}
          detail={`${step.peer.deviceName} has no profile and is waiting for you. It gets a copy with its own password. Send only if it is your device.`}
          no="Cancel"
          yes="Send profile"
          onAnswer={(ok) => {
            if (ok) {
              void sendProfile(step.peer);
              return;
            }
            void sync.lan.stop().then(() => {
              result('show', 'Nothing was sent', ['You did not send the profile.']);
            });
          }}
        />
      )}
      {step.kind === 'keep' && (
        <LinkQuestion offer={step.offer} from={step.from} answer={step.answer} />
      )}
      {step.kind === 'share' && (
        <Approve
          title={`Also let ${step.peer.deviceName} use your online storage?`}
          peer={step.peer}
          detail={`${step.peer.deviceName} has this profile but no online sync. This passes your sync key over this encrypted connection. You still sign in to the storage account there; no sign-in is copied.`}
          no="Not now"
          yes="Share online storage"
          onAnswer={step.answer}
        />
      )}
      {step.kind === 'consent' && (
        <>
          <p className="azu-muted">
            {step.peer.deviceName} allowed this device. Its code:{' '}
            <span className="azu-mono">{step.peer.fingerprint}</span>. Nothing from this device is
            sent until you choose.
          </p>
          <ConsentPanel
            mine={step.mine}
            theirs={step.theirs}
            otherName={step.peer.deviceName}
            onChoose={step.answer}
          />
        </>
      )}
      {step.kind === 'working' && <Waiting onCancel={cancel}>{step.text}</Waiting>}
      {step.kind === 'result' && (
        <div className="azu-form">
          <div role={step.failed ? 'alert' : 'status'}>
            <h3 className="azu-subtitle">{step.title}</h3>
            {step.lines.map((line) => (
              <p key={line} className={step.failed ? 'azu-error' : 'azu-muted'}>
                {line}
              </p>
            ))}
          </div>
          <div className="azu-actions">
            {step.failed && (
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  idle();
                }}
              >
                Close
              </button>
            )}
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                if (step.failed) ask(step.mode);
                else idle();
              }}
            >
              {step.failed ? 'Try again' : 'Done'}
            </button>
          </div>
        </div>
      )}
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

/** A yes or no about the other device, naming it and showing its fingerprint. */
function Approve({
  title,
  peer,
  detail,
  no,
  yes,
  onAnswer,
}: {
  readonly title: string;
  readonly peer: SyncPeer;
  readonly detail: string;
  readonly no: string;
  readonly yes: string;
  readonly onAnswer: (ok: boolean) => void;
}) {
  return (
    <div className="azu-form" role="alertdialog" aria-labelledby="azu-approve-title">
      <h3 id="azu-approve-title" className="azu-subtitle">
        {title}
      </h3>
      <p>{detail}</p>
      <p className="azu-muted">
        Its code: <span className="azu-mono">{peer.fingerprint}</span>
      </p>
      <div className="azu-actions">
        <button
          type="button"
          className="azu-text-button"
          onClick={() => {
            onAnswer(false);
          }}
        >
          {no}
        </button>
        <button
          type="button"
          className="azu-button"
          onClick={() => {
            onAnswer(true);
          }}
        >
          {yes}
        </button>
      </div>
    </div>
  );
}
