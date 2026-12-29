import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import type { AccountResult } from '../api.js';
import { useBackCloses } from '../back.js';
import { useApp } from '../context.js';

const WORD = 'DELETE';

/**
 * Confirms a delete that cannot be undone: the word DELETE typed out, and the password for a
 * locked profile. `run` checks both again, so this screen is only the first gate.
 */
export function DeleteDialog({
  title,
  message,
  action,
  run,
  onDeleted,
  onClose,
}: {
  readonly title: string;
  readonly message: ReactNode;
  readonly action: string;
  readonly run: (confirm: string, password: string | null) => Promise<AccountResult>;
  readonly onDeleted: () => void;
  readonly onClose: () => void;
}) {
  const { api } = useApp();
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useBackCloses(true, () => {
    if (!busy) onClose();
  });
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  const needsPassword = api.profile().hasPassword;
  const ready = typed === WORD && (!needsPassword || password.length > 0) && !busy;

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    void run(typed, needsPassword ? password : null).then((r) => {
      if (r.ok) {
        onDeleted();
        return;
      }
      setBusy(false);
      setPassword('');
      setError(r.message);
    });
  };

  // On <body>: the settings card clips what is inside it, and would cut the dialog off.
  return createPortal(
    <div className="azu-confirm-layer">
      <button
        type="button"
        className="azu-backdrop"
        aria-label="Cancel"
        tabIndex={-1}
        onClick={onClose}
      />
      <form
        className="azu-confirm azu-delete-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-m`}
        onSubmit={submit}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <h2 id={`${id}-t`}>{title}</h2>
        <p id={`${id}-m`} className="azu-muted">
          {message}
        </p>
        {needsPassword && (
          <label className="azu-field">
            <span>Password</span>
            <input
              className="azu-input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </label>
        )}
        <label className="azu-field">
          <span>
            Type <strong>{WORD}</strong> to confirm
          </span>
          <input
            className="azu-input azu-delete-word"
            value={typed}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => {
              setTyped(e.target.value);
            }}
          />
        </label>
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <div className="azu-actions">
          <button ref={cancel} type="button" className="azu-text-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="azu-button azu-button-danger" disabled={!ready}>
            {busy ? 'Deleting…' : action}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
