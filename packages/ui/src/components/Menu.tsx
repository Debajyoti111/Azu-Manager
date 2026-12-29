import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useBackCloses } from '../back.js';
import { Icon, type IconName } from './Icon.js';

const GAP = 8;

export interface MenuItem {
  readonly label: string;
  readonly icon: IconName;
  readonly danger?: boolean;
  readonly run: () => void;
}

/**
 * A button that opens a short list of actions. Back, Escape, a press elsewhere and scrolling close it.
 * The list is drawn on <body>, so cut corners and scrolling parts around the button never cut it.
 */
export function Menu({
  label,
  items,
  className = 'azu-icon-button',
  up = false,
  children = <Icon name="more" />,
}: {
  readonly label: string;
  readonly items: readonly MenuItem[];
  readonly className?: string;
  /** Opens upwards, for a button at the foot of the screen. */
  readonly up?: boolean;
  readonly children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useBackCloses(open, () => {
    setOpen(false);
  });
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    // A click, not the first touch: Android's edge swipe starts with a touch and then goes Back.
    const away = (e: MouseEvent) => {
      const at = e.target as Node;
      if (!list.current?.contains(at) && !button.current?.contains(at)) setOpen(false);
    };
    const close = () => {
      setOpen(false);
    };
    document.addEventListener('click', away);
    // Capture: scrolling parts do not bubble their scroll.
    document.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('click', away);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  useLayoutEffect(() => {
    const at = button.current?.getBoundingClientRect();
    const el = list.current;
    if (!open || !at || !el) return;
    const room = window.innerHeight - at.bottom - GAP * 2;
    const above = up || (el.offsetHeight > room && at.top > room);
    const top = above ? at.top - GAP - el.offsetHeight : at.bottom + GAP;
    el.style.top = `${String(Math.max(GAP, top))}px`;
    el.style.right = `${String(Math.max(GAP, window.innerWidth - at.right))}px`;
  }, [open, up]);
  return (
    <div
      className={`azu-actions-menu${open ? ' is-open' : ''}`}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === 'Escape') {
          // Handled here, so the app does not also close the screen underneath.
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
          return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const all = [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        const at = all.indexOf(document.activeElement as HTMLElement);
        all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {children}
      </button>
      {open &&
        createPortal(
          <>
            <div className="azu-scrim" aria-hidden="true" />
            <div ref={list} className="azu-menu azu-menu-loose" role="menu" aria-label={label}>
              {items.map((i) => (
                <button
                  key={i.label}
                  type="button"
                  role="menuitem"
                  className={`azu-menu-item${i.danger ? ' azu-danger' : ''}`}
                  onClick={() => {
                    setOpen(false);
                    i.run();
                  }}
                >
                  <Icon name={i.icon} />
                  {i.label}
                </button>
              ))}
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}
