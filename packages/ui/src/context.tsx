import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AzuApi } from './api.js';

interface AppContextValue {
  readonly api: AzuApi;
  /** Bumped after every successful write so every visible screen reloads. */
  readonly version: number;
  readonly refresh: () => void;
  /** Wall clock for display only (banners); domain time comes from core's ClockPort. */
  readonly now: () => number;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({
  api,
  now,
  children,
}: {
  api: AzuApi;
  now: () => number;
  children: ReactNode;
}) {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);
  return (
    <AppContext.Provider value={{ api, version, refresh, now }}>{children}</AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}

export type Loaded<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly data: T }
  | { readonly state: 'error'; readonly error: string };

/**
 * Loads data and reloads it after every write. `key` names the query's inputs; a stale
 * response (from before the latest key or write) is dropped.
 */
export function useData<T>(load: (api: AzuApi) => Promise<T>, key: string): Loaded<T> {
  const { api, version } = useApp();
  const [result, setResult] = useState<Loaded<T>>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    load(api).then(
      (data) => {
        if (live) setResult({ state: 'ready', data });
      },
      (e: unknown) => {
        if (live) setResult({ state: 'error', error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      live = false;
    };
    // `load` is usually an inline arrow; `key` stands for its inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, version, key]);
  return result;
}
