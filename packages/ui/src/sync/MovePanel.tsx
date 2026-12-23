import { useState } from 'react';
import type { CloudMoveStep, CloudProvider, CloudSyncApi, ValueResult } from '../api.js';
import { providerName } from './cloud-view.js';
import { ConsentPanel } from './parts.js';
import { SecretAsk } from './SecretAsk.js';
import { SyncKeyCard } from './SyncKeyCard.js';

type Step =
  | { readonly kind: 'offer' }
  | { readonly kind: 'working' }
  | { readonly kind: 'key'; readonly secret: string }
  | Exclude<CloudMoveStep, { kind: 'new_key' | 'done' }>;

/** "Move to the new storage, or keep the old one?" and everything until the switch. */
export function MovePanel({
  cloud,
  from,
  to,
  onDone,
}: {
  readonly cloud: CloudSyncApi;
  readonly from: CloudProvider;
  readonly to: CloudProvider;
  readonly onDone: (message: string | null) => void;
}) {
  const [step, setStep] = useState<Step>({ kind: 'offer' });
  const [error, setError] = useState<string | null>(null);
  const [wipe, setWipe] = useState(false);
  const [old, next] = [providerName(from), providerName(to)];

  const keep = () => {
    void cloud.keepCurrent().then((r) => {
      onDone(r.ok ? null : r.message);
    });
  };
  const run = (action: () => Promise<ValueResult<CloudMoveStep>>, back: Step = step) => {
    setError(null);
    setWipe(false);
    setStep({ kind: 'working' });
    void action().then(async (r) => {
      if (!r.ok) {
        setStep(back);
        setError(r.message);
        return;
      }
      const s = r.value;
      if (s.kind === 'done') {
        onDone(
          `Now syncing with ${next}. Your data is still in ${old}; delete it there if you no longer want it. ` +
            (s.othersTold
              ? `Your other devices stay on ${old} until you connect them to ${next}; they will be told to.`
              : `Your other devices stay on ${old} until you connect each one to ${next}.`),
        );
      } else if (s.kind === 'new_key') {
        const key = await cloud.newSyncKey();
        if (key.ok) setStep({ kind: 'key', secret: key.value });
        else {
          setStep({ kind: 'offer' });
          setError(key.message);
        }
      } else setStep(s);
    });
  };

  return (
    <div className="azu-form" role="group" aria-label={`Move to ${next}`}>
      {step.kind === 'offer' && (
        <>
          <p className="azu-lead">
            You are signed in to {next}. Only one storage is used at a time.
          </p>
          <button
            type="button"
            className="azu-button"
            onClick={() => {
              run(() => cloud.prepareMove(false));
            }}
          >
            Move to {next} (copy my data there)
          </button>
          <button type="button" className="azu-outline-button" onClick={keep}>
            Keep {old}
          </button>
        </>
      )}
      {step.kind === 'working' && <p role="status">Moving to {next}…</p>}
      {step.kind === 'old_unreachable' && (
        <>
          <p className="azu-callout" role="alert">
            {old} cannot be read: {step.message} Anything only there will not be copied.
          </p>
          <button
            type="button"
            className="azu-button"
            onClick={() => {
              run(() => cloud.prepareMove(true));
            }}
          >
            Move this device&apos;s data only
          </button>
          <button type="button" className="azu-text-button" onClick={keep}>
            Stop
          </button>
        </>
      )}
      {step.kind === 'key' && (
        <SyncKeyCard
          syncKey={step.secret}
          action={`Move to ${next}`}
          onSaved={() => {
            run(() => cloud.unlockMove(step.secret), { kind: 'offer' });
          }}
          onCancel={keep}
        />
      )}
      {step.kind === 'need_key' && !wipe && (
        <SecretAsk
          label={`Code or sync key for the data in ${next}`}
          hint={`${next} already holds data for this profile under another key.`}
          onSubmit={(s) => {
            run(() => cloud.unlockMove(s));
          }}
          onCancel={keep}
        >
          {step.canReplace && (
            <button
              type="button"
              className="azu-outline-button"
              onClick={() => {
                setWipe(true);
              }}
            >
              Replace it with this device&apos;s data
            </button>
          )}
        </SecretAsk>
      )}
      {step.kind === 'need_key' && wipe && (
        <div className="azu-form" role="alertdialog" aria-labelledby="azu-move-wipe">
          <p id="azu-move-wipe" className="azu-error">
            Delete what {next} holds for this profile and put this device&apos;s data there? Devices
            using it will ask what to keep.
          </p>
          <button
            type="button"
            className="azu-button azu-button-danger"
            onClick={() => {
              run(() => cloud.completeMove('keep_this'));
            }}
          >
            Replace
          </button>
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              setWipe(false);
            }}
          >
            Back
          </button>
        </div>
      )}
      {step.kind === 'unreadable' && (
        <div className="azu-form" role="alertdialog" aria-labelledby="azu-move-damaged">
          <p id="azu-move-damaged" className="azu-error">
            Some of the data in {next} cannot be read. Replace everything there with this
            device&apos;s data?
          </p>
          <button
            type="button"
            className="azu-button azu-button-danger"
            onClick={() => {
              run(() => cloud.completeMove('keep_this'));
            }}
          >
            Replace
          </button>
          <button type="button" className="azu-text-button" onClick={keep}>
            Keep {old}
          </button>
        </div>
      )}
      {step.kind === 'choose' && (
        <ConsentPanel
          mine={step.mine}
          theirs={step.theirs}
          otherName={next}
          title="Both have data"
          warnings={{
            use_other: `Replace everything on this device with the data in ${next}? This device's data is saved on it first.`,
            keep_this: `Replace everything in ${next} with this device's data?`,
          }}
          canKeepThis={step.canReplace}
          onChoose={(c) => {
            if (c) run(() => cloud.completeMove(c));
            else keep();
          }}
        />
      )}
      {error && (
        <p className="azu-error" role="alert">
          {error} {old} is still in use.
        </p>
      )}
    </div>
  );
}
