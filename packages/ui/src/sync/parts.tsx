import { useState, type ReactNode, type SyntheticEvent } from 'react';
import type {
  DataSummary,
  LinkOffer,
  LinkResult,
  SyncChoice,
  SyncCode,
  SyncCounts,
  ValueResult,
} from '../api.js';

/** The whole flow, shown from the start, with the step in progress marked. */
export function Steps({
  steps,
  current,
}: {
  readonly steps: readonly string[];
  readonly current?: number;
}) {
  return (
    <ol className="azu-steps-mini" aria-label="Steps">
      {steps.map((s, i) => (
        <li key={s} {...(i === current ? { 'aria-current': 'step' as const } : {})}>
          <span>{s}</span>
        </li>
      ))}
    </ol>
  );
}

/** Something is in progress or another device's turn: says which, with a moving bar. */
export function Waiting({
  children,
  onCancel,
}: {
  readonly children: ReactNode;
  readonly onCancel?: () => void;
}) {
  return (
    <div className="azu-form">
      <p role="status">{children}</p>
      <span className="azu-sync-progress-track" aria-hidden="true">
        <span className="azu-sync-progress-sweep" />
      </span>
      {onCancel && (
        <button type="button" className="azu-text-button" onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}

const count = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

export function summaryText(s: DataSummary): string {
  return [
    count(s.tasks, 'task'),
    count(s.habits, 'habit'),
    count(s.projects, 'project'),
    count(s.notes, 'note'),
  ].join(', ');
}

/** What the device that got (or did not get) the sync link has to do next. */
export function linkText(link: LinkResult, from: string): string {
  if (link === 'received')
    return 'Online sync came along. Next: in Settings, open the online sync section and sign in to the same storage account. Sign-ins are never copied.';
  if (link === 'failed')
    return 'The online sync link could not be saved here. Add this device with a code instead.';
  return `No online sync came from ${from}.`;
}

/** Asks before another device's online storage is kept here. */
export function LinkQuestion({
  offer,
  from,
  answer,
}: {
  readonly offer: LinkOffer;
  readonly from: string;
  readonly answer: (keep: boolean) => void;
}) {
  return (
    <div className="azu-form" role="alertdialog" aria-labelledby="azu-link-offer">
      <p id="azu-link-offer">
        {from} syncs with {offer.provider}
        {offer.project !== null && (
          <>
            , project <span className="azu-mono">{offer.project}</span>
          </>
        )}
        , account {offer.account}. Should this device sync there too?
      </p>
      <p className="azu-muted">
        Say yes only if that {offer.project === null ? 'account' : 'project'} is yours.
      </p>
      <div className="azu-actions">
        <button
          type="button"
          className="azu-text-button"
          onClick={() => {
            answer(false);
          }}
        >
          Do not use it
        </button>
        <button
          type="button"
          className="azu-button"
          onClick={() => {
            answer(true);
          }}
        >
          Use it
        </button>
      </div>
    </div>
  );
}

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
  const [pasted, setPasted] = useState('');
  const [copied, setCopied] = useState(false);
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
          A recovery key resets a forgotten password, and sync needs one. Keep it somewhere safe,
          away from this device. It cannot bring data back if every device is lost.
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
  const matches = sameKey(pasted, key);
  return (
    <div className="azu-recovery" role="group" aria-labelledby="azu-recovery-title">
      <h3 id="azu-recovery-title" className="azu-subtitle">
        Your recovery key
      </h3>
      <p className="azu-muted">
        It resets a forgotten password. Save it in a password manager or write it down, away from
        this device. It is shown only now.
      </p>
      <div className="azu-recovery-box">
        <p className="azu-recovery-key azu-mono" aria-label={key.split('').join(' ')}>
          {key}
        </p>
        <button
          type="button"
          className="azu-outline-button"
          onClick={() => {
            void navigator.clipboard.writeText(key).then(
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
        <span>Paste the key here to confirm you saved it</span>
        <input
          className="azu-input azu-mono"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={pasted}
          onChange={(e) => {
            setPasted(e.target.value);
          }}
        />
      </label>
      {pasted !== '' && !matches && <p className="azu-error">That does not match the key above.</p>}
      {matches && (
        <p className="azu-ok" role="status">
          Key confirmed.
        </p>
      )}
      <button type="button" className="azu-button" disabled={!matches} onClick={onDone}>
        Continue
      </button>
    </div>
  );
}

/** Keys compare without spaces, dashes or case, so a hand-typed copy also counts. */
function sameKey(a: string, b: string): boolean {
  const norm = (k: string) => k.replace(/[^0-9a-z]/gi, '').toUpperCase();
  return norm(a) !== '' && norm(a) === norm(b);
}

function when(utc: number | null): string {
  return utc === null ? 'never' : new Date(utc).toLocaleString();
}

/** "Connecting sync": counts on each side, then Merge (default), Use other device, Keep this. */
export function ConsentPanel({
  mine,
  theirs,
  otherName,
  title = 'Both devices have data',
  warnings = {
    use_other: `Replace everything on this device with ${otherName}'s data? This device's data is saved on it first.`,
    keep_this: `Replace everything on ${otherName} with this device's data? Its data is saved on it first.`,
  },
  canKeepThis = true,
  onChoose,
}: {
  readonly mine: SyncCounts;
  readonly theirs: SyncCounts;
  readonly otherName: string;
  readonly title?: string;
  /** What each replacing choice asks before it is taken. */
  readonly warnings?: Readonly<Record<'use_other' | 'keep_this', string>>;
  /** False where this device cannot replace the other side's data. */
  readonly canKeepThis?: boolean;
  readonly onChoose: (c: SyncChoice | null) => void;
}) {
  const [warn, setWarn] = useState<'use_other' | 'keep_this' | null>(null);
  const rows: [string, keyof SyncCounts][] = [
    ['Projects', 'projects'],
    ['Tasks', 'tasks'],
    ['Notes', 'notes'],
  ];
  return (
    <div className="azu-consent" role="alertdialog" aria-labelledby="azu-consent-title">
      <h3 id="azu-consent-title" className="azu-subtitle">
        {title}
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
          <p className="azu-error">{warnings[warn]}</p>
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
          {canKeepThis && (
            <button
              type="button"
              className="azu-outline-button"
              onClick={() => {
                setWarn('keep_this');
              }}
            >
              Keep this device&apos;s data
            </button>
          )}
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
