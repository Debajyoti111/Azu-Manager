import { useEffect, useState, type SyntheticEvent } from 'react';
import type { AccountProfile, AccountsApi, AccountsState, AvatarPref, UiStyle } from '../api.js';
import {
  nicknameProblem,
  normalizeUsername,
  passwordProblem,
  usernameProblem,
} from '../account-rules.js';
import { Avatar, PictureChooser } from '../components/Avatar.js';
import { Intro } from '../components/Intro.js';
import { Logo } from '../components/Logo.js';
import { applyStyle } from './AppearanceSection.js';
import { ImportProfile } from '../sync/ImportProfile.js';
import { RecoveryKeySetup } from '../sync/parts.js';

type View =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'list'; readonly state: AccountsState }
  | { readonly kind: 'create'; readonly state: AccountsState }
  | { readonly kind: 'import'; readonly state: AccountsState }
  | { readonly kind: 'reset'; readonly state: AccountsState; readonly account: AccountProfile }
  | { readonly kind: 'unlock'; readonly state: AccountsState; readonly account: AccountProfile };

/**
 * Before the app: pick an account, unlock it, or create one (§11.1 item 8). Each account has
 * its own database; nothing of an account loads until this screen calls `onOpen`.
 */
export function AccountGate({
  accounts,
  initialAvatar = { kind: 'none' },
  intro = false,
  allStyles = true,
  allLooks = true,
  plusNote = 'Open your profile to see it.',
  startWith,
  onOpen,
}: {
  /** Goes straight to this account's password screen, after a switch from the account menu. */
  readonly startWith?: string;
  /** The installed apps' opening animation, when this is the first screen. */
  readonly intro?: boolean;
  /** False leaves new accounts on the free style, without asking. */
  readonly allStyles?: boolean;
  /** False offers new accounts the first avatars only, and no photo. */
  readonly allLooks?: boolean;
  /** Follows what the free version says about Plus. */
  readonly plusNote?: string;
  readonly accounts: AccountsApi;
  /** A picture chosen before accounts existed, offered to the first account. */
  readonly initialAvatar?: AvatarPref;
  readonly onOpen: () => void;
}) {
  const [view, setView] = useState<View>({ kind: 'loading' });
  useEffect(() => {
    accounts.state().then(
      (state) => {
        const last = state.accounts.find((a) => a.id === (startWith ?? state.lastUsed));
        if (last) applyStyle(last.style);
        if (startWith && last?.id === startWith && last.hasPassword) {
          setView({ kind: 'unlock', state, account: last });
          return;
        }
        setView({ kind: state.accounts.length === 0 ? 'create' : 'list', state });
      },
      (e: unknown) => {
        setView({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      },
    );
  }, [accounts, startWith]);

  return (
    <div className="azu-app azu-gate">
      <main className="azu-gate-panel">
        <div className="azu-gate-brand" aria-hidden="true">
          <Logo /> Questline
        </div>
        {view.kind === 'loading' && (
          <p className="azu-muted" role="status">
            Loading…
          </p>
        )}
        {view.kind === 'error' && (
          <div role="alert">
            <h1>Questline could not read its accounts</h1>
            <p>{view.message}</p>
            <p className="azu-muted">Nothing was changed. Restore from a backup if it persists.</p>
          </div>
        )}
        {view.kind === 'list' && (
          <AccountList
            state={view.state}
            plusNote={plusNote}
            full={view.state.accounts.length >= (accounts.profileLimit?.() ?? Infinity)}
            onPick={(account) => {
              applyStyle(account.style);
              if (account.hasPassword) {
                setView({ kind: 'unlock', state: view.state, account });
                return;
              }
              void accounts.open(account.id, null).then((r) => {
                if (r.ok) onOpen();
                else setView({ kind: 'error', message: r.message });
              });
            }}
            onAdd={() => {
              setView({ kind: 'create', state: view.state });
            }}
            {...(accounts.lan
              ? {
                  onImport: () => {
                    setView({ kind: 'import', state: view.state });
                  },
                }
              : {})}
          />
        )}
        {view.kind === 'import' && accounts.lan && (
          <ImportProfile
            lan={accounts.lan}
            accounts={accounts}
            state={view.state}
            onDone={onOpen}
            onCancel={() => {
              // Read the list again: an import that got partway may have changed it.
              accounts.state().then(
                (state) => {
                  setView({ kind: state.accounts.length === 0 ? 'create' : 'list', state });
                },
                () => {
                  setView({
                    kind: view.state.accounts.length === 0 ? 'create' : 'list',
                    state: view.state,
                  });
                },
              );
            }}
          />
        )}
        {view.kind === 'unlock' && (
          <Unlock
            account={view.account}
            accounts={accounts}
            onOpen={onOpen}
            onBack={() => {
              setView({ kind: 'list', state: view.state });
            }}
            onForgot={() => {
              setView({ kind: 'reset', state: view.state, account: view.account });
            }}
          />
        )}
        {view.kind === 'reset' && (
          <ResetWithKey
            account={view.account}
            accounts={accounts}
            onDone={onOpen}
            onBack={() => {
              setView({ kind: 'unlock', state: view.state, account: view.account });
            }}
          />
        )}
        {view.kind === 'create' && view.state.accounts.length === 0 && accounts.lan && (
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              setView({ kind: 'import', state: view.state });
            }}
          >
            Already use Questline on another device? Import existing profile
          </button>
        )}
        {view.kind === 'create' && (
          <CreateAccount
            allStyles={allStyles}
            allLooks={allLooks}
            state={view.state}
            accounts={accounts}
            initialAvatar={view.state.accounts.length === 0 ? initialAvatar : { kind: 'none' }}
            onCreated={onOpen}
            {...(view.state.accounts.length > 0
              ? {
                  onCancel: () => {
                    setView({ kind: 'list', state: view.state });
                  },
                }
              : {})}
          />
        )}
      </main>
      {intro && <Intro />}
    </div>
  );
}

