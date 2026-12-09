import { useEffect, useId, useRef, type ReactNode } from 'react';

interface SheetProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** A bottom sheet. Back gesture and the backdrop close it; focus moves into it on open. */
export function Sheet({ title, onClose, children }: SheetProps) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>('[data-autofocus]');
    (first ?? ref.current)?.focus();
  }, []);
  return (
    <div className="azu-sheet-layer">
      <button
        type="button"
        className="azu-backdrop"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={ref}
        className="azu-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
      >
        <div className="azu-sheet-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="azu-text-button" onClick={onClose}>
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
