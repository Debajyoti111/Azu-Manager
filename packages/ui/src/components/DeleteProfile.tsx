import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../context.js';

const WORD = 'DELETE';

/**
 * "Delete profile" and its dialog: the word DELETE typed out, and the password for a locked
 * profile. Both are checked again by the account store, so this screen is only the first gate.
 */
export function DeleteProfile() {
  const { api } = useApp();
  const accounts = api.accounts;
  const [open, setOpen] = useState(false);
  if (!accounts?.deleteAccount) return null;
  return (
    <div className="azu-danger-zone">
      <h3 className="azu-subtitle">Delete profile</h3>
      <p className="azu-muted">
        Removes this profile and everything in it from this device. Backup files you saved elsewhere
        are not touched.
      </p>
      <button
        type="button"
        className="azu-outline-button azu-outline-danger"
        onClick={() => {
          setOpen(true);
        }}
      >
        Delete profile
      </button>
      {open && (
        <DeleteDialog
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function DeleteDialog({ onClose }: { readonly onClose: () => void }) {
  const { api } = useApp();
  const accounts = api.accounts;
  const profile = api.profile();
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [typed, setTyped] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  const needsPassword = profile.hasPassword;
  const ready = typed === WORD && (!needsPassword || password.length > 0) && !busy;

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (!ready || !accounts?.deleteAccount) return;
    setBusy(true);
    setError(null);
    void accounts.deleteAccount(typed, needsPassword ? password : null).then((r) => {
      if (r.ok) {
        // The profile is gone; restart at the account list.
        accounts.switchAccount();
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
        <h2 id={`${id}-t`}>Delete @{profile.username}?</h2>
        <p id={`${id}-m`} className="azu-muted">
          All tasks, habits, projects, notes and XP in this profile are deleted from this device.
          This can not be undone.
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
            {busy ? 'Deleting…' : 'Delete profile'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
