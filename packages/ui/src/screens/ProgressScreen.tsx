import type { ReactNode } from 'react';
import { XP } from '@azu/core';
import { useApp, useData } from '../context.js';
import { plural, shortDate } from '../dates.js';
import { Avatar, useAvatar } from '../components/Avatar.js';
import { levelShare, rankName } from '../levels/ranks.js';
import { useNav } from '../navigation.js';
import { Icon } from '../components/Icon.js';
import { Loading, ProgressBar, Screen } from '../components/Screen.js';
import { Heatmap, records } from '../components/Heatmap.js';
import { TipCard } from '../tips/tips.js';

/**
 * Profile (§11.2): picture, level and activity. A tab in the wide layout's sidebar, and a screen
 * above the tabs when opened from the account menu.
 */
export function ProgressScreen({ asTab = false }: { readonly asTab?: boolean }) {
  const nav = useNav();
  const avatar = useAvatar();
  const data = useData((a) => a.stats(), 'stats');
  const history = useData((a) => a.xpHistory(), 'xpHistory');
  const frame = (children: ReactNode) =>
    asTab ? (
      <>
        <header className="azu-header">
          <h1>Profile</h1>
        </header>
        <div className="azu-content">{children}</div>
      </>
    ) : (
      <Screen title="Profile" onBack={nav.close}>
        {children}
      </Screen>
    );
  return frame(
    <>
      {data.state === 'loading' && <Loading />}
      {data.state === 'error' && <p role="alert">{data.error}</p>}
      {data.state === 'ready' && (
        <section className="azu-hero azu-profile-hero">
          <button
            type="button"
            className="azu-hero-avatar"
            aria-label="Change your picture"
            onClick={() => {
              nav.open({ kind: 'looks' });
            }}
          >
            <Avatar pref={avatar} size="lg" />
          </button>
          <p className="azu-hero-line">
            Level {data.data.level} · {rankName(data.data.level)}
          </p>
          <ProgressBar
            value={levelShare(data.data)}
            label={`Level ${String(data.data.level)} progress`}
          />
          <p className="azu-muted">
            {data.data.xpForNextLevel !== null &&
              `${String(data.data.xpIntoLevel)} / ${String(data.data.xpForNextLevel)} XP to level ${String(data.data.level + 1)} · `}
            {data.data.totalXp} XP in total · {data.data.xpToday} of {XP.dailyCap} today
          </p>
          <div className="azu-inline azu-hero-links">
            <button
              type="button"
              className="azu-button"
              onClick={() => {
                nav.open({ kind: 'levels' });
              }}
            >
              Levels and rewards
            </button>
            <button
              type="button"
              className="azu-outline-button"
              onClick={() => {
                nav.open({ kind: 'looks' });
              }}
            >
              Avatars and frames
            </button>
          </div>
        </section>
      )}
      <TipCard />
      {history.state === 'ready' && (
        <section className="azu-group" aria-labelledby="azu-activity">
          <h2 id="azu-activity" className="azu-group-title">
            Activity
          </h2>
          <Heatmap days={history.data} />
          <Records days={history.data} />
        </section>
      )}
      <button
        type="button"
        className="azu-link-row azu-link-icon"
        onClick={() => {
          nav.open({ kind: 'settings' });
        }}
      >
        <Icon name="tune" />
        Settings, backups and sync
      </button>
      <button
        type="button"
        className="azu-link-row azu-link-icon"
        onClick={() => {
          nav.open({ kind: 'trash' });
        }}
      >
        <Icon name="trash" />
        Trash
      </button>
    </>,
  );
}

/** The year's records. */
function Records({ days }: { readonly days: Parameters<typeof records>[0] }) {
  const { today } = useApp().api.quickAddContext();
  const found = records(days);
  if (!found) return null;
  const { run, best } = found;
  return (
    <p className="azu-muted">
      Longest run: {plural(run, 'day')} · Best day: {shortDate(best.date, today)}, {best.xp} XP
    </p>
  );
}
