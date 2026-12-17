import {
  nicknameProblem,
  normalizeUsername,
  parseAvatar,
  parseStyle,
  usernameProblem,
  type AccountProfile,
  type AccountResult,
  type AccountsApi,
  type AccountsState,
  type NewAccount,
} from '@azu/ui';
import type { PrefsPort } from './create-api.js';

const KEY = 'azu.accounts';
const MAX_ACCOUNTS = 20;
/** Database files of deleted accounts, removed by the worker before it opens the next one. */
const DROP_KEY = 'azu.drop-files';
/** Set once the first account's "/azu.sqlite" is deleted, so no new account adopts that name. */
const ROOT_GONE_KEY = 'azu.root-gone';
const FILE = /^\/azu(-[0-9a-f]{32})?\.sqlite$/;

interface Stored {
  readonly profile: AccountProfile;
  /** The OPFS database file. The first account keeps the file that was there before. */
  readonly file: string;
}

interface Registry {
  lastUsed: string | null;
  accounts: Stored[];
}

const fail = (code: string, message: string): AccountResult => ({ ok: false, code, message });

/** Stored text is untrusted. A damaged list is an error, never "no accounts". */
function load(store: PrefsPort): Registry {
  const raw = store.get(KEY);
  if (raw === null) return { lastUsed: null, accounts: [] };
  const v = JSON.parse(raw) as { lastUsed?: unknown; accounts?: unknown };
  if (!Array.isArray(v.accounts)) throw new Error('The account list is damaged.');
  const accounts = v.accounts.map((a: Record<string, unknown>): Stored => {
    const id = a['id'];
    const file = a['file'];
    const username = a['username'];
    const nickname = a['nickname'];
    if (
      typeof id !== 'string' ||
      !/^[0-9a-f]{32}$/.test(id) ||
      (file !== '/azu.sqlite' && file !== `/azu-${id}.sqlite`) ||
      typeof username !== 'string' ||
      usernameProblem(username) !== null ||
      typeof nickname !== 'string' ||
      nicknameProblem(nickname) !== null
    )
      throw new Error('The account list is damaged.');
    return {
      file,
      profile: {
        id,
        username,
        nickname,
        avatar: parseAvatar(a['avatar']),
        style: parseStyle(a['style']),
        hasPassword: false,
        profileId: id,
        hasRecoveryKey: false,
      },
    };
  });
  const lastUsed = typeof v.lastUsed === 'string' ? v.lastUsed : null;
  return { lastUsed, accounts };
}

function save(store: PrefsPort, reg: Registry): void {
  store.set(
    KEY,
    JSON.stringify({
      lastUsed: reg.lastUsed,
      accounts: reg.accounts.map((a) => ({ ...a.profile, file: a.file })),
    }),
  );
}

function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export interface BrowserAccounts extends AccountsApi {
  /** The open account and its database file, once `create` or `open` succeeded. */
  current(): Stored | null;
  /** Files of deleted accounts still to remove; the worker drops them before it opens. */
  pendingDrops(): string[];
  dropsDone(files: readonly string[]): void;
}

function readDrops(store: PrefsPort): string[] {
  try {
    const v: unknown = JSON.parse(store.get(DROP_KEY) ?? '[]');
    return Array.isArray(v)
      ? v.filter((f): f is string => typeof f === 'string' && FILE.test(f))
      : [];
  } catch {
    return [];
  }
}

/**
 * The web app's accounts: names and pictures in local storage, one OPFS database per account.
 * The browser cannot keep a password from someone at the keyboard (the page's own storage is
 * readable from its developer tools), so passwords are offered only in the installed apps.
 */
