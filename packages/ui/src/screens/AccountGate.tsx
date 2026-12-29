import { useEffect, useState, type SyntheticEvent } from 'react';
import type {
  AccountProfile,
  AccountsApi,
  AccountsState,
  AvatarPref,
  DeviceApi,
  UiStyle,
} from '../api.js';
import {
  nicknameProblem,
  normalizeUsername,
  passwordProblem,
  usernameFor,
  usernameProblem,
} from '../account-rules.js';
import { Avatar, PictureChooser } from '../components/Avatar.js';
import { Intro } from '../components/Intro.js';
import { Logo } from '../components/Logo.js';
import { StylePicker } from '../components/StylePicker.js';
import { DEFAULT_STYLE } from '../looks.js';
import { applyStyle, useBars } from './AppearanceSection.js';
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
  startWith,
  device,
  onOpen,
}: {
  /** Goes straight to this account's password screen, after a switch from the account menu. */
  readonly startWith?: string;
  /** The installed apps' opening, when this is the first screen. It waits for the style. */
  readonly intro?: boolean;
  readonly accounts: AccountsApi;
  /** A picture chosen before accounts existed, offered to the first account. */
  readonly initialAvatar?: AvatarPref;
  /** The phone, whose bars follow the theme here too. */
  readonly device?: Pick<DeviceApi, 'setBarStyle'>;
  readonly onOpen: () => void;
}) {
  const [view, setView] = useState<View>({ kind: 'loading' });
  useBars(device);
  useFieldAboveKeyboard();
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
        {view.kind === 'create' && (
          <CreateAccount
            state={view.state}
            accounts={accounts}
            initialAvatar={view.state.accounts.length === 0 ? initialAvatar : { kind: 'none' }}
            onCreated={onOpen}
            {...(view.state.accounts.length > 0
              ? {
                  onCancel: () => {
                    // The first page tries styles on, so put back the one from before.
                    const last = view.state.accounts.find((a) => a.id === view.state.lastUsed);
                    applyStyle(last?.style ?? DEFAULT_STYLE);
                    setView({ kind: 'list', state: view.state });
                  },
                }
              : accounts.lan
                ? {
                    onImport: () => {
                      setView({ kind: 'import', state: view.state });
                    },
                  }
                : {})}
          />
        )}
      </main>
      {intro && (view.kind === 'loading' ? <div className="azu-intro" /> : <Intro />)}
    </div>
  );
}

