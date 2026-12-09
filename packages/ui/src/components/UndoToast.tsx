import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface Toast {
  readonly message: string;
  readonly undo?: () => void;
}

const ToastContext = createContext<((t: Toast) => void) | null>(null);

const SHOW_MS = 6000;

/** One toast at a time; a new one replaces the old (its Undo window ends). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = useCallback((t: Toast) => {
    clearTimeout(timer.current);
    setToast(t);
    timer.current = setTimeout(() => {
      setToast(null);
    }, SHOW_MS);
  }, []);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="azu-toast-slot" role="status" aria-live="polite">
        {toast && (
          <div className="azu-toast">
            <span>{toast.message}</span>
            {toast.undo && (
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  toast.undo?.();
                  setToast(null);
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): (t: Toast) => void {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast outside ToastProvider');
  return show;
}
