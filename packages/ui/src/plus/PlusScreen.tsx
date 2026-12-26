import { useEffect, useState, type SyntheticEvent } from 'react';
import {
  atLevel,
  AVATARS,
  FRAMES,
  FREE_LIMITS,
  PLUS_DISCOUNT,
  PLUS_LIMITS,
  REWARD_LEVELS,
} from '@azu/core';
import type { AccountResult, PlusApi, PlusPrice, PlusView } from '../api.js';
import { Avatar } from '../components/Avatar.js';
import { Celebration, type Reward } from '../components/Celebration.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Loading, Screen } from '../components/Screen.js';
import { useApp, useData } from '../context.js';
import { fileSize } from '../dates.js';
import { useNav } from '../navigation.js';
import { SITE } from '../site.js';
import { PlusLink } from './PlusLink.js';
import { PlusRoad } from './PlusRoad.js';
import { usePlus } from './use-plus.js';

const REWARD_MS = 2600;

const LEVELED = atLevel(FREE_LIMITS, REWARD_LEVELS[2]);
const PLUS_AVATARS = AVATARS.filter((a) => a.level === null);
const PLUS_FRAMES = FRAMES.filter((f) => f.level === null);

/** What Plus adds, and what the free version has in its place. */
const PERKS: readonly {
  icon: IconName;
  title: string;
  text: string;
  free?: string;
  /** Left out where it is free. */
  limit?: 'cloudSync';
  /** Left out on the phone, where it does not work. */
  windows?: boolean;
}[] = [
  {
    icon: 'projects',
    title: 'Projects without a limit',
    text: 'Start as many as you like.',
    free: `The free version starts with ${String(FREE_LIMITS.projects)} and grows to ${String(LEVELED.projects)} with your level.`,
  },
  {
    icon: 'book',
    title: 'As many diaries as you like',
    text: 'One for every part of your life.',
    free: `The free version starts with ${String(FREE_LIMITS.diaries)} and grows to ${String(LEVELED.diaries)}.`,
  },
  {
    icon: 'star',
    title: 'Every avatar and frame, at once',
    text: `All ${String(AVATARS.length)} avatars and ${String(FRAMES.length)} frames, at any level.`,
  },
  {
    icon: 'picture',
    title: 'Your own picture',
    text: 'Upload a photo and put any frame around it.',
  },
  {
    icon: 'profile',
    title: 'Several profiles',
    text: 'For family, or to keep work and home apart.',
    free: 'The free version has one.',
  },
  {
    icon: 'repeat',
    title: 'Online sync',
    text: 'Encrypted, through your own Google Drive, Supabase or Firebase.',
    limit: 'cloudSync',
  },
  {
    icon: 'link',
    title: 'AI assistants',
    text: 'Let an assistant such as Claude work with your tasks and notes.',
    windows: true,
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
    text: 'Activity for a year, your longest run and best day.',
    free: `The free version shows ${String(FREE_LIMITS.historyDays / 7)} weeks.`,
  },
  {
    icon: 'file',
    title: 'More room for files',
    text: `${fileSize(PLUS_LIMITS.fileBytes)} of files and pictures.`,
    free: `The free version holds ${fileSize(FREE_LIMITS.fileBytes)}.`,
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
      {plus && view ? <Plus plus={plus} view={view} /> : <p>Everything is free in this version.</p>}
    </Screen>
  );
}

