import { useEffect, useState } from 'react';
import type { CloudActivity } from '../api.js';

/** A fast sync still shows long enough to be seen, instead of flashing. */
const MIN_SHOWN_MS = 900;

/** `activity`, held on screen for a moment after it ends. */
export function useShownActivity(activity: CloudActivity | null): CloudActivity | null {
  const [held, setHeld] = useState(activity);
  if (activity !== null && activity !== held) setHeld(activity);
  useEffect(() => {
    if (activity !== null) return;
    const t = setTimeout(() => {
      setHeld(null);
    }, MIN_SHOWN_MS);
    return () => {
      clearTimeout(t);
    };
  }, [activity]);
  return activity ?? held;
}

/**
 * Upload or download in progress. Names no provider, so every cloud backend uses it as is.
 * The bar fills when the number of steps is known and sweeps when it is not.
 */
export function SyncProgress({ activity }: { readonly activity: CloudActivity }) {
  const up = activity.phase === 'upload';
  const label = up ? 'Uploading' : 'Downloading';
  // One batch has no useful halfway point, so it sweeps like a download.
  const counted = up && activity.total > 1 ? activity : null;
  return (
    <div className="azu-sync-progress" data-phase={activity.phase}>
      <span className="azu-sync-progress-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22">
          <path
            className="azu-sync-progress-cloud"
            d="M7 18h10a4 4 0 00.5-7.97A6 6 0 006 9.5 4.25 4.25 0 007 18z"
          />
          <path
            className="azu-sync-progress-arrow"
            d={up ? 'M12 16v-6M9.5 12.5L12 10l2.5 2.5' : 'M12 10v6M9.5 13.5L12 16l2.5-2.5'}
          />
        </svg>
      </span>
      <span className="azu-sync-progress-body">
        <span className="azu-sync-progress-text" role="status">
          {label}…
          {counted && (
            <span className="azu-muted">
              {String(counted.done)} of {String(counted.total)}
            </span>
          )}
        </span>
        <span
          className="azu-sync-progress-track"
          role="progressbar"
          aria-label={label}
          {...(counted
            ? { 'aria-valuemin': 0, 'aria-valuemax': counted.total, 'aria-valuenow': counted.done }
            : {})}
        >
          {counted ? (
            <span
              className="azu-sync-progress-fill"
              style={{ transform: `scaleX(${String(counted.done / counted.total)})` }}
            />
          ) : (
            <span className="azu-sync-progress-sweep" />
          )}
        </span>
      </span>
    </div>
  );
}
