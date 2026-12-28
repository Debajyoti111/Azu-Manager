import { useState } from 'react';
import { useApp } from '../context.js';
import { DeleteDialog } from './DeleteDialog.js';

/** "Delete profile" and its dialog. */
export function DeleteProfile() {
  const { api } = useApp();
  const accounts = api.accounts;
  const [open, setOpen] = useState(false);
  const remove = accounts?.deleteAccount?.bind(accounts);
  if (!remove) return null;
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
          title={`Delete @${api.profile().username}?`}
          message="All tasks, habits, projects, notes and XP in this profile are deleted from this device. This can not be undone."
          action="Delete profile"
          run={remove}
          onDeleted={() => {
            // The profile is gone; restart at the account list.
            accounts?.switchAccount();
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}
