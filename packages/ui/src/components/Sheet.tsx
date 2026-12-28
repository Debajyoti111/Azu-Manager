import { useEffect, useId, useRef, type PointerEvent, type ReactNode } from 'react';
import { Icon } from './Icon.js';

interface SheetProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** Past this distance, or thrown faster than this, letting go closes the sheet. */
const CLOSE_PX = 110;
const CLOSE_PX_PER_MS = 0.6;
const STAYS_MS = 400;

/** Lets a finger pull the sheet down by its head; it follows 1:1 and springs back if let go early. */
function usePullDown(onClose: () => void) {
  const sheet = useRef<HTMLDivElement>(null);
  const pull = useRef<{ y: number; t: number; dy: number; v: number } | null>(null);
  const end = () => {
    const p = pull.current;
    pull.current = null;
    if (!p || !sheet.current) return;
    const back = () => {
      if (!sheet.current) return;
      sheet.current.style.transition = '';
      sheet.current.style.transform = '';
    };
    if (p.dy > CLOSE_PX || (p.dy > 24 && p.v > CLOSE_PX_PER_MS)) {
      onClose();
      // Still here when what it holds could not be saved.
      setTimeout(back, STAYS_MS);
    } else back();
  };
  const head = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' || (e.target as Element).closest('button')) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pull.current = { y: e.clientY, t: e.timeStamp, dy: 0, v: 0 };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const p = pull.current;
      if (!p || !sheet.current) return;
      const dy = Math.max(0, e.clientY - p.y);
      const v = (dy - p.dy) / Math.max(1, e.timeStamp - p.t);
      pull.current = { ...p, t: e.timeStamp, dy, v };
      sheet.current.style.transition = 'none';
      sheet.current.style.transform = `translateY(${String(dy)}px)`;
    },
    onPointerUp: end,
    onPointerCancel: end,
  };
  return { sheet, head };
}

/** A bottom sheet. Back, the backdrop and a pull down close it; focus moves into it on open. */
export function Sheet({ title, onClose, children }: SheetProps) {
  const id = useId();
  const { sheet: ref, head } = usePullDown(onClose);
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>('[data-autofocus]');
    (first ?? ref.current)?.focus();
  }, [ref]);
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
        <div className="azu-sheet-head" {...head}>
          <h2 id={id}>{title}</h2>
          <button type="button" className="azu-icon-button" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
