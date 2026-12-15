import { useState, type SyntheticEvent } from 'react';
import type { SyncChoice, SyncCode, SyncCounts, ValueResult } from '../api.js';

/** Draws the QR from its modules as SVG rects: no markup crosses the bridge. */
export function QrCode({ code }: { readonly code: SyncCode }) {
  const quiet = 4;
  const size = code.width + quiet * 2;
  let d = '';
  code.modules.forEach((dark, i) => {
    if (dark)
      d += `M${String((i % code.width) + quiet)} ${String(Math.floor(i / code.width) + quiet)}h1v1h-1z`;
  });
  return (
    <figure className="azu-qr">
      <svg viewBox={`0 0 ${String(size)} ${String(size)}`} role="img" aria-label="Sync code">
        <rect width={size} height={size} className="azu-qr-paper" />
        <path d={d} className="azu-qr-ink" shapeRendering="crispEdges" />
      </svg>
      <figcaption className="azu-muted">
        This device: <span className="azu-mono">{code.fingerprint}</span>
      </figcaption>
    </figure>
  );
}

/** Asks a password before anything is shown or scanned. */
export function PasswordAsk({
  label,
  action,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  readonly label: string;
  readonly action: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSubmit: (password: string) => void;
  readonly onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (!busy && password !== '') onSubmit(password);
  };
  return (
    <form className="azu-form" onSubmit={submit}>
      <label className="azu-field">
        <span>{label}</span>
        <input
          autoFocus
          type="password"
          autoComplete="current-password"
          className="azu-input"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />
      </label>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <div className="azu-actions">
        <button type="button" className="azu-text-button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="azu-button" disabled={busy || password === ''}>
          {action}
        </button>
      </div>
    </form>
  );
}

/**
 * Makes a recovery key and does not let go until the person says it is saved: sync stays off
 * until then (DESIGN.md §9.3.1).
 */
export function RecoveryKeySetup({
  create,
  password: given,
  onDone,
  onCancel,
}: {
  readonly create: (password: string) => Promise<ValueResult<string>>;
  /** Known already (right after an import); otherwise asked here. */
  readonly password?: string;
  readonly onDone: () => void;
  readonly onCancel?: () => void;
}) {
  const [key, setKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const make = (password: string) => {
    setBusy(true);
    setError(null);
    void create(password).then((r) => {
      setBusy(false);
      if (r.ok) setKey(r.value);
      else setError(r.message);
    });
  };
  if (key === null) {
    return (
      <div className="azu-recovery">
        <h3 className="azu-subtitle">Recovery key</h3>
        <p className="azu-muted">
          Before sync turns on, save a recovery key somewhere safe, away from this device. It resets
          a forgotten password here. It cannot bring data back if every device is lost.
        </p>
        {given !== undefined ? (
          <button
            type="button"
            className="azu-button"
            disabled={busy}
            onClick={() => {
              make(given);
            }}
          >
            Make my recovery key
          </button>
        ) : (
          <PasswordAsk
            label="Your password"
            action="Make my recovery key"
            busy={busy}
            error={error}
            onSubmit={make}
            onCancel={onCancel ?? (() => undefined)}
          />
        )}
        {given !== undefined && error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="azu-recovery" role="group" aria-labelledby="azu-recovery-title">
      <h3 id="azu-recovery-title" className="azu-subtitle">
        Your recovery key
      </h3>
      <p className="azu-recovery-key azu-mono" aria-label={key.split('').join(' ')}>
        {key}
      </p>
      <p className="azu-muted">
        Write it down or save it in a password manager. It is shown only now.
      </p>
      <label className="azu-check">
        <input
          type="checkbox"
          checked={saved}
          onChange={(e) => {
            setSaved(e.target.checked);
          }}
        />
        <span>I have saved my recovery key</span>
      </label>
      <button type="button" className="azu-button" disabled={!saved} onClick={onDone}>
        Continue
      </button>
    </div>
  );
}

function when(utc: number | null): string {
  return utc === null ? 'never' : new Date(utc).toLocaleString();
}

/** "Connecting sync": counts on each side, then Merge (default), Use other device, Keep this. */
export function ConsentPanel({
  mine,
  theirs,
  otherName,
  onChoose,
}: {
  readonly mine: SyncCounts;
  readonly theirs: SyncCounts;
  readonly otherName: string;
  readonly onChoose: (c: SyncChoice | null) => void;
}) {
  const [warn, setWarn] = useState<SyncChoice | null>(null);
  const rows: [string, keyof SyncCounts][] = [
    ['Projects', 'projects'],
    ['Tasks', 'tasks'],
    ['Notes', 'notes'],
  ];
  return (
    <div className="azu-consent" role="alertdialog" aria-labelledby="azu-consent-title">
      <h3 id="azu-consent-title" className="azu-subtitle">
        Both devices have data
      </h3>
      <table className="azu-consent-table">
        <thead>
          <tr>
            <th scope="col" />
            <th scope="col">This device</th>
            <th scope="col">{otherName}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, k]) => (
            <tr key={k}>
              <th scope="row">{label}</th>
              <td>{String(mine[k])}</td>
              <td>{String(theirs[k])}</td>
            </tr>
          ))}
          <tr>
            <th scope="row">Last change</th>
            <td>{when(mine.newestChangeUtc)}</td>
            <td>{when(theirs.newestChangeUtc)}</td>
          </tr>
        </tbody>
      </table>
      {warn ? (
        <>
          <p className="azu-error">
            {warn === 'use_other'
              ? `Replace everything on this device with ${otherName}'s data? This device's data is saved on it first.`
              : `Replace everything on ${otherName} with this device's data? Its data is saved on it first.`}
          </p>
          <div className="azu-actions">
            <button
              type="button"
              className="azu-text-button"
              onClick={() => {
                setWarn(null);
              }}
            >
              Back
            </button>
            <button
              type="button"
              className="azu-button azu-button-danger"
              onClick={() => {
                onChoose(warn);
              }}
            >
              Replace
            </button>
          </div>
        </>
      ) : (
        <div className="azu-form">
          <button
            type="button"
            className="azu-button"
            onClick={() => {
              onChoose('merge');
            }}
          >
            Merge (recommended)
          </button>
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              setWarn('use_other');
            }}
          >
            Use {otherName}&apos;s data
          </button>
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              setWarn('keep_this');
            }}
          >
            Keep this device&apos;s data
          </button>
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              onChoose(null);
            }}
          >
            Not now
          </button>
        </div>
      )}
    </div>
  );
}
