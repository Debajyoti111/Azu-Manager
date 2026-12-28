import { useState, type ReactNode } from 'react';
import { Icon } from '../components/Icon.js';

/** The second step of a form: closed until asked for, and saying what is in it. */
export function Advanced({
  what,
  children,
}: {
  readonly what: string;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="azu-advanced"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Icon name="tune" />
        <span>
          Advanced
          <small>{what}</small>
        </span>
        <Icon name="down" />
      </button>
      {open && children}
    </>
  );
}
