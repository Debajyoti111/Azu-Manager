import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { PLUS_LIMITS, XP } from '@azu/core';
import type { ProfilePatch } from '../api.js';
import { nicknameProblem, passwordProblem } from '../account-rules.js';
import { useApp, useData } from '../context.js';
import { plural, shortDate } from '../dates.js';
import { Avatar, useAvatar } from '../components/Avatar.js';
import { levelShare, rankName } from '../levels/ranks.js';
import { useNav } from '../navigation.js';
import { Loading, ProgressBar, Screen } from '../components/Screen.js';
import { Heatmap, records } from '../components/Heatmap.js';
import { AppearanceSection } from './AppearanceSection.js';
import { BackupSection } from './BackupSection.js';
import { CloudSection } from '../sync/CloudSection.js';
import { AgentSection } from '../agents/AgentSection.js';
import { DeveloperSection } from '../sync/DeveloperSection.js';
import { SET_PASSWORD_ID } from '../sync/PasswordFirst.js';
import { useLimits } from '../plus/use-plus.js';
import { PlusLinkSection } from '../plus/PlusLink.js';
import { PlusCard, PlusTryOutSection } from '../plus/PlusSection.js';
import { SyncSection } from '../sync/SyncSection.js';
import { RecoveryKeySetup } from '../sync/parts.js';
import { DeleteProfile } from '../components/DeleteProfile.js';
import { About, RemindersHelp, TesterReport } from './HelpSections.js';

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
      <PlusCard />
      <div className="azu-settings">
        <AccountSection />
      </div>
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
        className="azu-link-row"
        onClick={() => {
          nav.open({ kind: 'trash' });
        }}
      >
        Trash
      </button>
      <div className="azu-settings">
        <h2 className="azu-settings-heading">Settings</h2>
        <AppearanceSection />
        <PlusLinkSection />
        <BackupSection />
        <SyncSection />
        <CloudSection />
        <AgentSection />
        <RemindersHelp />
        <TesterReport version={version} />
        <About version={version} />
        <PlusTryOutSection />
        <DeveloperSection />
      </div>
    </>,
  );
}

/** The year's records; on the free version, what Plus adds here. */
function Records({ days }: { readonly days: Parameters<typeof records>[0] }) {
  const { today } = useApp().api.quickAddContext();
  const { historyDays } = useLimits();
  if (historyDays < PLUS_LIMITS.historyDays)
    return (
      <p className="azu-muted">Plus shows your whole year, your longest run and your best day.</p>
    );
  const found = records(days);
  if (!found) return null;
  const { run, best } = found;
  return (
    <p className="azu-muted">
      Longest run: {plural(run, 'day')} · Best day: {shortDate(best.date, today)}, {best.xp} XP
    </p>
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
      <DeleteProfile />
    </section>
  );
}

/** Set, change or remove this account's password; the current one is asked first. */
function PasswordPanel() {
  const { api, refresh } = useApp();
  const accounts = api.accounts;
  const profile = api.profile();
  const has = profile.hasPassword;
  const [mode, setMode] = useState<'idle' | 'set' | 'remove' | 'forgot'>('idle');
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [key, setKey] = useState('');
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
    setKey('');
  };
  const problem =
    mode === 'set' || mode === 'forgot'
      ? (passwordProblem(next) ?? (next === again ? null : 'They do not match.'))
      : null;
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (busy || problem) return;
    setBusy(true);
    const chosen = next;
    const done =
      mode === 'forgot' && accounts.resetPassword
        ? accounts.resetPassword(profile.id, key, chosen)
        : api.setPassword(has ? current : null, mode === 'set' ? chosen : null);
    void done.then((r) => {
      setBusy(false);
      if (!r.ok) {
        setMessage(r.message);
        return;
      }
      const wasSet = mode !== 'remove';
      setMessage(wasSet ? 'Password saved.' : 'Password removed.');
      reset();
      // A first password gets its recovery key right away, so "Forgot password" works later.
      if (wasSet && !profile.hasRecoveryKey && accounts.createRecoveryKey) setKeyFor(chosen);
      else refresh();
    });
  };
  if (keyFor !== null && accounts.createRecoveryKey) {
    return (
      <div className="azu-password">
        <RecoveryKeySetup
          create={accounts.createRecoveryKey.bind(accounts)}
          password={keyFor}
          onDone={() => {
            setKeyFor(null);
            setMessage('Password and recovery key saved.');
            refresh();
          }}
        />
      </div>
    );
  }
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
            id={SET_PASSWORD_ID}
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
          {mode === 'forgot' && (
            <label className="azu-field">
              <span>Recovery key</span>
              <input
                className="azu-input azu-mono"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                }}
              />
            </label>
          )}
          {has && mode !== 'forgot' && (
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
          {(mode === 'set' || mode === 'forgot') && (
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
              disabled={
                busy ||
                problem !== null ||
                (mode === 'forgot' ? key.trim() === '' : has && current === '')
              }
            >
              {mode === 'remove' ? 'Remove password' : 'Save password'}
            </button>
          </div>
          {has && mode !== 'forgot' && profile.hasRecoveryKey && accounts.resetPassword && (
            <button
              type="button"
              className="azu-text-button"
              onClick={() => {
                setMessage(null);
                setCurrent('');
                setMode('forgot');
              }}
            >
              Forgot password? Use your recovery key
            </button>
          )}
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
