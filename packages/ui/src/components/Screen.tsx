import type { ReactNode } from 'react';

/** A full-height screen above the tabs, with a back button for users without the gesture. */
export function Screen({
  title,
  onBack,
  actions,
  children,
}: {
  readonly title: string;
  readonly onBack: () => void;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="azu-screen-layer" role="region" aria-label={title}>
      <header className="azu-header">
        <button type="button" className="azu-text-button" onClick={onBack} aria-label="Back">
          ‹ Back
        </button>
        <h1>{title}</h1>
        {actions}
      </header>
      <div className="azu-content">{children}</div>
    </div>
  );
}

export function Empty({
  title,
  children,
}: {
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="azu-empty">
      <p className="azu-empty-title">{title}</p>
      {children}
    </div>
  );
}

export function Loading() {
  return (
    <p className="azu-muted" role="status">
      Loading…
    </p>
  );
}

export function ProgressBar({ value, label }: { readonly value: number; readonly label: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div
      className="azu-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      {/* Slid, not resized, so the segments keep their size and nothing relays out. */}
      <div
        className="azu-progress-fill"
        style={{ transform: `translateX(${String(pct - 100)}%)` }}
      />
    </div>
  );
}
