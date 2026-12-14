import { useState, type ReactNode } from 'react';
import { useApp, useData } from '../context.js';
import {
  Avatar,
  CHARACTERS,
  CharacterPortrait,
  photoToAvatar,
  useAvatar,
} from '../components/Avatar.js';
import { useNav } from '../navigation.js';
import { Loading, ProgressBar, Screen } from '../components/Screen.js';
import { Heatmap } from '../components/Heatmap.js';
import { AppearanceSection } from './AppearanceSection.js';
import { BackupSection } from './BackupSection.js';
import { RemindersHelp, TesterReport } from './HelpSections.js';

/**
 * Profile (§11.2): picture, level, backups, reminders help, tester report, about. A tab in the
 * wide layout's sidebar, and a screen above the tabs when opened from Today.
 */
export function ProgressScreen({
  version,
  asTab = false,
}: {
  readonly version: string;
  readonly asTab?: boolean;
}) {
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
          <Avatar pref={avatar} size="lg" />
          <p className="azu-hero-line">Level {data.data.level}</p>
          <ProgressBar
            value={data.data.xpIntoLevel / data.data.xpForNextLevel}
            label={`Level ${String(data.data.level)} progress`}
          />
          <p className="azu-muted">
            {data.data.xpIntoLevel} / {data.data.xpForNextLevel} XP to level {data.data.level + 1} ·{' '}
            {data.data.totalXp} XP in total · +{data.data.xpToday} today
          </p>
        </section>
      )}
      <PictureSection />
      {history.state === 'ready' && (
        <section className="azu-group" aria-labelledby="azu-activity">
          <h2 id="azu-activity" className="azu-group-title">
            Activity
          </h2>
          <Heatmap days={history.data} />
        </section>
      )}
      <button
        type="button"
        className="azu-link-row"
        onClick={() => {
          nav.open({ kind: 'trash' });
        }}
      >
        Trash
      </button>
      <AppearanceSection />
      <BackupSection />
      <section className="azu-group" aria-labelledby="azu-sync">
        <h2 id="azu-sync" className="azu-group-title">
          Sync across devices
        </h2>
        <p className="azu-muted">
          Google Drive sync is built into Azu&apos;s storage but not switched on in this version: it
          needs a Google sign-in set up for the app. Until then, move data with a backup file.
        </p>
        <button type="button" className="azu-button" disabled>
          Connect Google Drive (coming soon)
        </button>
      </section>
      <RemindersHelp />
      <TesterReport version={version} />
      <section className="azu-group">
        <h2 className="azu-group-title">About</h2>
        <p className="azu-muted">Azu Manager {version}. Your data stays on this device.</p>
      </section>
    </>,
  );
}

function PictureSection() {
  const { api, refresh } = useApp();
  const avatar = useAvatar();
  const [error, setError] = useState<string | null>(null);
  const choose = (next: Parameters<typeof api.setAvatar>[0]) => {
    api.setAvatar(next);
    setError(null);
    refresh();
  };
  return (
    <section className="azu-group" aria-labelledby="azu-picture">
      <h2 id="azu-picture" className="azu-group-title">
        Picture
      </h2>
      <ul className="azu-avatar-grid" aria-label="Characters">
        {CHARACTERS.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              className="azu-avatar-choice"
              aria-pressed={avatar.kind === 'preset' && avatar.id === c.id}
              onClick={() => {
                choose({ kind: 'preset', id: c.id });
              }}
            >
              <span className="azu-avatar azu-avatar-md" aria-hidden="true">
                <CharacterPortrait id={c.id} />
              </span>
              {c.name}
            </button>
          </li>
        ))}
      </ul>
      <div className="azu-inline">
        <label className="azu-outline-button azu-file-button">
          Upload photo
          <input
            type="file"
            accept="image/*"
            className="azu-sr"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              photoToAvatar(file).then(choose, (err: unknown) => {
                setError(err instanceof Error ? err.message : 'That picture could not be read.');
              });
            }}
          />
        </label>
        {avatar.kind !== 'none' && (
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              choose({ kind: 'none' });
            }}
          >
            Remove picture
          </button>
        )}
      </div>
      <p className="azu-muted">Your picture stays on this device.</p>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
