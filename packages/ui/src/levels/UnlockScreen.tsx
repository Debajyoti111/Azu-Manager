import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { MAX_LEVEL, PLUS_DISCOUNT } from '@azu/core';
import type { AvatarPref } from '../api.js';
import { Avatar, useAvatar } from '../components/Avatar.js';
import { Burst } from '../components/Burst.js';
import { Also, Shockwaves } from '../components/Celebration.js';
import { Icon } from '../components/Icon.js';
import { useApp } from '../context.js';
import { motionAllowed } from '../effects.js';
import { buzz } from '../haptics.js';
import { useNav } from '../navigation.js';
import { LevelGem } from './LevelGem.js';
import { rankAt, rankName, RANKS } from './ranks.js';
import { useUnlocks } from './use-unlocks.js';

/** How long the lock shakes before it breaks open; azu.css has the same time. */
const CHARGE_MS = 1100;

interface Card {
  readonly key: string;
  readonly art: ReactNode;
  readonly title: string;
  readonly text: string;
}

/**
 * The biggest moment in the app: what a level unlocked. Light gathers, the lock breaks, the prize
 * lands and the rewards are dealt out. It waits for the person, unlike the small rewards.
 */
export function UnlockScreen({
  from,
  to,
  also = [],
}: {
  readonly from: number;
  readonly to: number;
  readonly also?: readonly string[] | undefined;
}) {
  const nav = useNav();
  const { api, refresh } = useApp();
  const worn = useAvatar();
  // What was worn when the screen opened, so that the prize keeps its face once it is put on.
  const [before] = useState(worn);
  const [error, setError] = useState<string | null>(null);
  const { between } = useUnlocks();
  const { room, avatars, frames } = between(from, to);
  const avatar = avatars.at(-1);
  const frame = frames.at(-1);
  const ranked = rankAt(to) > rankAt(from);
  const go = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    go.current?.focus({ preventScroll: true });
    if (motionAllowed()) buzz([10, 240, 10, 240, 15, 240, 20, 325, 90, 60, 40, 60, 40]);
  }, []);

  /** The person's picture with the new things on. */
  const picture: AvatarPref = avatar ? { kind: 'preset', id: avatar.id } : before;
  const ring = frame?.id ?? before.frame;
  const look: AvatarPref = ring === undefined ? picture : { ...picture, frame: ring };
  const looks = [...avatars, ...frames];
  const cards: Card[] = [
    ...room.map((u) => ({
      key: u.title,
      art: <Icon name={u.icon} />,
      title: u.title,
      text: u.text,
    })),
    // On its own a new look is on the stage already.
    ...(ranked || looks.length > 1
      ? [
          ...avatars.map((a) => ({
            key: a.id,
            art: <Avatar pref={{ kind: 'preset', id: a.id }} />,
            title: a.name,
            text: a.moves ? 'Animated avatar' : 'New avatar',
          })),
          ...frames.map((f) => ({
            key: f.id,
            art: <Avatar pref={{ ...before, frame: f.id }} />,
            title: f.name,
            text: f.moves ? 'Animated frame' : 'New frame',
          })),
        ]
      : []),
  ];
  const what =
    avatar && frame ? 'New avatar and frame' : avatar ? 'New avatar' : frame ? 'New frame' : null;
  const next = RANKS.find((r) => r.level > to);
  const wear = () => {
    void api.updateProfile({ avatar: look }).then((r) => {
      if (!r.ok) {
        setError(r.message);
        return;
      }
      refresh();
      nav.close();
    });
  };
  return (
    <div className="azu-unlock" role="dialog" aria-modal="true" aria-labelledby="azu-unlock-title">
      <Burst
        aim={stage}
        pieces={ranked ? 220 : 150}
        gatherMs={motionAllowed() ? CHARGE_MS : 0}
        rounds={ranked ? (to >= PLUS_DISCOUNT.level ? 7 : 4) : 2}
      />
      <span className="azu-unlock-flash" aria-hidden="true" />
      <div ref={stage} className="azu-unlock-stage" aria-hidden="true">
        <span className="azu-reward-rays" />
        <Shockwaves />
        <span className="azu-unlock-lock">
          <svg viewBox="0 0 120 120">
            <path d="M60 10l43 25v50L60 110 17 85V35z" />
            <path d="M44 56h32v24H44zM50 56v-8a10 10 0 0 1 20 0v8" />
          </svg>
        </span>
        <span className="azu-unlock-prize">
          {ranked || looks.length === 0 ? (
            <LevelGem level={to} />
          ) : (
            <Avatar pref={look} size="xl" />
          )}
        </span>
      </div>
      <div className="azu-unlock-words">
        <p className="azu-unlock-over">
          Level {to}
          {!ranked && what !== null && ` · ${what}`}
        </p>
        <h2 id="azu-unlock-title">
          {ranked || looks.length === 0 ? rankName(to) : looks.map((l) => l.name).join(' and ')}
        </h2>
        <Also items={also} />
        {cards.length > 0 ? (
          <ul className="azu-unlock-cards" aria-label="Unlocked">
            {cards.map((c, i) => (
              <li key={c.key} style={{ '--i': i } as CSSProperties}>
                <span className="azu-unlock-icon">{c.art}</span>
                <strong>{c.title}</strong>
                <span>{c.text}</span>
              </li>
            ))}
          </ul>
        ) : ranked ? (
          <p className="azu-unlock-line">
            {to === MAX_LEVEL || !next
              ? 'There is no higher level. You went all the way.'
              : `A new rank, earned one quest at a time. ${next.name} waits at level ${String(next.level)}.`}
          </p>
        ) : (
          <p className="azu-unlock-line">You earned it. It is yours to keep.</p>
        )}
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
        <div className="azu-unlock-actions">
          {what !== null ? (
            <>
              <button ref={go} type="button" className="azu-button" onClick={wear}>
                {looks.length > 1 ? 'Wear them now' : 'Wear it now'}
              </button>
              <button type="button" className="azu-text-button" onClick={nav.close}>
                Later
              </button>
            </>
          ) : (
            <button ref={go} type="button" className="azu-button" onClick={nav.close}>
              {cards.length > 0 ? 'Collect' : 'Continue'}
            </button>
          )}
          {room.some((u) => u.icon === 'star') && (
            <button
              type="button"
              className="azu-text-button"
              onClick={() => {
                nav.replace({ kind: 'plus' });
              }}
            >
              See Questline Plus
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
