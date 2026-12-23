import { useState } from 'react';
import type { CloudSyncApi, ValueResult } from '../api.js';
import { PasswordAsk } from './parts.js';
import { SecretAsk } from './SecretAsk.js';
import { SyncKeyCard } from './SyncKeyCard.js';

export type KeyTask = 'change' | 'exposed' | 'check';

/** "Change sync key", "My key was exposed" and "Check my sync key". */
export function SyncKeyTask({
  cloud,
  task,
  where,
  onDone,
}: {
  readonly cloud: CloudSyncApi;
  readonly task: KeyTask;
  readonly where: string;
  readonly onDone: (message: string | null) => void;
}) {
  const [made, setMade] = useState<string | null>(null);
  const [warned, setWarned] = useState(task !== 'exposed');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unpulled, setUnpulled] = useState(false);
  const cancel = () => {
    onDone(null);
  };
  const run = <T,>(action: () => Promise<ValueResult<T>>, then: (value: T) => void) => {
    setBusy(true);
    setError(null);
    void action().then((r) => {
      setBusy(false);
      if (r.ok) then(r.value);
      else setError(r.message);
    });
  };
  const problem = error && (
    <p className="azu-error" role="alert">
      {error}
    </p>
  );

  if (task === 'check')
    return (
      <>
        <SecretAsk
          label="The key you saved"
          hint={`Checks that it opens your data in ${where}. Nothing changes.`}
          action="Check"
          onSubmit={(secret) => {
            run(
              () => cloud.checkKey(secret),
              (ok) => {
                onDone(
                  ok
                    ? `That key opens your data in ${where}.`
                    : `That key does not open your data in ${where}. Change the sync key to get one that does.`,
                );
              },
            );
          }}
          onCancel={cancel}
        />
        {problem}
      </>
    );
  if (!warned)
    return (
      <div className="azu-form" role="alertdialog" aria-labelledby="azu-exposed">
        <p id="azu-exposed" className="azu-error">
          Use this only if someone else may have your sync key or your data. Everything in {where}{' '}
          is encrypted again under new keys and uploaded from this device. Your other devices must
          connect again, and anything only they have not synced stays on them until they do.
        </p>
        <button
          type="button"
          className="azu-button azu-button-danger"
          onClick={() => {
            setWarned(true);
          }}
        >
          Continue
        </button>
        <button type="button" className="azu-text-button" onClick={cancel}>
          Cancel
        </button>
      </div>
    );
  if (made === null)
    return (
      <PasswordAsk
        label="Your password"
        action="Make a new sync key"
        busy={busy}
        error={error}
        onSubmit={(password) => {
          run(() => cloud.changeKey(password), setMade);
        }}
        onCancel={cancel}
      />
    );
  const replace = (anyway: boolean) => {
    setBusy(true);
    setError(null);
    void cloud.replaceExposedKey(anyway).then((r) => {
      setBusy(false);
      if (r.ok) onDone(`Uploaded again under new keys. Connect your other devices again.`);
      else {
        setError(r.message);
        setUnpulled(r.code === 'unpulled');
      }
    });
  };
  if (unpulled)
    return (
      <div className="azu-form" role="alertdialog" aria-labelledby="azu-unpulled">
        <p id="azu-unpulled" className="azu-error">
          {error} If you continue, changes that are only online and on your other devices may be
          lost.
        </p>
        <button
          type="button"
          className="azu-button"
          disabled={busy}
          onClick={() => {
            replace(false);
          }}
        >
          Try again
        </button>
        <button
          type="button"
          className="azu-button azu-button-danger"
          disabled={busy}
          onClick={() => {
            replace(true);
          }}
        >
          Continue anyway
        </button>
        <button type="button" className="azu-text-button" onClick={cancel}>
          Cancel
        </button>
      </div>
    );
  return (
    <>
      <SyncKeyCard
        syncKey={made}
        busy={busy}
        action={task === 'exposed' ? 'Encrypt and upload again' : 'Use this key'}
        onSaved={() => {
          if (task === 'exposed') {
            replace(false);
            return;
          }
          run(
            () => cloud.confirmKey(),
            (state) => {
              onDone(
                state === 'active'
                  ? 'The new sync key is active. The old one no longer works.'
                  : state === 'lost'
                    ? 'Another device changed the sync key at the same moment. The key you just saved is not active: use the other one, or change it again.'
                    : 'New sync key saved. It takes effect at the next successful sync; until then the previous key still works.',
              );
            },
          );
        }}
        onCancel={cancel}
      />
      {problem}
    </>
  );
}