function AccountList({
  state,
  plusNote,
  full,
  onPick,
  onAdd,
  onImport,
}: {
  readonly state: AccountsState;
  readonly plusNote: string;
  /** The plan holds no more profiles. */
  readonly full: boolean;
  readonly onPick: (a: AccountProfile) => void;
  readonly onAdd: () => void;
  readonly onImport?: () => void;
}) {
  return (
    <>
      <h1>Who is using Questline?</h1>
      <ul className="azu-account-list">
        {state.accounts.map((a) => (
          <li key={a.id}>
            <button
              type="button"
              className="azu-account"
              onClick={() => {
                onPick(a);
              }}
            >
              <Avatar pref={a.avatar} size="md" />
              <span className="azu-account-names">
                <strong>{a.nickname}</strong>
                <span className="azu-muted">@{a.username}</span>
              </span>
              {a.hasPassword && (
                <span className="azu-lock" aria-label="Needs a password">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="5" y="11" width="14" height="10" rx="2" />
                    <path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" />
                  </svg>
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {full ? (
        <p className="azu-muted">
          The free version has one profile. With Questline Plus you can add more. {plusNote}
        </p>
      ) : (
        <>
          <button type="button" className="azu-outline-button" onClick={onAdd}>
            Add account
          </button>
          {onImport && (
            <button type="button" className="azu-text-button" onClick={onImport}>
              Import existing profile
            </button>
          )}
        </>
      )}
    </>
  );
}

function Unlock({
  account,
  accounts,
  onOpen,
  onBack,
  onForgot,
}: {
  readonly account: AccountProfile;
  readonly accounts: AccountsApi;
  readonly onOpen: () => void;
  readonly onBack: () => void;
  readonly onForgot: () => void;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (busy || password === '') return;
    setBusy(true);
    void accounts.open(account.id, password).then((r) => {
      setBusy(false);
      if (r.ok) {
        onOpen();
        return;
      }
      setPassword('');
      setError(
        r.code === 'locked_out' && r.retryAfterMs !== undefined
          ? `Too many wrong tries. Try again in ${String(Math.ceil(r.retryAfterMs / 1000))} seconds.`
          : r.message,
      );
    });
  };
  return (
    <form className="azu-form" onSubmit={submit}>
      <div className="azu-unlock-head">
        <Avatar pref={account.avatar} size="lg" />
        <h1>{account.nickname}</h1>
        <p className="azu-muted">@{account.username}</p>
      </div>
      <label className="azu-field">
        <span>Password or PIN</span>
        <input
          data-autofocus
          autoFocus
          type="password"
          autoComplete="current-password"
          className="azu-input"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError(null);
          }}
        />
      </label>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <div className="azu-actions">
        <button type="button" className="azu-text-button" onClick={onBack}>
          Back
        </button>
        <button type="submit" className="azu-button" disabled={busy || password === ''}>
          Unlock
        </button>
      </div>
      {account.hasRecoveryKey && accounts.resetPassword && (
        <button type="button" className="azu-text-button" onClick={onForgot}>
          Forgot password? Use your recovery key
        </button>
      )}
    </form>
  );
}

/** Sets a new password with the recovery key. Wrong keys count like wrong passwords. */
function ResetWithKey({
  account,
  accounts,
  onDone,
  onBack,
}: {
  readonly account: AccountProfile;
  readonly accounts: AccountsApi;
  readonly onDone: () => void;
  readonly onBack: () => void;
}) {
  const [key, setKey] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const problem = passwordProblem(next);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (busy || problem || key === '' || !accounts.resetPassword) return;
    setBusy(true);
    void accounts.resetPassword(account.id, key, next).then(async (r) => {
      if (!r.ok) {
        setBusy(false);
        setError(r.message);
        return;
      }
      const opened = await accounts.open(account.id, next);
      setBusy(false);
      if (opened.ok) onDone();
      else setError(opened.message);
    });
  };
  return (
    <form className="azu-form" onSubmit={submit}>
      <h1>Reset password</h1>
      <p className="azu-muted">@{account.username}</p>
      <label className="azu-field">
        <span>Recovery key</span>
        <input
          autoFocus
          className="azu-input azu-mono"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            setError(null);
          }}
        />
      </label>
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
      {next !== '' && problem && <p className="azu-error">{problem}</p>}
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <div className="azu-actions">
        <button type="button" className="azu-text-button" onClick={onBack}>
          Back
        </button>
        <button
          type="submit"
          className="azu-button"
          disabled={busy || key === '' || problem !== null}
        >
          Set password
        </button>
      </div>
    </form>
  );
}

