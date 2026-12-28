import { useState } from 'react';
import { useApp } from '../context.js';
import { useNav } from '../navigation.js';
import { pendingText, providerName, useCloudView } from './cloud-view.js';
import { SyncProgress, useShownActivity } from './SyncProgress.js';

/**
 * One quiet line on Today about cloud sync: a setup or sign-in to finish, changes that just
 * arrived, or changes waiting for the upload button. Always dismissible.
 */
export function CloudNotice() {
  const { api, refresh } = useApp();
  const nav = useNav();
  const cloud = api.cloud;
  const view = useCloudView(cloud);
  const activity = useShownActivity(view.state === 'ready' ? view.activity : null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!cloud) return null;
  if (activity)
    return (
      <div className="azu-cloud-notice is-moving">
        <SyncProgress activity={activity} />
      </div>
    );

  let id: string;
  let text: string;
  let action: { label: string; run: () => void } | null = null;
  let close = () => {
    setDismissed(id);
  };
  const provider = view.provider ?? 'drive';
  const short = provider === 'drive' ? 'Drive' : providerName(provider);
  if (view.state === 'signin_needed' && provider !== 'drive') {
    // A project sign-in needs an email and a code or password: that form is in Settings.
    id = 'signin';
    text = `Sign in to ${short} to keep syncing: Progress, Developer options`;
  } else if (view.state === 'setup' && !view.switchingTo) {
    id = 'setup';
    text = `One step left to turn on ${short} sync`;
    action = {
      label: 'Finish',
      run: () => {
        nav.open({ kind: 'progress', at: 'sync' });
      },
    };
  } else if (view.state === 'signin_needed') {
    id = 'signin';
    text = error ?? 'Sign in with Google to keep syncing';
    action = {
      label: error ? 'Try again' : 'Sign in',
      run: () => {
        setError(null);
        void cloud.connect().then((r) => {
          if (r.ok) refresh();
          else if (r.code !== 'cancelled') setError(r.message);
        });
      },
    };
  } else if (view.state === 'ready' && view.note) {
    id = view.note;
    text = view.note;
    close = () => {
      cloud.dismissNote();
    };
  } else if (view.state === 'ready' && view.pending > 0 && !view.autoSync && !view.syncing) {
    id = `pending-${String(view.pending)}`;
    text = view.error ? view.error.message : pendingText(view.pending);
    action = { label: `Sync with ${short}`, run: () => void cloud.syncNow() };
  } else {
    return null;
  }
  if (dismissed === id) return null;

  return (
    <div className="azu-cloud-notice" role="status">
      <span>{text}</span>
      {action && (
        <button type="button" className="azu-text-button" onClick={action.run}>
          {action.label}
        </button>
      )}
      <button type="button" className="azu-icon-button" aria-label="Dismiss" onClick={close}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path
            d="M6 6l12 12M18 6L6 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
}
