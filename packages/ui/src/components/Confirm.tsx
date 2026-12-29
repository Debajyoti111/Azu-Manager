import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useBackCloses } from '../back.js';
import { Icon, type IconName } from './Icon.js';

interface ConfirmRequest {
  readonly title: string;
  readonly message?: string;
  /** Names the action, e.g. "Delete"; never a bare "OK". */
  readonly confirmLabel: string;
  readonly icon?: IconName;
  /** What the question is about, one per line. */
  readonly items?: readonly string[];
  /** Says what stays as it is; "Cancel" when left out. */
  readonly cancelLabel?: string;
  /** The answer destroys nothing, so its button is not red. */
  readonly harmless?: boolean;
}

type Confirm = (request: ConfirmRequest) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/** One question at a time, above every sheet. Cancel is the default (focused) answer. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<
    (ConfirmRequest & { readonly resolve: (ok: boolean) => void }) | null
  >(null);
  const confirm = useCallback<Confirm>(
    (request) =>
      new Promise((resolve) => {
        setOpen({ ...request, resolve });
      }),
    [],
  );
  const answer = (ok: boolean) => {
    open?.resolve(ok);
    setOpen(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {open && <ConfirmDialog request={open} onAnswer={answer} />}
    </ConfirmContext.Provider>
  );
}

function ConfirmDialog({
  request,
  onAnswer,
}: {
  readonly request: ConfirmRequest;
  readonly onAnswer: (ok: boolean) => void;
}) {
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useBackCloses(true, () => {
    onAnswer(false);
  });
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  return (
    <div className="azu-confirm-layer">
      <button
        type="button"
        className="azu-backdrop"
        aria-label="Cancel"
        tabIndex={-1}
        onClick={() => {
          onAnswer(false);
        }}
      />
      <div
        className={`azu-confirm${request.harmless ? ' is-harmless' : ''}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        aria-describedby={request.message ? `${id}-m` : undefined}
        onKeyDown={(e) => {
          // Handled here first, so the shell's Escape does not also close the sheet below.
          if (e.key === 'Escape') {
            e.preventDefault();
            onAnswer(false);
          }
        }}
      >
        <h2 id={`${id}-t`}>{request.title}</h2>
        {request.message && (
          <p id={`${id}-m`} className="azu-muted">
            {request.message}
          </p>
        )}
        {request.items && (
          <ul className="azu-confirm-items">
            {request.items.map((text, i) => (
              <li key={i}>
                <span className="azu-check-mark" aria-hidden="true" />
                <span>{text}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="azu-actions">
          <button
            ref={cancel}
            type="button"
            className="azu-text-button"
            onClick={() => {
              onAnswer(false);
            }}
          >
            {request.cancelLabel ?? 'Cancel'}
          </button>
          <button
            type="button"
            className={request.harmless ? 'azu-button' : 'azu-button azu-button-danger'}
            onClick={() => {
              onAnswer(true);
            }}
          >
            {request.icon && <Icon name={request.icon} />}
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error('useConfirm outside ConfirmProvider');
  return confirm;
}
