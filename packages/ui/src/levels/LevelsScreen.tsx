import type { CSSProperties } from 'react';
import {
  daysToLevel,
  FREE_LIMITS,
  LAST_LOOK_LEVEL,
  MAX_LEVEL,
  REWARD_LEVELS,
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
import { usePlus } from '../plus/use-plus.js';
import { LevelGem } from './LevelGem.js';
import { levelShare, rankName, RANKS } from './ranks.js';
import { useLimited, useUnlocks, type Unlocked } from './use-unlocks.js';

const LAST_REWARD = REWARD_LEVELS[2];
const DAILY = String(XP.dailyCap);

const WAYS: readonly { icon: IconName; text: string; xp: number }[] = [
  { icon: 'today', text: 'Finish a task', xp: XP.onceTask },
  { icon: 'habits', text: 'Check off a habit', xp: XP.occurrence },
  { icon: 'star', text: 'Do all of a day’s habits, two or more', xp: XP.dailySweep },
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
  const limited = useLimited();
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
        {level < LAST_REWARD ? (
          <p>
            Reach {DAILY} XP every day and you go from level 1 to level {LAST_REWARD} in{' '}
            <strong>{plural(daysToLevel(0, LAST_REWARD), 'day')}</strong>.
            {totalXp > 0 && ` You are ${plural(daysToLevel(totalXp, LAST_REWARD), 'day')} away.`}
          </p>
        ) : level < LAST_LOOK_LEVEL ? (
          <p>
            Level {LAST_LOOK_LEVEL} is{' '}
            <strong>{plural(daysToLevel(totalXp, LAST_LOOK_LEVEL), 'day')}</strong> away
            {limited && ', with an animated avatar and frame'}.
          </p>
        ) : (
          <p>
            {level === MAX_LEVEL
              ? 'You have reached every level.'
              : `You have earned every reward. Level ${String(MAX_LEVEL)} is the end of the road.`}
          </p>
        )}
      </div>
    </section>
  );
}

function Rewards({ stats }: { readonly stats: StatsView }) {
  const nav = useNav();
  const plus = usePlus();
  const { limited, between } = useUnlocks();
  const { totalXp, level } = stats;
  const nextStop = RANKS.find((r) => r.level > level)?.level;
  return (
    <section className="azu-levels-road" aria-labelledby="azu-rewards">
      <h2 id="azu-rewards">{limited ? 'Rewards' : 'Ranks'}</h2>
      {!limited && (
        <p className="azu-muted">
          {plus
            ? 'With Plus every project, diary, avatar and frame is open already. Your level still earns you each rank.'
            : 'This version has no limits, so everything is open and your rank is what you earn. In the free Android app from Google Play, levels unlock projects, diaries, avatars and frames. Sync takes your level along.'}
        </p>
      )}
      <ol>
        {RANKS.map((r, i) => {
          const reached = level >= r.level;
          const after = RANKS[i + 1];
          // The stretch of road below this stop, lit as far as the person has come.
          const start = xpForLevel(r.level);
          const lit = after ? (totalXp - start) / (xpForLevel(after.level) - start) : 0;
          const here = between(r.level - 1, r.level);
          // Champion's own avatar and frame stand at its stop, the others on the way to it.
          const onTheWay = after ? between(r.level, after.level - 1) : null;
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
                {r.level === 1 && limited && (
                  <p>
                    {plural(FREE_LIMITS.projects, 'project')}, {String(FREE_LIMITS.diaries)} diary
                    and 3 avatars
                  </p>
                )}
                {here.room.length > 0 && (
                  <ul className="azu-levels-room">
                    {here.room.map((u) => (
                      <li key={u.title}>
                        <Icon name={u.icon} />
                        <span>
                          <strong>{u.title}</strong>
                          <span className="azu-muted">{u.text}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {r.level > 1 && <LooksRow unlocked={here} level={level} />}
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
                {onTheWay && <LooksRow unlocked={onTheWay} level={level} />}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The avatars and frames of a stretch of road, in the order they unlock. */
function LooksRow({ unlocked, level }: { readonly unlocked: Unlocked; readonly level: number }) {
  const nav = useNav();
  const looks = [
    ...unlocked.avatars.map((look) => ({ look, pref: { kind: 'preset', id: look.id } as const })),
    ...unlocked.frames.map((look) => ({ look, pref: { kind: 'none', frame: look.id } as const })),
  ].sort((a, b) => (a.look.level ?? 0) - (b.look.level ?? 0));
  if (looks.length === 0) return null;
  return (
    <ul className="azu-levels-looks">
      {looks.map(({ look, pref }) => {
        const has = (look.level ?? 0) <= level;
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
