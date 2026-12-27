import { useEffect, useState } from 'react';
import type { Tip } from '../api.js';
import { Icon } from '../components/Icon.js';
import { Sheet } from '../components/Sheet.js';
import { useApp } from '../context.js';
import { useNav } from '../navigation.js';
import { SITE } from '../site.js';

const ASK = 'If you are enjoying the app, please consider feeding my AI tokens.';

/**
 * Whether a tip can be given here and now, and what the store sells. False while the store is out
 * of reach or has none on sale: a button that cannot work is worse than none.
 */
function useSale(): { readonly open: boolean; readonly tips: readonly Tip[] } {
  const way = useApp().api.tips?.way;
  const [tips, setTips] = useState<readonly Tip[]>([]);
  useEffect(() => {
    if (way?.kind !== 'store') return;
    let live = true;
    void way.list().then((r) => {
      if (live && r.ok) setTips(r.value);
    });
    return () => {
      live = false;
    };
  }, [way]);
  return { open: way?.kind === 'page' || tips.length > 0, tips };
}

/** The way to the tip sheet: in the head of each tab on a phone, in the sidebar on wide screens. */
export function TipButton({ place }: { readonly place: 'head' | 'sidebar' }) {
  const nav = useNav();
  const { open } = useSale();
  if (!open) return null;
  return (
    <button
      type="button"
      className={place === 'head' ? 'azu-tip-button' : 'azu-tab azu-tip-tab'}
      aria-haspopup="dialog"
      aria-label="Leave a tip"
      title="Leave a tip"
      onClick={() => {
        nav.open({ kind: 'tip' });
      }}
    >
      <Icon name="heart" />
      Tip
    </button>
  );
}

/** On Profile, under the level. */
export function TipCard() {
  const nav = useNav();
  const { open } = useSale();
  if (!open) return null;
  return (
    <section className="azu-tip-card" aria-labelledby="azu-tip-card">
      <Icon name="heart" />
      <div>
        <h2 id="azu-tip-card">Feed my AI tokens</h2>
        <p className="azu-muted">Questline is free, with everything in it. Tips keep it going.</p>
      </div>
      <button
        type="button"
        className="azu-outline-button"
        onClick={() => {
          nav.open({ kind: 'tip' });
        }}
      >
        Leave a tip
      </button>
    </section>
  );
}

/**
 * The gentle reminder on Today. Whether it is due is looked at only as Today opens, or as the app
 * comes back to the front, so it never appears in the middle of something.
 */
export function TipReminder() {
  const { tips } = useApp().api;
  const nav = useNav();
  const { open } = useSale();
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (!tips || !open) return;
    const look = () => {
      if (document.visibilityState === 'visible') setDue(tips.reminder());
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
    };
  }, [tips, open]);
  if (!tips || !due) return null;
  const close = () => {
    tips.dismissReminder();
    setDue(false);
  };
  return (
    <section className="azu-tip-reminder" aria-label="Leave a tip">
      <Icon name="heart" />
      <p>{ASK}</p>
      <button type="button" className="azu-icon-button" aria-label="Dismiss" onClick={close}>
        <Icon name="close" />
      </button>
      <div className="azu-inline">
        <button
          type="button"
          className="azu-button"
          onClick={() => {
            close();
            nav.open({ kind: 'tip' });
          }}
        >
          Leave a tip
        </button>
        <button
          type="button"
          className="azu-text-button"
          onClick={() => {
            tips.tipped();
            setDue(false);
          }}
        >
          I already did
        </button>
      </div>
    </section>
  );
}

export function TipSheet({ onClose }: { readonly onClose: () => void }) {
  const { api } = useApp();
  const sale = useSale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thanks, setThanks] = useState<string | null>(null);
  const way = api.tips?.way;
  const give = (id: string) => {
    if (way?.kind !== 'store') return;
    setBusy(true);
    setError(null);
    setThanks(null);
    void way.give(id).then((r) => {
      setBusy(false);
      if (!r.ok) setError(r.message);
      else if (r.value === 'given') setThanks('Thank you! The tokens are fed.');
      else if (r.value === 'pending')
        setThanks('Thank you! Google Play is still waiting for the payment.');
    });
  };
  const openPage = () => {
    setError(null);
    void api.openLink(`${SITE}/#tip`).then((r) => {
      if (!r.ok) setError(r.message);
    });
  };
  return (
    <Sheet title="Enjoying Questline?" onClose={onClose}>
      <div className="azu-tip-sheet">
        <span className="azu-tip-heart" aria-hidden="true">
          <Icon name="heart" />
        </span>
        <p>{ASK} They worked hard on it, and they are always hungry.</p>
        {way?.kind === 'store' ? (
          <div className="azu-tip-amounts">
            {sale.tips.map((t) => (
              <button
                key={t.id}
                type="button"
                className="azu-button"
                aria-label={`Tip ${t.price}`}
                disabled={busy}
                onClick={() => {
                  give(t.id);
                }}
              >
                {t.price}
              </button>
            ))}
          </div>
        ) : (
          <>
            <button type="button" className="azu-button" onClick={openPage}>
              Leave a tip
            </button>
            <p className="azu-muted">Opens the Questline website, where you choose the amount.</p>
          </>
        )}
        <p role="status">{thanks}</p>
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <p className="azu-muted">
          Everything in the app is free either way. A tip is a thank you and unlocks nothing.
        </p>
      </div>
    </Sheet>
  );
}
