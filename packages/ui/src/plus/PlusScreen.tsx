import { useEffect, useState, type SyntheticEvent } from 'react';
import { FREE_LIMITS, PLUS_LIMITS, type PlusState } from '@azu/core';
import type { AccountResult, PlusApi, PlusOffer, PlusPlan, PlusView } from '../api.js';
import { Celebration, type Reward } from '../components/Celebration.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Loading, Screen } from '../components/Screen.js';
import { useApp } from '../context.js';
import { fileSize } from '../dates.js';
import { useNav } from '../navigation.js';
import { PlusRoad } from './PlusRoad.js';
import { usePlus } from './use-plus.js';

const SITE = 'https://debajyoti111.github.io/Questline';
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

const PLAN_NAMES: Record<PlusPlan, string> = {
  quarterly: '3 months',
  lifetime: 'Lifetime',
  monthly: 'Monthly',
};
const ORDER: readonly PlusPlan[] = ['quarterly', 'lifetime', 'monthly'];

const money = (micros: number, currency: string): string =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(micros / 1_000_000);

export const dayText = (utc: number): string =>
  new Date(utc).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

function planText(o: PlusOffer): string {
  if (o.plan === 'lifetime') return 'Pay once, yours for good';
  if (o.plan === 'monthly') return o.renews ? 'Renews every month' : 'One month, paid once';
  return `${money(o.micros / 3, o.currency)} a month`;
}

/** What 3 months save against paying monthly, in whole percent; null when they save nothing. */
export function saving(offers: readonly PlusOffer[]): number | null {
  const month = offers.find((o) => o.plan === 'monthly');
  const quarter = offers.find((o) => o.plan === 'quarterly');
  if (!month || quarter?.currency !== month.currency) return null;
  const share = Math.floor((1 - quarter.micros / (3 * month.micros)) * 100);
  return share > 0 ? share : null;
}

/** Said beside the button, before anyone pays. */
function terms(o: PlusOffer): string {
  if (o.plan === 'lifetime') return 'One payment. No subscription.';
  const every = o.plan === 'monthly' ? 'month' : '3 months';
  return o.renews
    ? `${o.price} every ${every} until you cancel. Cancel any time in Google Play.`
    : `One payment for ${o.plan === 'monthly' ? 'one month' : every}. It does not renew.`;
}

/** Questline Plus: what it adds and the plans, or, for someone who has it, their plan. */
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
          Trying it out. These are example prices, and nothing is charged.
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
      {member && <Mine plus={plus} state={state} />}
      {!(member && state.lifetime) && (
        <Plans plus={plus} member={member} onMessage={setMessage} onBought={thank} />
      )}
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
      return state.lifetime
        ? 'You have Plus for life. Thank you for backing Questline.'
        : 'You have Plus. Thank you for backing Questline.';
    case 'grace':
      return `Your plan has ended. Everything keeps working until ${dayText(state.untilUtc)}. After that online sync pauses, and nothing is deleted.`;
    case 'free':
      return state.lapsed
        ? 'Your plan has ended. All your projects and notes are still here, and you can go on editing them.'
        : 'Questline stays free for everyday use. Plus is for bigger plans and more devices.';
  }
}

function Mine({
  plus,
  state,
}: {
  readonly plus: PlusApi;
  readonly state: Extract<PlusState, { kind: 'plus' }>;
}) {
  const [error, setError] = useState<string | null>(null);
  const { lifetime, subscription } = state;
  if (!subscription) return null;
  const twice = lifetime && subscription.renews;
  return (
    <div className={twice ? 'azu-callout' : 'azu-plus-mine'} role={twice ? 'note' : undefined}>
      <p>
        {twice
          ? 'Your earlier plan still renews. You no longer need it, so cancel it in Google Play.'
          : subscription.renews
            ? 'Your plan renews by itself.'
            : 'Your plan is cancelled. Plus stays on until the time you paid for runs out.'}
      </p>
      <button
        type="button"
        className="azu-outline-button"
        onClick={() => {
          void plus.manage().then((r) => {
            setError(r.ok ? null : r.message);
          });
        }}
      >
        Manage in Google Play
      </button>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function Plans({
  plus,
  member,
  onMessage,
  onBought,
}: {
  readonly plus: PlusApi;
  /** Has a subscription: only lifetime is still of use. */
  readonly member: boolean;
  readonly onMessage: (text: string | null) => void;
  readonly onBought: (text: string) => void;
}) {
  const [offers, setOffers] = useState<readonly PlusOffer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [picked, setPicked] = useState<PlusPlan>('quarterly');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void plus.offers().then((r) => {
      if (!live) return;
      setOffers(r.ok ? r.value : null);
      setError(
        r.ok && r.value.length > 0
          ? null
          : r.ok
            ? 'Google Play is not showing any plans right now. Try again later.'
            : r.message,
      );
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
  if (!offers) return <Loading />;
  const shown = ORDER.flatMap((plan) => offers.filter((o) => o.plan === plan)).filter(
    (o) => !member || o.plan === 'lifetime',
  );
  const chosen = shown.find((o) => o.plan === picked) ?? shown[0];
  if (!chosen) return null;
  const save = saving(offers);
  const buy = async () => {
    setBusy(true);
    onMessage(null);
    const r = await plus.buy(chosen.plan);
    setBusy(false);
    if (!r.ok) onMessage(r.message);
    else if (r.value === 'cancelled') onMessage(null);
    else if (plus.view().state.kind === 'plus')
      onBought(
        chosen.plan === 'lifetime' ? 'Yours for good. Go far.' : 'The road is open. Go far.',
      );
    else if (!plus.view().pending)
      onMessage('Google Play has your order. Plus turns on as soon as it is confirmed.');
  };
  return (
    <div className="azu-plus-buy">
      <div className="azu-plus-plans" role="radiogroup" aria-label="Plan">
        {shown.map((o) => (
          <label
            key={o.plan}
            className={`azu-plus-plan${o === chosen ? ' is-picked' : ''}`}
            data-plan={o.plan}
          >
            <input
              type="radio"
              className="azu-sr"
              name="azu-plus-plan"
              checked={o === chosen}
              disabled={busy}
              onChange={() => {
                setPicked(o.plan);
              }}
            />
            <span className="azu-plus-pick" aria-hidden="true" />
            <span className="azu-plus-plan-name">
              <strong>
                {PLAN_NAMES[o.plan]}
                {o.plan === 'quarterly' && save !== null && (
                  <span className="azu-plus-save">Save {save}%</span>
                )}
              </strong>
              <span className="azu-muted">{planText(o)}</span>
            </span>
            <span className="azu-plus-price">{o.price}</span>
          </label>
        ))}
      </div>
      <button
        type="button"
        className="azu-button azu-plus-go"
        disabled={busy}
        onClick={() => void buy()}
      >
        {busy
          ? 'Waiting for Google Play…'
          : member
            ? `Switch to lifetime for ${chosen.price}`
            : `Get Plus for ${chosen.price}`}
      </button>
      <p className="azu-plus-terms">{terms(chosen)}</p>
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
