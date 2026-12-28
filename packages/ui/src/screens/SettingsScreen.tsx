import { useEffect, useState, type SyntheticEvent } from 'react';
import type { ProfilePatch } from '../api.js';
import { nicknameProblem, passwordProblem } from '../account-rules.js';
import { useApp } from '../context.js';
import { DeleteProfile } from '../components/DeleteProfile.js';
import { Screen } from '../components/Screen.js';
import { useNav } from '../navigation.js';
import { AgentSection } from '../agents/AgentSection.js';
import { CloudSection } from '../sync/CloudSection.js';
import { DeveloperSection } from '../sync/DeveloperSection.js';
import { RecoveryKeySetup } from '../sync/parts.js';
import { SET_PASSWORD_ID } from '../sync/PasswordFirst.js';
import { SyncSection } from '../sync/SyncSection.js';
import { AppearanceSection } from './AppearanceSection.js';
import { BackupSection } from './BackupSection.js';
import { About, RemindersHelp, TesterReport } from './HelpSections.js';

export type SettingsPart = 'backup' | 'sync';
const PART_ID: Record<SettingsPart, string> = { backup: 'azu-backups', sync: 'azu-cloud' };

/** Everything that is set once: keeping data safe first, deleting it last. */
export function SettingsScreen({
  version,
  at,
}: {
  readonly version: string;
  readonly at?: SettingsPart | undefined;
}) {
  const nav = useNav();
  useEffect(() => {
    if (at) document.getElementById(PART_ID[at])?.scrollIntoView({ block: 'start' });
  }, [at]);
  return (
    <Screen title="Settings" onBack={nav.close}>
      <div className="azu-settings">
        <BackupSection />
        <CloudSection />
        <SyncSection />
        <RemindersHelp />
        <AppearanceSection />
        <AccountSection />
        <AgentSection />
        <TesterReport version={version} />
        <About version={version} />
        <DeveloperSection />
        <DeleteProfile />
      </div>
    </Screen>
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
