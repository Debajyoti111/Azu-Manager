import { useState, type ReactNode, type SyntheticEvent } from 'react';

/** One masked-free field for a code or key, which people read off another screen or paper. */
export function SecretAsk({
  label,
  hint,
  action = 'Continue',
  onSubmit,
  onCancel,
  children,
}: {
  readonly label: string;
  readonly hint: string;
  readonly action?: string;
  readonly onSubmit: (secret: string) => void;
  readonly onCancel: () => void;
  readonly children?: ReactNode;
}) {
  const [secret, setSecret] = useState('');
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (secret.trim() !== '') onSubmit(secret);
  };
  return (
    <form className="azu-form" onSubmit={submit}>
      <label className="azu-field">
        <span>{label}</span>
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
      <p className="azu-muted">{hint}</p>
      <button type="submit" className="azu-button" disabled={secret.trim() === ''}>
        {action}
      </button>
      {children}
      <button type="button" className="azu-text-button" onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}
