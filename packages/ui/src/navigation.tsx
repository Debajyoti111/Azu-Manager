import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { CivilDate, EntityId } from '@azu/core';
import { backTaken, pushStep } from './back.js';
import { motionAllowed } from './effects.js';
import type { QuickAddDraft } from './sheets/QuickAddSheet.js';

export type Tab = 'today' | 'habits' | 'projects' | 'logs' | 'profile';

/** Things that open above a tab. The system back gesture closes the top one first (§11.2). */
export type Overlay =
  /** `added` is a task that was just put there; its row is lit. */
  | { readonly kind: 'inbox'; readonly added?: EntityId }
  /** `at` scrolls to the online sync section. */
  | { readonly kind: 'progress' }
  | { readonly kind: 'settings'; readonly at?: 'sync' | 'backup' }
  | { readonly kind: 'project'; readonly projectId: EntityId }
  | {
      readonly kind: 'quickAdd';
      readonly projectId?: EntityId;
      readonly milestoneId?: EntityId;
      readonly text?: string;
      /** The one thing the page is about; without it the sheet offers task and habit. */
      readonly make?: 'task' | 'habit';
      /** The day on screen, for a new task to start on. */
      readonly day?: CivilDate;
      /** One that was closed before it was added. */
      readonly draft?: QuickAddDraft;
    }
  | { readonly kind: 'editor'; readonly taskId: EntityId }
  | { readonly kind: 'newProject' }
  | { readonly kind: 'trash' }
  | { readonly kind: 'newLog'; readonly projectId?: EntityId; readonly diaries?: boolean }
  | { readonly kind: 'note'; readonly noteId?: EntityId; readonly projectId?: EntityId }
  /** `write` opens it on a new page for today. */
  | {
      readonly kind: 'diary';
      readonly diaryId: EntityId;
      readonly write?: boolean;
      readonly pageId?: EntityId;
    }
  | { readonly kind: 'diaryDetails'; readonly diaryId?: EntityId; readonly projectId?: EntityId }
  | { readonly kind: 'picture'; readonly fileId: EntityId }
  | {
      readonly kind: 'milestone';
      readonly projectId: EntityId;
      readonly milestoneId?: EntityId;
    }
  | {
      readonly kind: 'link';
      readonly projectId: EntityId;
      readonly linkId?: EntityId;
      /** The file that was too large to store. */
      readonly insteadOf?: string;
    }
  | { readonly kind: 'projectSettings'; readonly projectId: EntityId }
  | { readonly kind: 'search' }
  | { readonly kind: 'levels' }
  | { readonly kind: 'looks' }
  | { readonly kind: 'tip' }
  /** The first-time tour of Today. */
  | { readonly kind: 'tour' }
  /** What the levels above `from`, up to `to`, unlocked. `also` is what came with it. */
  | {
      readonly kind: 'unlock';
      readonly from: number;
      readonly to: number;
      readonly also?: readonly string[];
    };

/** An open overlay. The id keeps one overlay's state apart from the next in the same place. */
export interface OpenOverlay {
  readonly id: number;
  readonly overlay: Overlay;
}

interface Nav {
  readonly tab: Tab;
  readonly stack: readonly OpenOverlay[];
  /** The overlay that has just closed, still shown while it moves away. It takes no input. */
  readonly leaving: OpenOverlay | null;
  readonly setTab: (t: Tab) => void;
  readonly open: (o: Overlay) => void;
  /** Puts another overlay in the place of the top one, as one step of the back gesture. */
  readonly replace: (o: Overlay) => void;
  readonly close: () => void;
  /**
   * Asked before the top overlay goes away, whichever way it was closed. True keeps it open; the
   * asker then finishes its work and closes it itself.
   */
  readonly guardRef: RefObject<(() => boolean) | null>;
}

/** A little longer than the exit motion in azu.css, which ends on its last frame. */
const LEAVE_MS = 220;

const NavContext = createContext<Nav | null>(null);

/**
 * Each overlay is one browser-history entry, so Android's back gesture (which Tauri maps to
 * WebView history back) closes sheets, then screens; on a tab other than Today it returns to
 * Today; on Today the WebView has no history left and Android leaves the app.
 */
export function NavigationProvider({ children }: { children: ReactNode }) {
  const [tab, setTabState] = useState<Tab>('today');
  const [stack, setStack] = useState<readonly OpenOverlay[]>([]);
  const [leaving, setLeaving] = useState<OpenOverlay | null>(null);
  const depth = useRef(0);
  const guardRef = useRef<(() => boolean) | null>(null);
  const nextId = useRef(0);
  const top = useRef<OpenOverlay | undefined>(undefined);
  useEffect(() => {
    top.current = stack.at(-1);
  }, [stack]);
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => {
      setLeaving(null);
    }, LEAVE_MS);
    return () => {
      clearTimeout(t);
    };
  }, [leaving]);

  useEffect(() => {
    const onPop = () => {
      if (backTaken({ azu: depth.current > 0 ? depth.current : 'tab' })) return;
      if (depth.current > 0 && guardRef.current?.()) {
        window.history.pushState({ azu: depth.current }, '');
        return;
      }
      if (depth.current > 0) {
        depth.current--;
        if (top.current && motionAllowed()) setLeaving(top.current);
        setStack((s) => s.slice(0, -1));
      } else {
        setTabState('today');
      }
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
    };
  }, []);

  const open = useCallback((o: Overlay) => {
    depth.current++;
    pushStep({ azu: depth.current });
    const id = nextId.current++;
    setLeaving(null);
    setStack((s) => [...s, { id, overlay: o }]);
  }, []);

  const replace = useCallback((o: Overlay) => {
    const id = nextId.current++;
    setStack((s) => [...s.slice(0, -1), { id, overlay: o }]);
  }, []);

  const close = useCallback(() => {
    if (depth.current > 0) window.history.back();
  }, []);

  const setTab = useCallback(
    (t: Tab) => {
      // Leaving Today adds one entry so back returns to Today before leaving the app.
      if (t !== 'today' && tab === 'today' && depth.current === 0) pushStep({ azu: 'tab' });
      if (t === 'today' && tab !== 'today' && depth.current === 0) window.history.back();
      else setTabState(t);
    },
    [tab],
  );

  return (
    <NavContext.Provider value={{ tab, stack, leaving, setTab, open, replace, close, guardRef }}>
      {children}
    </NavContext.Provider>
  );
}

export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error('useNav outside NavigationProvider');
  return nav;
}