function AccountList({
  state,
  onPick,
  onAdd,
  onImport,
}: {
  readonly state: AccountsState;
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
      <button type="button" className="azu-outline-button" onClick={onAdd}>
        Add account
      </button>
      {onImport && (
        <button type="button" className="azu-text-button" onClick={onImport}>
          Import existing profile
        </button>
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

/**
 * Android lays the keyboard over the page and only sets --azu-keyboard, so the browser doesn't
 * know that the field being typed in is covered. How far to scroll is the field's scroll margin.
 */
function useFieldAboveKeyboard() {
  useEffect(() => {
    const root = document.documentElement;
    const reveal = () => {
      const field = document.activeElement;
      const keyboard = parseFloat(root.style.getPropertyValue('--azu-keyboard')) || 0;
      if (keyboard > 0 && field instanceof HTMLInputElement) {
        // Not 'nearest': Android's web view takes a covered field for a visible one.
        field.scrollIntoView({ block: 'end' });
      }
    };
    const watch = new MutationObserver(reveal);
    watch.observe(root, { attributes: true, attributeFilter: ['style'] });
    document.addEventListener('focusin', reveal);
    document.addEventListener('input', reveal);
    return () => {
      watch.disconnect();
      document.removeEventListener('focusin', reveal);
      document.removeEventListener('input', reveal);
    };
  }, []);
}

type Step = 'style' | 'name' | 'picture' | 'lock';

function CreateAccount({
  state,
  accounts,
  initialAvatar,
  onCreated,
  onCancel,
  onImport,
}: {
  readonly state: AccountsState;
  readonly accounts: AccountsApi;
  readonly initialAvatar: AvatarPref;
  readonly onCreated: () => void;
  readonly onCancel?: () => void;
  /** First device only: take a profile over from another device instead. */
  readonly onImport?: () => void;
}) {
  const steps: Step[] = [
    'style',
    'name',
    'picture',
    ...(accounts.passwords ? ['lock' as const] : []),
  ];
  const [index, setIndex] = useState(0);
  const [style, setStyle] = useState<UiStyle>(DEFAULT_STYLE);
  /** Null follows the nickname. */
  const [ownUsername, setUsername] = useState<string | null>(null);
  const [nickname, setNickname] = useState('');
  const [avatar, setAvatar] = useState<AvatarPref>(initialAvatar);
  const [lock, setLock] = useState(false);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const step = steps[index] ?? 'style';
  // The whole screen previews the chosen style.
  useEffect(() => {
    applyStyle(style);
  }, [style]);
  const first = state.accounts.length === 0;

  const username =
    ownUsername ??
    usernameFor(
      nickname,
      state.accounts.map((a) => a.username),
    );
  const taken = state.accounts.some((a) => a.username === normalizeUsername(username));
  const userError =
    usernameProblem(username) ?? (taken ? 'That username is already used here.' : null);
  const nickError = nicknameProblem(nickname);
  const lockError = !lock
    ? null
    : (passwordProblem(password) ?? (password === again ? null : 'The two do not match.'));
  const stepError = step === 'name' ? (nickError ?? userError) : step === 'lock' ? lockError : null;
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
        {!first && 'New account · '}Step {index + 1} of {steps.length}
      </p>
      {step === 'style' && (
        <>
          <h1>{first ? 'Welcome to Questline' : 'Pick a style'}</h1>
          <p className="azu-muted">
            {first ? 'Which style do you like?' : 'You can change it later in Settings.'}
          </p>
          <StylePicker value={style} onPick={setStyle} />
          {first && <p className="azu-muted">You can change it later in Settings.</p>}
        </>
      )}
      {step === 'name' && (
        <>
          <h1>{first ? 'What should we call you?' : 'Who is this for?'}</h1>
          <label className="azu-field">
            <span>Your name</span>
            <input
              data-autofocus
              autoFocus
              className="azu-input"
              value={nickname}
              maxLength={40}
              placeholder="Or a nickname"
              onChange={(e) => {
                setNickname(e.target.value);
                setError(null);
              }}
            />
          </label>
          {touched && nickError && (
            <p className="azu-error">{nickname.trim() === '' ? 'Type a name first.' : nickError}</p>
          )}
          {ownUsername === null ? (
            nickname.trim() !== '' && (
              <p className="azu-muted">
                Your username on this device is @{username}.{' '}
                <button
                  type="button"
                  className="azu-text-button"
                  onClick={() => {
                    setUsername(username);
                  }}
                >
                  Change
                </button>
              </p>
            )
          ) : (
            <>
              <label className="azu-field">
                <span>Username</span>
                <input
                  autoFocus
                  className="azu-input"
                  value={ownUsername}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={20}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    setError(null);
                  }}
                />
                <span className="azu-muted">
                  Use the same one on every device you sync. Letters, digits, _ and . only.
                </span>
              </label>
              {userError && <p className="azu-error">{userError}</p>}
            </>
          )}
        </>
      )}
      {step === 'picture' && (
        <>
          <h1>Pick a picture</h1>
          <p className="azu-muted">
            One of these three, your own photo, or none. You get more at higher levels.
          </p>
          <PictureChooser value={avatar} onChange={setAvatar} />
        </>
      )}
      {step === 'lock' && (
        <>
          <h1>Lock it with a password?</h1>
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
      <div className="azu-actions azu-gate-next">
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
        ) : onImport ? (
          <button type="button" className="azu-text-button" onClick={onImport}>
            Import profile
          </button>
        ) : (
          <span />
        )}
        <button type="submit" className="azu-button" disabled={busy}>
          {last ? 'Start' : 'Next'}
        </button>
      </div>
    </form>
  );
}
