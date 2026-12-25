import { useEffect, useState, type SyntheticEvent } from 'react';
import { FREE_LIMITS, PLUS_LIMITS, type PlusState } from '@azu/core';
import type { AccountResult, PlusApi, PlusView } from '../api.js';
import { Celebration, type Reward } from '../components/Celebration.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Loading, Screen } from '../components/Screen.js';
import { useApp } from '../context.js';
import { fileSize } from '../dates.js';
import { useNav } from '../navigation.js';
import { SITE } from '../site.js';
import { PlusRoad } from './PlusRoad.js';
import { usePlus } from './use-plus.js';

const REWARD_MS = 2600;

/** What Plus adds in the app that sells it. AI assistants are left out: they need Windows. */
const PERKS: readonly { icon: IconName; title: string; text: string }[] = [
  {
    icon: 'projects',
    title: 'Projects without a limit',
    text: `The free version holds ${String(FREE_LIMITS.projects)}.`,
  },
  {
    icon: 'repeat',
    title: 'Online sync',
    text: 'Encrypted, through your own Google Drive, Supabase or Firebase.',
  },
  {
    icon: 'book',
    title: 'As many diaries as you like',
    text: 'The free version has one.',
  },
  {
    icon: 'pen',
    title: 'Handwriting into text',
    text: 'Write with a pen or finger; Questline types it for you.',
  },
  {
    icon: 'tune',
    title: 'Every style',
    text: 'Calm, rounded Minimal as well as Neon.',
  },
  {
    icon: 'today',
    title: 'Your whole year',
    text: `Activity for a year, your longest run and best day. The free version shows ${String(FREE_LIMITS.historyDays / 7)} weeks.`,
  },
  {
    icon: 'file',
    title: 'More room for files',
    text: `${fileSize(PLUS_LIMITS.fileBytes)} of files and pictures. The free version holds ${fileSize(FREE_LIMITS.fileBytes)}.`,
  },
];

export const dayText = (utc: number): string =>
  new Date(utc).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

/** Questline Plus: what it adds and what it costs, or thanks for someone who has it. */
export function PlusScreen() {
  const nav = useNav();
  const { plus } = useApp().api;
  const view = usePlus();
  return (
    <Screen title="Questline Plus" onBack={nav.close}>
      {plus && view ? <Plus plus={plus} view={view} /> : <p>Everything is free for now.</p>}
    </Screen>
  );
}

function Plus({ plus, view }: { readonly plus: PlusApi; readonly view: PlusView }) {
  const { refresh } = useApp();
  const [message, setMessage] = useState<string | null>(null);
  const [reward, setReward] = useState<Reward | null>(null);
  useEffect(() => {
    if (!reward) return;
    const t = setTimeout(() => {
      setReward(null);
    }, REWARD_MS);
    return () => {
      clearTimeout(t);
    };
  }, [reward]);
  const { state } = view;
  const member = state.kind === 'plus';
  const thank = (text: string) => {
    refresh();
    setReward({ kind: 'plus', title: 'Welcome to Plus', text, level: 0 });
  };
  return (
    <div className="azu-plus">
      <PlusRoad open={member} />
      <div className="azu-plus-head">
        <h2>{member ? 'The road is open' : 'Go as far as you like'}</h2>
        <p className="azu-muted">{lead(state)}</p>
      </div>
      {view.pretend && (
        <p className="azu-callout" role="note">
          Trying it out. This is an example price, and nothing is charged.
        </p>
      )}
      {view.pending && (
        <p className="azu-callout" role="status">
          Your payment is still on its way. Plus turns on by itself when it arrives.
        </p>
      )}
      <ul className={`azu-plus-perks${member ? ' is-mine' : ''}`}>
        {PERKS.map((p) => (
          <li key={p.title}>
            <span className="azu-plus-perk-icon">
              <Icon name={p.icon} />
            </span>
            <span>
              <strong>{p.title}</strong>
              <span className="azu-muted">{p.text}</span>
            </span>
          </li>
        ))}
      </ul>
      {!member && <Buy plus={plus} onMessage={setMessage} onBought={thank} />}
      {message && (
        <p className="azu-plus-message" role="status">
          {message}
        </p>
      )}
      <Extras plus={plus} member={member} onMessage={setMessage} />
      <Celebration reward={reward} />
    </div>
  );
}

