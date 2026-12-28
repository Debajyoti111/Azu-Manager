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
  /** Another thing to do about it, such as showing where the task went. */
  readonly action?: { readonly label: string; readonly run: () => void };
}

const ToastContext = createContext<((t: Toast) => void) | null>(null);

const SHOW_MS = 6000;

/** One toast at a time; a new one replaces the old (its Undo window ends). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const slot = useRef<HTMLDivElement>(null);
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
  // The next tap anywhere else means it was read, so it never covers what comes after.
  useEffect(() => {
    if (!toast) return;
    const onClick = (e: MouseEvent) => {
      if (!slot.current?.contains(e.target as Node)) setToast(null);
    };
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('click', onClick, true);
    };
  }, [toast]);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="azu-toast-slot" ref={slot} role="status" aria-live="polite">
        {toast && (
          <div className="azu-toast">
            <span>{toast.message}</span>
            {toast.action && (
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  toast.action?.run();
                  setToast(null);
                }}
              >
                {toast.action.label}
              </button>
            )}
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
