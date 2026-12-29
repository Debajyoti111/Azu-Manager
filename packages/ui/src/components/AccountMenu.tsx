import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AccountProfile } from '../api.js';
import { useBackCloses } from '../back.js';
import { useApp } from '../context.js';
import { useNav } from '../navigation.js';
import { Avatar } from './Avatar.js';
import { Icon } from './Icon.js';

/**
 * The profile button's menu: who is signed in, the other accounts on this device, and
 * Settings. Choosing another account restarts into it (§10.2: one open database at a time).
 */
export function AccountMenu({
  label,
  className,
  current = false,
  placement,
  onProfile,
  children,
}: {
  /** The button's accessible name. */
  readonly label: string;
  readonly className: string;
  /** Marks the button as the current page (the sidebar, while Settings is open). */
  readonly current?: boolean;
  /** Up from the sidebar's foot, down from the header. */
  readonly placement: 'up' | 'down';
  readonly onProfile: () => void;
  readonly children: ReactNode;
}) {
  const { api } = useApp();
  const nav = useNav();
  const me = api.profile();
  const [open, setOpen] = useState(false);
  const [others, setOthers] = useState<readonly AccountProfile[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useBackCloses(open, () => {
    setOpen(false);
  });

  useEffect(() => {
    if (!open) return;
    let live = true;
    api.accounts?.state().then(
      (s) => {
        if (live) setOthers(s.accounts.filter((a) => a.id !== me.id));
      },
      () => undefined,
    );
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    // A click, not the first touch: Android's edge swipe starts with a touch and then goes Back.
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('click', away);
    return () => {
      live = false;
      document.removeEventListener('click', away);
    };
  }, [api, me.id, open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const choose = (run: () => void) => () => {
    setOpen(false);
    run();
  };

  return (
    <div
      ref={root}
      data-tour="me"
      className={`azu-menu-anchor is-${placement}`}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === 'Escape') {
          // Handled here, so the app does not also close the screen underneath.
          e.preventDefault();
          e.stopPropagation();
          close();
          return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        const at = items.indexOf(document.activeElement as HTMLElement);
        const step = e.key === 'ArrowDown' ? 1 : -1;
        items[(at + step + items.length) % items.length]?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={label}
        aria-current={current ? 'page' : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {children}
      </button>
      {open && (
        <div
          className="azu-scrim"
          aria-hidden="true"
          onClick={() => {
            setOpen(false);
          }}
        />
      )}
      {open && (
        <div className="azu-menu" role="menu" aria-label="Accounts">
          <div className="azu-menu-me">
            <Avatar pref={me.avatar} size="md" />
            <span className="azu-account-names">
              <strong>{me.nickname}</strong>
              <span className="azu-muted">@{me.username}</span>
            </span>
          </div>
          {others.length > 0 && <p className="azu-menu-label">Other profiles on this device</p>}
          {others.map((a) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              className="azu-menu-item"
              onClick={choose(() => {
                api.accounts?.switchAccount(a.id);
              })}
            >
              <Avatar pref={a.avatar} size="sm" />
              <span className="azu-account-names">
                <span>{a.nickname}</span>
                <span className="azu-muted">@{a.username}</span>
              </span>
              {a.hasPassword && <span className="azu-sr">needs a password</span>}
            </button>
          ))}
          {api.accounts && (
            <button
              type="button"
              role="menuitem"
              className="azu-menu-item"
              onClick={choose(() => {
                api.accounts?.switchAccount();
              })}
            >
              <span className="azu-menu-icon" aria-hidden="true">
                +
              </span>
              Add account
            </button>
          )}
          <hr className="azu-menu-rule" />
          <button
            type="button"
            role="menuitem"
            className="azu-menu-item"
            onClick={choose(onProfile)}
          >
            <span className="azu-menu-icon" aria-hidden="true">
              <Icon name="profile" />
            </span>
            Profile and activity
          </button>
          <button
            type="button"
            role="menuitem"
            className="azu-menu-item"
            onClick={choose(() => {
              nav.open({ kind: 'levels' });
            })}
          >
            <span className="azu-menu-icon" aria-hidden="true">
              <Icon name="star" />
            </span>
            Levels and rewards
          </button>
          <button
            type="button"
            role="menuitem"
            className="azu-menu-item"
            onClick={choose(() => {
              nav.open({ kind: 'looks' });
            })}
          >
            <span className="azu-menu-icon" aria-hidden="true">
              <Icon name="picture" />
            </span>
            Avatars and frames
          </button>
          <button
            type="button"
            role="menuitem"
            className="azu-menu-item"
            onClick={choose(() => {
              nav.open({ kind: 'trash' });
            })}
          >
            <span className="azu-menu-icon" aria-hidden="true">
              <Icon name="trash" />
            </span>
            Trash
          </button>
          <button
            type="button"
            role="menuitem"
            className="azu-menu-item"
            onClick={choose(() => {
              nav.open({ kind: 'settings' });
            })}
          >
            <svg
              className="azu-menu-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
            </svg>
            Settings
          </button>
        </div>
      )}
    </div>
  );
}
