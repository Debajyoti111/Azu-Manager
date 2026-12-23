import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon.js';
import { QuestPath } from './QuestPath.js';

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
      <header className="azu-header azu-screen-head">
        <button type="button" className="azu-icon-button" onClick={onBack} aria-label="Back">
          <Icon name="back" />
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
  icon,
  children,
}: {
  readonly title: string;
  readonly icon?: IconName;
  readonly children?: ReactNode;
}) {
  return (
    <div className="azu-empty">
      {icon && <QuestPath icon={icon} />}
      <p className="azu-empty-title">{title}</p>
      {children}
    </div>
  );
}

/** Row shapes while data loads. They fade in late, so a fast load shows nothing at all. */
export function Loading() {
  return (
    <div className="azu-loading" role="status">
      <span className="azu-sr">Loading…</span>
      <span className="azu-bone" />
      <span className="azu-bone" />
      <span className="azu-bone" />
    </div>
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
      {/* Slid, not resized, so nothing relays out. */}
      <div
        className="azu-progress-fill"
        style={{ transform: `translateX(${String(pct - 100)}%)` }}
      />
    </div>
  );
}
