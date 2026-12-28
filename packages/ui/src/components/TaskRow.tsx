import type { ReactNode } from 'react';
import { sparkBurst } from '../effects.js';

interface TaskRowProps {
  readonly title: string;
  readonly detail?: string | undefined;
  /** Start time, set apart from the detail so times line up down the list. */
  readonly time?: string | undefined;
  readonly done: boolean;
  /** The one to do now; at most one row in a list. */
  readonly next?: boolean | undefined;
  /** Done and about to leave its list. */
  readonly leaving?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly onOpen: () => void;
  readonly trailing?: ReactNode;
  /** The row the first-time tour points at. */
  readonly tour?: boolean | undefined;
}

/**
 * One stop on the quest line. The check target is the whole left edge of the row, not a small
 * box (§11.2); the rest of the row opens the editor.
 */
export function TaskRow({
  title,
  detail,
  time,
  done,
  next = false,
  leaving = false,
  onToggle,
  onOpen,
  trailing,
  tour = false,
}: TaskRowProps) {
  return (
    <li
      data-tour={tour ? 'task' : undefined}
      className={`azu-row azu-quest${done ? ' is-done' : ''}${next ? ' is-next' : ''}${leaving ? ' is-leaving' : ''}`}
    >
      {onToggle ? (
        <button
          type="button"
          className="azu-row-check"
          aria-pressed={done}
          aria-label={done ? `Mark ${title} not done` : `Mark ${title} done`}
          onClick={(e) => {
            if (!done) sparkBurst(e.currentTarget);
            onToggle();
          }}
        >
          <span className="azu-check-mark" aria-hidden="true" />
        </button>
      ) : (
        <span className="azu-row-check" aria-hidden="true">
          <span className="azu-row-dot" />
        </span>
      )}
      <button type="button" className="azu-row-body" onClick={onOpen}>
        <span className="azu-row-text">
          <span className="azu-row-title">
            <span className="azu-strike">{title}</span>
          </span>
          {detail && <span className="azu-row-detail">{detail}</span>}
          {/* After the title so the row is named by its task; drawn above it. */}
          {next && <span className="azu-row-next">Up next</span>}
        </span>
        {time && <span className="azu-row-time">{time}</span>}
      </button>
      {trailing}
    </li>
  );
}
