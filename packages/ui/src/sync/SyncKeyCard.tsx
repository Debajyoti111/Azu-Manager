import { useState } from 'react';

/** Keys compare without spaces, dashes or case, so a hand-typed copy also counts. */
function sameKey(a: string, b: string): boolean {
  const norm = (k: string) => k.replace(/[^0-9a-z]/gi, '').toUpperCase();
  return norm(a) !== '' && norm(a) === norm(b);
}

/**
 * Shows a new sync key once and does not go on until the person has pasted or typed it back:
 * nothing changes online before that.
 */
export function SyncKeyCard({
  syncKey,
  action,
  busy,
  onSaved,
  onCancel,
}: {
  readonly syncKey: string;
  readonly action: string;
  readonly busy?: boolean;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [copied, setCopied] = useState(false);
  const matches = sameKey(typed, syncKey);
  return (
    <div className="azu-form" role="group" aria-labelledby="azu-sync-key-title">
      <h3 id="azu-sync-key-title" className="azu-subtitle">
        Your sync key
      </h3>
      <p className="azu-muted">
        It opens your online data if you ever have no linked device. It does not reset your
        password. Save it in a password manager or write it down. It is shown only now.
      </p>
      <p className="azu-callout" role="note">
        Lose this key and every linked device, and nobody can open the online data.
      </p>
      <div className="azu-recovery-box">
        <p className="azu-recovery-key azu-mono" aria-label={syncKey.split('').join(' ')}>
          {syncKey}
        </p>
        <button
          type="button"
          className="azu-outline-button"
          onClick={() => {
            void navigator.clipboard.writeText(syncKey).then(
              () => {
                setCopied(true);
              },
              () => {
                setCopied(false);
              },
            );
          }}
        >
          {copied ? 'Copied' : 'Copy key'}
        </button>
      </div>
      <label className="azu-field">
        <span>Paste the sync key to confirm you saved it</span>
        <input
          className="azu-input azu-mono"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
          }}
        />
      </label>
      {typed !== '' && !matches && <p className="azu-error">That does not match the key above.</p>}
      <button
        type="button"
        className="azu-button"
        disabled={!matches || busy === true}
        onClick={onSaved}
      >
        {action}
      </button>
      <button type="button" className="azu-text-button" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}
