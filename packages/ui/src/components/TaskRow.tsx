import type { ReactNode } from 'react';
import { sparkBurst } from '../effects.js';

interface TaskRowProps {
  readonly title: string;
  readonly detail?: string | undefined;
  readonly done: boolean;
  readonly onToggle?: (() => void) | undefined;
  readonly onOpen: () => void;
  readonly trailing?: ReactNode;
}

/**
 * A task or habit row. The check target is the whole left edge of the row, not a small box
 * (§11.2); the rest of the row opens the editor.
 */
export function TaskRow({ title, detail, done, onToggle, onOpen, trailing }: TaskRowProps) {
  return (
    <li className={`azu-row${done ? ' is-done' : ''}`}>
      {onToggle && (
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
      )}
      <button type="button" className="azu-row-body" onClick={onOpen}>
        <span className="azu-row-title">{title}</span>
        {detail && <span className="azu-row-detail">{detail}</span>}
      </button>
      {trailing}
    </li>
  );
}
