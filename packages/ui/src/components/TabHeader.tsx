import type { ReactNode } from 'react';
import { useData } from '../context.js';
import { levelShare } from '../levels/ranks.js';
import { useNav } from '../navigation.js';
import { TipButton } from '../tips/tips.js';
import { AccountMenu } from './AccountMenu.js';
import { Avatar, useAvatar } from './Avatar.js';
import { Dial } from './Dial.js';

/** The top of a tab: what it is, one line on where things stand, and the level badge. */
export function TabHeader({
  title,
  subtitle,
  actions,
}: {
  readonly title: ReactNode;
  readonly subtitle?: string | undefined;
  readonly actions?: ReactNode;
}) {
  return (
    <header className="azu-header azu-tab-head">
      <div className="azu-tab-head-text">
        <h1>{title}</h1>
        {subtitle && <p className="azu-muted">{subtitle}</p>}
      </div>
      <TipButton place="head" />
      {actions}
      <LevelBadge />
    </header>
  );
}

/** Level and the way to the next one; opens the account menu. The sidebar has its own. */
function LevelBadge() {
  const nav = useNav();
  const avatar = useAvatar();
  const data = useData((a) => a.stats(), 'stats');
  const s = data.state === 'ready' ? data.data : null;
  const level = s?.level ?? 1;
  return (
    <AccountMenu
      className="azu-level"
      placement="down"
      label={`Level ${String(level)}, ${String(s?.totalXp ?? 0)} XP. Profiles and settings`}
      onSettings={() => {
        nav.open({ kind: 'progress' });
      }}
    >
      <Dial smooth done={s ? levelShare(s) : 0} total={1} label={`Level ${String(level)} progress`}>
        {avatar.kind !== 'none' ? (
          <Avatar pref={avatar} size="sm" />
        ) : (
          <>
            <strong>{level}</strong>
            <small>Lv</small>
          </>
        )}
      </Dial>
      {avatar.kind !== 'none' && <span className="azu-level-chip">{level}</span>}
    </AccountMenu>
  );
}