function lead(state: PlusState): string {
  switch (state.kind) {
    case 'plus':
      return 'You have Plus for life. Thank you for backing Questline.';
    case 'grace':
      return `Google Play no longer shows your purchase, for example after a refund. Everything keeps working until ${dayText(state.untilUtc)}. After that online sync pauses, and nothing is deleted.`;
    case 'free':
      return state.lapsed
        ? 'Google Play no longer shows your purchase. All your projects and notes are still here, and you can go on editing them.'
        : 'Questline stays free for everyday use. Plus is for bigger plans and more devices.';
  }
}

function Buy({
  plus,
  onMessage,
  onBought,
}: {
  readonly plus: PlusApi;
  readonly onMessage: (text: string | null) => void;
  readonly onBought: (text: string) => void;
}) {
  const [price, setPrice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void plus.price().then((r) => {
      if (!live) return;
      setPrice(r.ok ? r.value : null);
      setError(r.ok ? null : r.message);
    });
    return () => {
      live = false;
    };
  }, [plus, tries]);

  if (error)
    return (
      <div className="azu-form">
        <p className="azu-error" role="alert">
          {error}
        </p>
        <button
          type="button"
          className="azu-outline-button"
          onClick={() => {
            setError(null);
            setTries(tries + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (price === null) return <Loading />;
  const buy = async () => {
    setBusy(true);
    onMessage(null);
    const r = await plus.buy();
    setBusy(false);
    if (!r.ok) onMessage(r.message);
    else if (r.value === 'cancelled') onMessage(null);
    else if (plus.view().state.kind === 'plus') onBought('Yours for good. Go far.');
    else if (!plus.view().pending)
      onMessage('Google Play has your order. Plus turns on as soon as it is confirmed.');
  };
  return (
    <div className="azu-plus-buy">
      <p className="azu-plus-offer">
        <span className="azu-plus-price">{price}</span>
        <span>Pay once, yours for life</span>
      </p>
      <button
        type="button"
        className="azu-button azu-plus-go"
        disabled={busy}
        onClick={() => void buy()}
      >
        {busy ? 'Waiting for Google Play…' : `Get Plus for ${price}`}
      </button>
      <p className="azu-plus-terms">One payment. No subscription.</p>
    </div>
  );
}

/** Restore, gift codes and the legal pages. */
function Extras({
  plus,
  member,
  onMessage,
}: {
  readonly plus: PlusApi;
  readonly member: boolean;
  readonly onMessage: (text: string | null) => void;
}) {
  const { api, refresh } = useApp();
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState('');
  const say = (r: AccountResult) => {
    onMessage(r.ok ? null : r.message);
  };
  const restore = () => {
    onMessage('Asking Google Play…');
    void plus.restore().then((r) => {
      refresh();
      onMessage(
        !r.ok
          ? r.message
          : r.value
            ? 'Plus is on.'
            : 'Google Play has no Plus for the account on this device. Use the Google account you bought it with.',
      );
    });
  };
  const redeem = (e: SyntheticEvent) => {
    e.preventDefault();
    void plus.redeem(code.trim()).then((r) => {
      setAsking(false);
      say(r);
    });
  };
  const page = (name: string) => () => {
    void api.openLink(`${SITE}/${name}.html`).then(say);
  };
  return (
    <div className="azu-plus-extras">
      {asking && (
        <form className="azu-inline" onSubmit={redeem}>
          <label className="azu-field azu-grow">
            <span>Gift code</span>
            <input
              className="azu-input azu-mono"
              autoFocus
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={64}
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
              }}
            />
          </label>
          <button type="submit" className="azu-outline-button" disabled={code.trim() === ''}>
            Use in Google Play
          </button>
        </form>
      )}
      <div className="azu-plus-links">
        <button type="button" className="azu-text-button" onClick={restore}>
          Restore purchases
        </button>
        {!asking && !member && (
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              setAsking(true);
            }}
          >
            Use a gift code
          </button>
        )}
        <button type="button" className="azu-text-button" onClick={page('terms')}>
          Terms
        </button>
        <button type="button" className="azu-text-button" onClick={page('privacy')}>
          Privacy
        </button>
      </div>
    </div>
  );
}
