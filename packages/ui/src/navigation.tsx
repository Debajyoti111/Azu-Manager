import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { EntityId } from '@azu/core';

export type Tab = 'today' | 'habits' | 'projects' | 'notes' | 'profile';

/** Things that open above a tab. The system back gesture closes the top one first (§11.2). */
export type Overlay =
  | { readonly kind: 'inbox' }
  | { readonly kind: 'progress' }
  | { readonly kind: 'project'; readonly projectId: EntityId }
  | {
      readonly kind: 'quickAdd';
      readonly projectId?: EntityId;
      readonly text?: string;
      readonly habit?: boolean;
    }
  | { readonly kind: 'editor'; readonly taskId: EntityId }
  | { readonly kind: 'newProject' }
  | { readonly kind: 'trash' }
  | { readonly kind: 'note'; readonly noteId?: EntityId }
  | { readonly kind: 'newMilestone'; readonly projectId: EntityId }
  | { readonly kind: 'search' };

interface Nav {
  readonly tab: Tab;
  readonly stack: readonly Overlay[];
  readonly setTab: (t: Tab) => void;
  readonly open: (o: Overlay) => void;
  readonly close: () => void;
}

const NavContext = createContext<Nav | null>(null);

/**
 * Each overlay is one browser-history entry, so Android's back gesture (which Tauri maps to
 * WebView history back) closes sheets, then screens; on a tab other than Today it returns to
 * Today; on Today the WebView has no history left and Android leaves the app.
 */
export function NavigationProvider({ children }: { children: ReactNode }) {
  const [tab, setTabState] = useState<Tab>('today');
  const [stack, setStack] = useState<readonly Overlay[]>([]);
  const depth = useRef(0);

  useEffect(() => {
    const onPop = () => {
      if (depth.current > 0) {
        depth.current--;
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
    window.history.pushState({ azu: depth.current }, '');
    setStack((s) => [...s, o]);
  }, []);

  const close = useCallback(() => {
    if (depth.current > 0) window.history.back();
  }, []);

  const setTab = useCallback(
    (t: Tab) => {
      // Leaving Today adds one entry so back returns to Today before leaving the app.
      if (t !== 'today' && tab === 'today' && depth.current === 0)
        window.history.pushState({ azu: 'tab' }, '');
      if (t === 'today' && tab !== 'today' && depth.current === 0) window.history.back();
      else setTabState(t);
    },
    [tab],
  );

  return (
    <NavContext.Provider value={{ tab, stack, setTab, open, close }}>
      {children}
    </NavContext.Provider>
  );
}

export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (!nav) throw new Error('useNav outside NavigationProvider');
  return nav;
}