type Step = 'style' | 'name' | 'picture' | 'lock';

const STYLE_CHOICES: readonly { style: UiStyle; name: string; text: string }[] = [
  { style: 'neon', name: 'Neon', text: 'Dark, glowing, cut corners, game-like.' },
  { style: 'minimal', name: 'Minimal', text: 'Calm, rounded and plain. Nothing in the way.' },
];

function CreateAccount({
  state,
  accounts,
  initialAvatar,
  allStyles,
  allLooks,
  onCreated,
  onCancel,
}: {
  readonly allStyles: boolean;
  readonly allLooks: boolean;
  readonly state: AccountsState;
  readonly accounts: AccountsApi;
  readonly initialAvatar: AvatarPref;
  readonly onCreated: () => void;
  readonly onCancel?: () => void;
}) {
  const steps: Step[] = [
    ...(allStyles ? ['style' as const] : []),
    'name',
    'picture',
    ...(accounts.passwords ? ['lock' as const] : []),
  ];
  const [index, setIndex] = useState(0);
  const [style, setStyle] = useState<UiStyle>('neon');
  const [username, setUsername] = useState('');
  const [nickname, setNickname] = useState('');
  const [avatar, setAvatar] = useState<AvatarPref>(initialAvatar);
  const [lock, setLock] = useState(false);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const step = steps[index] ?? 'name';
  // The whole screen previews the chosen style.
  useEffect(() => {
    applyStyle(style);
  }, [style]);
  const first = state.accounts.length === 0;

  const taken = state.accounts.some((a) => a.username === normalizeUsername(username));
  const userError =
    usernameProblem(username) ?? (taken ? 'That username is already used here.' : null);
  const nickError = nicknameProblem(nickname);
  const lockError = !lock
    ? null
    : (passwordProblem(password) ?? (password === again ? null : 'The two do not match.'));
  const stepError = step === 'name' ? (userError ?? nickError) : step === 'lock' ? lockError : null;
  const last = index === steps.length - 1;

  const create = () => {
    setBusy(true);
    void accounts
      .create({ username, nickname, avatar, style, password: lock ? password : null })
      .then((r) => {
        setBusy(false);
        if (r.ok) {
          // A new password gets its recovery key now, while the person still has it in mind.
          if (lock && accounts.createRecoveryKey) setKeyFor(password);
          else onCreated();
          return;
        }
        setError(r.message);
        if (r.code === 'taken' || r.code === 'invalid') setIndex(steps.indexOf('name'));
      });
  };
  const next = (e: SyntheticEvent) => {
    e.preventDefault();
    setTouched(true);
    if (stepError || busy) return;
    setError(null);
    setTouched(false);
    if (last) create();
    else setIndex(index + 1);
  };

  if (keyFor !== null && accounts.createRecoveryKey) {
    return (
      <div className="azu-form">
        <h1>Save your recovery key</h1>
        <RecoveryKeySetup
          create={accounts.createRecoveryKey.bind(accounts)}
          password={keyFor}
          onDone={onCreated}
        />
      </div>
    );
  }

  return (
    <form className="azu-form" onSubmit={next}>
      <p className="azu-muted">
        {first ? 'Set up Questline' : 'New account'} · Step {index + 1} of {steps.length}
      </p>
      {step === 'style' && (
        <>
          <h1>Pick a style</h1>
          <p className="azu-muted">You can change it later in Profile.</p>
          <div className="azu-style-cards" role="radiogroup" aria-label="Style">
            {STYLE_CHOICES.map((c) => (
              <button
                key={c.style}
                type="button"
                role="radio"
                aria-checked={style === c.style}
                className={`azu-style-card is-${c.style}`}
                onClick={() => {
                  setStyle(c.style);
                }}
              >
                <span className="azu-style-sample" aria-hidden="true">
                  <span className="azu-style-sample-bar" />
                  <span className="azu-style-sample-row" />
                  <span className="azu-style-sample-row" />
                  <span className="azu-style-sample-btn" />
                </span>
                <strong>{c.name}</strong>
                <span className="azu-muted">{c.text}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {step === 'name' && (
        <>
          <h1>Who are you?</h1>
          <label className="azu-field">
            <span>Username</span>
            <input
              data-autofocus
              autoFocus
              className="azu-input"
              value={username}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={20}
              placeholder="e.g. neo_99"
              onChange={(e) => {
                setUsername(e.target.value);
                setError(null);
              }}
            />
            <span className="azu-muted">Unique on this device. Letters, digits, _ and . only.</span>
          </label>
          {(touched || username !== '') && userError && <p className="azu-error">{userError}</p>}
          <label className="azu-field">
            <span>Nickname</span>
            <input
              className="azu-input"
              value={nickname}
              maxLength={40}
              placeholder="What Questline calls you"
              onChange={(e) => {
                setNickname(e.target.value);
              }}
            />
          </label>
          {touched && nickError && <p className="azu-error">{nickError}</p>}
        </>
      )}
      {step === 'picture' && (
        <>
          <h1>Pick a picture</h1>
          <p className="azu-muted">
            {allLooks
              ? 'A character, your own photo, or none.'
              : 'Start with one of these three. Levels unlock more avatars and frames as you go. Your own photo comes with Questline Plus.'}
          </p>
          <PictureChooser value={avatar} allLooks={allLooks} onChange={setAvatar} />
        </>
      )}
      {step === 'lock' && (
        <>
          <h1>Lock this account?</h1>
          <p className="azu-muted">
            With a password, Questline asks for it before this account opens, and slows down wrong
            guesses. Forget it and this account cannot be opened in Questline, so keep it safe.
          </p>
          <div className="azu-segmented" role="group" aria-label="Password">
            <button
              type="button"
              aria-pressed={!lock}
              onClick={() => {
                setLock(false);
              }}
            >
              No password
            </button>
            <button
              type="button"
              aria-pressed={lock}
              onClick={() => {
                setLock(true);
              }}
            >
              Use a password
            </button>
          </div>
          {lock && (
            <>
              <label className="azu-field">
                <span>Password or PIN (6 or more characters)</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  className="azu-input"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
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
              {(touched || again !== '') && lockError && <p className="azu-error">{lockError}</p>}
            </>
          )}
        </>
      )}
      {last && first && state.hasEarlierData && (
        <p className="azu-muted">
          The tasks and habits already on this device move into this account.
        </p>
      )}
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
      <div className="azu-actions">
        {index > 0 ? (
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              setError(null);
              setIndex(index - 1);
            }}
          >
            Back
          </button>
        ) : onCancel ? (
          <button type="button" className="azu-text-button" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <span />
        )}
        <button type="submit" className="azu-button" disabled={busy}>
          {last ? 'Create account' : 'Next'}
        </button>
      </div>
    </form>
  );
}
