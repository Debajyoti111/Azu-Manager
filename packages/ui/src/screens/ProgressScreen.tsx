import { useState, type ReactNode, type SyntheticEvent } from 'react';
import type { ProfilePatch } from '../api.js';
import { nicknameProblem, passwordProblem } from '../account-rules.js';
import { useApp, useData } from '../context.js';
import { Avatar, PictureChooser, useAvatar } from '../components/Avatar.js';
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
      <AccountSection />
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
          Google Drive sync is built into Questline&apos;s storage but not switched on in this
          version: it needs a Google sign-in set up for the app. Until then, move data with a backup
          file.
        </p>
        <button type="button" className="azu-button" disabled>
          Connect Google Drive (coming soon)
        </button>
      </section>
      <RemindersHelp />
      <TesterReport version={version} />
      <section className="azu-group">
        <h2 className="azu-group-title">About</h2>
        <p className="azu-muted">Questline {version}. Your data stays on this device.</p>
      </section>
    </>,
  );
}

function AccountSection() {
  const { api, refresh } = useApp();
  const profile = api.profile();
  const [nickname, setNickname] = useState(profile.nickname);
  const [error, setError] = useState<string | null>(null);
  const update = (patch: ProfilePatch) => {
    setError(null);
    void api.updateProfile(patch).then((r) => {
      if (r.ok) refresh();
      else setError(r.message);
    });
  };
  const nickError = nickname.trim() === profile.nickname ? null : nicknameProblem(nickname);
  return (
    <section className="azu-group" aria-labelledby="azu-account">
      <h2 id="azu-account" className="azu-group-title">
        Account
      </h2>
      <p className="azu-muted">Signed in as @{profile.username} on this device.</p>
      <div className="azu-inline">
        <label className="azu-field azu-grow">
          <span>Nickname</span>
          <input
            className="azu-input"
            value={nickname}
            maxLength={40}
            onChange={(e) => {
              setNickname(e.target.value);
            }}
          />
        </label>
        <button
          type="button"
          className="azu-outline-button"
          disabled={nickname.trim() === profile.nickname || nickError !== null}
          onClick={() => {
            update({ nickname: nickname.trim() });
          }}
        >
          Save
        </button>
      </div>
      {nickError && <p className="azu-error">{nickError}</p>}
      <h3 className="azu-subtitle">Picture</h3>
      <PictureChooser
        value={profile.avatar}
        onChange={(avatar) => {
          update({ avatar });
        }}
      />
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      {api.accounts?.passwords && <PasswordPanel />}
      {api.accounts && (
        <button
          type="button"
          className="azu-outline-button azu-switch"
          onClick={() => {
            api.accounts?.switchAccount();
          }}
        >
          Switch account
        </button>
      )}
    </section>
  );
}

/** Set, change or remove this account's password; the current one is asked first. */
function PasswordPanel() {
  const { api, refresh } = useApp();
  const accounts = api.accounts;
  const has = api.profile().hasPassword;
  const [mode, setMode] = useState<'idle' | 'set' | 'remove'>('idle');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!accounts) return null;
  const reset = () => {
    setMode('idle');
    setCurrent('');
    setNext('');
    setAgain('');
  };
  const problem =
    mode === 'set'
      ? (passwordProblem(next) ?? (next === again ? null : 'They do not match.'))
      : null;
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (busy || problem) return;
    setBusy(true);
    void api.setPassword(has ? current : null, mode === 'set' ? next : null).then((r) => {
      setBusy(false);
      if (!r.ok) {
        setMessage(r.message);
        return;
      }
      setMessage(mode === 'set' ? 'Password saved.' : 'Password removed.');
      reset();
      refresh();
    });
  };
  return (
    <div className="azu-password">
      <h3 className="azu-subtitle">Password</h3>
      <p className="azu-muted">
        {has
          ? 'This account asks for its password when it opens.'
          : 'Anyone with this device can open this account.'}{' '}
        A password keeps other people using Questline on this device out. It does not encrypt the
        data file.
      </p>
      {mode === 'idle' ? (
        <div className="azu-inline">
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              setMessage(null);
              setMode('set');
            }}
          >
            {has ? 'Change password' : 'Set a password'}
          </button>
          {has && (
            <button
              type="button"
              className="azu-text-button azu-danger"
              onClick={() => {
                setMessage(null);
                setMode('remove');
              }}
            >
              Remove password
            </button>
          )}
        </div>
      ) : (
        <form className="azu-form" onSubmit={submit}>
          {has && (
            <label className="azu-field">
              <span>Current password</span>
              <input
                type="password"
                autoComplete="current-password"
                className="azu-input"
                value={current}
                onChange={(e) => {
                  setCurrent(e.target.value);
                }}
              />
            </label>
          )}
          {mode === 'set' && (
            <>
              <label className="azu-field">
                <span>New password or PIN</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  className="azu-input"
                  value={next}
                  onChange={(e) => {
                    setNext(e.target.value);
                  }}
                />
              </label>
              <label className="azu-field">
                <span>Type it again</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  className="azu-input"
                  value={again}
                  onChange={(e) => {
                    setAgain(e.target.value);
                  }}
                />
              </label>
              {next !== '' && problem && <p className="azu-error">{problem}</p>}
            </>
          )}
          <div className="azu-actions">
            <button type="button" className="azu-text-button" onClick={reset}>
              Cancel
            </button>
            <button
              type="submit"
              className={mode === 'remove' ? 'azu-button azu-button-danger' : 'azu-button'}
              disabled={busy || problem !== null || (has && current === '')}
            >
              {mode === 'remove' ? 'Remove password' : 'Save password'}
            </button>
          </div>
        </form>
      )}
      {message && (
        <p className="azu-muted" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