export function browserAccounts(
  store: PrefsPort,
  opts: { readonly hasEarlierData: boolean; readonly restart: (id?: string) => void },
): BrowserAccounts {
  let open: Stored | null = null;
  const rootGone = () => store.get(ROOT_GONE_KEY) === '1';
  return {
    passwords: false,
    current: () => open,
    pendingDrops: () => readDrops(store),
    dropsDone(files) {
      const left = readDrops(store).filter((f) => !files.includes(f));
      store.set(DROP_KEY, JSON.stringify(left));
    },
    state(): Promise<AccountsState> {
      try {
        const reg = load(store);
        return Promise.resolve({
          accounts: reg.accounts.map((a) => a.profile),
          current: open?.profile.id ?? null,
          lastUsed: reg.lastUsed,
          hasEarlierData: reg.accounts.length === 0 && opts.hasEarlierData && !rootGone(),
        });
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
    },
    create(input: NewAccount): Promise<AccountResult> {
      const reg = load(store);
      const problem = usernameProblem(input.username) ?? nicknameProblem(input.nickname);
      if (problem) return Promise.resolve(fail('invalid', problem));
      if (input.password !== null)
        return Promise.resolve(fail('invalid', 'Passwords are for the Android and Windows apps.'));
      const username = normalizeUsername(input.username);
      if (reg.accounts.some((a) => a.profile.username === username))
        return Promise.resolve(fail('taken', 'That username is already used on this device.'));
      if (reg.accounts.length >= MAX_ACCOUNTS)
        return Promise.resolve(fail('invalid', 'This device has too many accounts.'));
      const id = newId();
      const stored: Stored = {
        file: reg.accounts.length === 0 && !rootGone() ? '/azu.sqlite' : `/azu-${id}.sqlite`,
        profile: {
          id,
          username,
          nickname: input.nickname.trim(),
          avatar: parseAvatar(input.avatar),
          style: input.style,
          hasPassword: false,
          profileId: id,
          hasRecoveryKey: false,
        },
      };
      reg.accounts.push(stored);
      reg.lastUsed = id;
      save(store, reg);
      open = stored;
      return Promise.resolve({ ok: true });
    },
    open(id) {
      const reg = load(store);
      const found = reg.accounts.find((a) => a.profile.id === id);
      if (!found) return Promise.resolve(fail('not_found', 'That account no longer exists.'));
      reg.lastUsed = id;
      save(store, reg);
      open = found;
      return Promise.resolve({ ok: true });
    },
    update(patch) {
      if (!open) return Promise.resolve(fail('locked', 'No account is open.'));
      const id = open.profile.id;
      if (patch.nickname !== undefined && nicknameProblem(patch.nickname))
        return Promise.resolve(fail('invalid', 'Use 1 to 40 characters.'));
      const reg = load(store);
      const idx = reg.accounts.findIndex((a) => a.profile.id === id);
      const found = reg.accounts[idx];
      if (!found) return Promise.resolve(fail('not_found', 'That account no longer exists.'));
      const next: Stored = {
        ...found,
        profile: {
          ...found.profile,
          ...(patch.nickname === undefined ? {} : { nickname: patch.nickname.trim() }),
          ...(patch.avatar === undefined ? {} : { avatar: parseAvatar(patch.avatar) }),
          ...(patch.style === undefined ? {} : { style: patch.style }),
        },
      };
      reg.accounts[idx] = next;
      save(store, reg);
      open = next;
      return Promise.resolve({ ok: true });
    },
    setPassword: () =>
      Promise.resolve(fail('invalid', 'Passwords are for the Android and Windows apps.')),
    deleteAccount(confirm) {
      if (confirm !== 'DELETE') return Promise.resolve(fail('invalid', 'Type DELETE to confirm.'));
      if (!open) return Promise.resolve(fail('locked', 'No account is open.'));
      const id = open.profile.id;
      const reg = load(store);
      const found = reg.accounts.find((a) => a.profile.id === id);
      if (!found) return Promise.resolve(fail('not_found', 'That account no longer exists.'));
      // The file is still open in this tab's worker, so it is queued and removed at the next
      // start, before any database opens. The root name is retired first so it is never reused.
      store.set(DROP_KEY, JSON.stringify([...new Set([...readDrops(store), found.file])]));
      if (found.file === '/azu.sqlite') store.set(ROOT_GONE_KEY, '1');
      reg.accounts = reg.accounts.filter((a) => a.profile.id !== id);
      if (reg.lastUsed === id) reg.lastUsed = null;
      save(store, reg);
      open = null;
      return Promise.resolve({ ok: true });
    },
    switchAccount: opts.restart,
  };
}