function Plus({ plus, view }: { readonly plus: PlusApi; readonly view: PlusView }) {
  const { refresh } = useApp();
  const nav = useNav();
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
        <p className="azu-muted">{lead(view)}</p>
      </div>
      {view.pretend && (
        <p className="azu-callout" role="note">
          {view.fromPhone
            ? 'Trying it out. Without the preview, everything in this app is free.'
            : 'Trying it out. This is an example price, and nothing is charged.'}
        </p>
      )}
      {view.pending && (
        <p className="azu-callout" role="status">
          Your payment is still on its way. Plus turns on by itself when it arrives.
        </p>
      )}
      <PlusLink plus={plus} view={view} />
      <section className="azu-plus-looks" aria-labelledby="azu-plus-looks">
        <h3 id="azu-plus-looks">
          {String(PLUS_AVATARS.length)} animated avatars and {String(PLUS_FRAMES.length)} animated
          frames that only Plus has
        </h3>
        <ul>
          {PLUS_AVATARS.map((a, i) => {
            const f = PLUS_FRAMES[i % PLUS_FRAMES.length];
            return (
              <li key={a.id}>
                <Avatar pref={{ kind: 'preset', id: a.id, ...(f ? { frame: f.id } : {}) }} />
                <span>{a.name}</span>
              </li>
            );
          })}
        </ul>
        {member && (
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              nav.open({ kind: 'looks' });
            }}
          >
            Choose yours
          </button>
        )}
      </section>
      <ul className={`azu-plus-perks${member ? ' is-mine' : ''}`}>
        {PERKS.filter(
          (p) => (!p.windows || view.fromPhone) && (member || !p.limit || !view.limits[p.limit]),
        ).map((p) => (
          <li key={p.title}>
            <span className="azu-plus-perk-icon">
              <Icon name={p.icon} />
            </span>
            <span>
              <strong>{p.title}</strong>
              <span className="azu-muted">
                {p.text}
                {!member && p.free && ` ${p.free}`}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {message && (
        <p className="azu-plus-message" role="status">
          {message}
        </p>
      )}
      {!view.fromPhone && <Extras plus={plus} member={member} onMessage={setMessage} />}
      {!member && !view.fromPhone && <Buy plus={plus} onMessage={setMessage} onBought={thank} />}
      <Celebration reward={reward} />
    </div>
  );
}

function lead({ state, fromPhone, pretend }: PlusView): string {
  if (fromPhone && pretend && state.kind === 'plus')
    return 'Plus is on for a test. Nothing was bought.';
  switch (state.kind) {
    case 'plus':
      return 'You have Plus for life. Thank you for backing Questline.';
    case 'grace':
      return fromPhone
        ? `Plus is no longer in your Google account, for example after a refund. Everything keeps working until ${dayText(state.untilUtc)}. Nothing is deleted after that.`
        : `Google Play no longer shows your purchase, for example after a refund. Everything keeps working until ${dayText(state.untilUtc)}. After that online sync pauses, and nothing is deleted.`;
    case 'free':
      if (fromPhone)
        return 'Plus is sold only in the Android app from Google Play. Buy it once there, and it works here too.';
      return state.lapsed
        ? 'Google Play no longer shows your purchase. All your projects and notes are still here, and you can go on editing them.'
        : 'Questline stays free for everyday use. Plus is for bigger plans and more devices.';
  }
}

/** Stays at the bottom of the screen, so the price is there however far someone has read. */
function Buy({
  plus,
  onMessage,
  onBought,
}: {
  readonly plus: PlusApi;
  readonly onMessage: (text: string | null) => void;
  readonly onBought: (text: string) => void;
}) {
  const [price, setPrice] = useState<PlusPrice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stats = useData((a) => a.stats(), 'stats');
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
      <div className="azu-plus-buy">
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
  if (price === null || stats.state === 'loading') return <Loading />;
  // Only when the level is known to be there: the full price is never wrong.
  const reward =
    stats.state === 'ready' && stats.data.level >= PLUS_DISCOUNT.level ? price.levelReward : null;
  const now = reward ?? price.full;
  const buy = async () => {
    setBusy(true);
    onMessage(null);
    const r = await plus.buy(reward !== null);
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
        {reward !== null && (
          <s className="azu-muted">
            <span className="azu-sr">Before: </span>
            {price.full}
          </s>
        )}
        <span className="azu-plus-price">{now}</span>
        <span>
          {reward !== null
            ? `Your level ${String(PLUS_DISCOUNT.level)} reward: ${String(PLUS_DISCOUNT.percent)}% off`
            : 'Pay once, yours for life'}
        </span>
      </p>
      <button
        type="button"
        className="azu-button azu-plus-go"
        disabled={busy}
        onClick={() => void buy()}
      >
        {busy ? 'Waiting for Google Play…' : `Get Plus for ${now}`}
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
