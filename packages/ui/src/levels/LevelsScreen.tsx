import type { CSSProperties } from 'react';
import {
  AVATARS,
  daysToLevel,
  FRAMES,
  looksBetween,
  MAX_LEVEL,
  XP,
  xpForLevel,
  type StatsView,
} from '@azu/core';
import { Avatar } from '../components/Avatar.js';
import { Dial } from '../components/Dial.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Loading, ProgressBar, Screen } from '../components/Screen.js';
import { useData } from '../context.js';
import { plural } from '../dates.js';
import { useNav } from '../navigation.js';
import { LevelGem } from './LevelGem.js';
import { levelShare, rankName, RANKS } from './ranks.js';

const DAILY = String(XP.dailyCap);
/** An easy day: two habits, and the bonus they make. */
const EASY = 2 * XP.occurrence + XP.dailySweep;

const FIRST_MOVING = Math.min(
  ...[...AVATARS, ...FRAMES].filter((l) => l.moves).map((l) => l.level),
);

const WAYS: readonly { icon: IconName; text: string; xp: number }[] = [
  { icon: 'today', text: 'Finish a task', xp: XP.onceTask },
  { icon: 'habits', text: 'Check off a habit', xp: XP.occurrence },
  { icon: 'star', text: 'Habit bonus: all of a day’s habits, two or more', xp: XP.dailySweep },
  { icon: 'checklist', text: 'Finish a step of a task', xp: XP.subtask },
];

/** Where the person stands, what today still gives, and the road with everything on it. */
export function LevelsScreen() {
  const nav = useNav();
  const data = useData((a) => a.stats(), 'stats');
  return (
    <Screen title="Levels and rewards" onBack={nav.close}>
      {data.state === 'loading' && <Loading />}
      {data.state === 'error' && <p role="alert">{data.error}</p>}
      {data.state === 'ready' && (
        <div className="azu-levels">
          <div className="azu-levels-side">
            <Now stats={data.data} />
            <Today stats={data.data} />
          </div>
          <Rewards stats={data.data} />
          <section className="azu-levels-ways" aria-labelledby="azu-ways">
            <h2 id="azu-ways">How to earn XP</h2>
            <ul>
              {WAYS.map((w) => (
                <li key={w.text}>
                  <Icon name={w.icon} />
                  <span>{w.text}</span>
                  <strong>+{w.xp}</strong>
                </li>
              ))}
            </ul>
            <p className="azu-muted">
              Two tasks and two habits make a full day of {DAILY} XP. You can go on after that; it
              still counts for your streak and your projects.
            </p>
          </section>
        </div>
      )}
    </Screen>
  );
}

function Now({ stats }: { readonly stats: StatsView }) {
  const { level, xpIntoLevel, xpForNextLevel, totalXp } = stats;
  return (
    <section className="azu-levels-now" aria-label="Your level">
      <LevelGem level={level} />
      <div>
        <h2>{rankName(level)}</h2>
        <p className="azu-muted">
          Level {level} · {totalXp} XP in total
        </p>
        <ProgressBar value={levelShare(stats)} label={`Level ${String(level)} progress`} />
        <p>
          {xpForNextLevel === null
            ? 'The highest level there is'
            : `${String(xpForNextLevel - xpIntoLevel)} XP to level ${String(level + 1)}`}
        </p>
      </div>
    </section>
  );
}

function Today({ stats }: { readonly stats: StatsView }) {
  const { xpToday, totalXp, level } = stats;
  const left = Math.max(0, XP.dailyCap - xpToday);
  return (
    <section className={`azu-levels-today${left === 0 ? ' is-met' : ''}`} aria-label="Today's goal">
      <Dial done={xpToday} total={XP.dailyCap} smooth label="XP earned today">
        <strong>{xpToday}</strong>
        <small>of {DAILY} XP</small>
      </Dial>
      <div>
        <h2>{left === 0 ? 'Daily goal reached' : `${String(left)} XP to today’s goal`}</h2>
        <p>
          {level === MAX_LEVEL ? (
            'You have reached every level.'
          ) : (
            <>
              Level {MAX_LEVEL} is <strong>{plural(daysToLevel(totalXp, MAX_LEVEL), 'day')}</strong>{' '}
              away at {DAILY} XP a day. Two habits a day get you there in{' '}
              {plural(Math.ceil((xpForLevel(MAX_LEVEL) - totalXp) / EASY), 'day')}.
            </>
          )}
        </p>
      </div>
    </section>
  );
}

function Rewards({ stats }: { readonly stats: StatsView }) {
  const nav = useNav();
  const { totalXp, level } = stats;
  const nextStop = RANKS.find((r) => r.level > level)?.level;
  return (
    <section className="azu-levels-road" aria-labelledby="azu-rewards">
      <h2 id="azu-rewards">Rewards</h2>
      <p className="azu-muted">
        A new avatar or frame every two or three levels, animated ones from level {FIRST_MOVING}.
      </p>
      <ol>
        {RANKS.map((r, i) => {
          const reached = level >= r.level;
          const after = RANKS[i + 1];
          // The stretch of road below this stop, lit as far as the person has come.
          const start = xpForLevel(r.level);
          const lit = after ? (totalXp - start) / (xpForLevel(after.level) - start) : 0;
          const onTheWay = after ? after.level - 1 : r.level;
          return (
            <li
              key={r.level}
              className={`${reached ? 'is-reached' : ''}${r.level === nextStop ? ' is-next' : ''}`}
              style={{ '--lit': Math.max(0, Math.min(1, lit)), '--i': i } as CSSProperties}
            >
              <LevelGem level={r.level} locked={!reached} />
              <div className="azu-levels-stop">
                <h3>{r.name}</h3>
                <p className="azu-levels-when">
                  {r.level === 1
                    ? 'Where everyone starts'
                    : reached
                      ? 'Reached'
                      : `${plural(daysToLevel(totalXp, r.level), 'day')} at ${DAILY} XP a day`}
                </p>
                <LooksRow from={r.level - 1} to={r.level} level={level} />
                {reached && r.level > 1 && (
                  <button
                    type="button"
                    className="azu-text-button"
                    aria-label={`See the ${r.name} moment again`}
                    onClick={() => {
                      nav.open({ kind: 'unlock', from: r.level - 1, to: r.level });
                    }}
                  >
                    See it again
                  </button>
                )}
                <LooksRow from={r.level} to={onTheWay} level={level} />
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** What the levels above `from`, up to and with `to`, unlock, in that order. */
function LooksRow({
  from,
  to,
  level,
}: {
  readonly from: number;
  readonly to: number;
  readonly level: number;
}) {
  const nav = useNav();
  const looks = [
    ...looksBetween(AVATARS, from, to).map((look) => ({
      look,
      pref: { kind: 'preset', id: look.id } as const,
    })),
    ...looksBetween(FRAMES, from, to).map((look) => ({
      look,
      pref: { kind: 'none', frame: look.id } as const,
    })),
  ].sort((a, b) => a.look.level - b.look.level);
  if (looks.length === 0) return null;
  return (
    <ul className="azu-levels-looks">
      {looks.map(({ look, pref }) => {
        const has = look.level <= level;
        return (
          <li key={look.id}>
            <button
              type="button"
              className={`azu-look${has ? '' : ' is-locked'}`}
              aria-label={`${look.name}, level ${String(look.level)}${has ? ', yours' : ''}`}
              onClick={() => {
                nav.open({ kind: 'looks' });
              }}
            >
              <Avatar pref={pref} />
              <span className="azu-look-name">Lv {look.level}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
