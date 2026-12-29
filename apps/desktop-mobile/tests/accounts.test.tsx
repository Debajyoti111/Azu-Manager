import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { browserAccounts, memoryPrefs } from '@azu/app-shell';
import {
  AccountGate,
  AzuApp,
  type AccountResult,
  type AccountsApi,
  type NewAccount,
} from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const newAccount = (over: Partial<NewAccount> = {}): NewAccount => ({
  username: 'Neo_99',
  nickname: 'Neo',
  avatar: { kind: 'preset', id: 'kira' },
  style: 'minimal',
  password: null,
  ...over,
});

describe('browser account list', () => {
  it('gives each account its own database file and keeps usernames unique', async () => {
    const prefs = memoryPrefs();
    const accounts = browserAccounts(prefs, { hasEarlierData: true, restart: () => undefined });
    expect((await accounts.state()).hasEarlierData).toBe(true);

    expect(await accounts.create(newAccount())).toEqual({ ok: true });
    const first = accounts.current();
    expect(first?.file).toBe('/azu.sqlite');
    expect(first?.profile.username).toBe('neo_99');

    const again = await accounts.create(newAccount({ username: 'NEO_99' }));
    expect(again.ok).toBe(false);
    expect(!again.ok && again.code).toBe('taken');

    expect((await accounts.create(newAccount({ username: 'trin' }))).ok).toBe(true);
    expect(accounts.current()?.file).toMatch(/^\/azu-[0-9a-f]{32}\.sqlite$/);

    // A fresh page reads the same list back.
    const reread = browserAccounts(prefs, { hasEarlierData: true, restart: () => undefined });
    const state = await reread.state();
    expect(state.accounts.map((a) => a.username)).toEqual(['neo_99', 'trin']);
    expect(state.hasEarlierData).toBe(false);
    expect(state.lastUsed).toBe(state.accounts[1]?.id);
  });

  it('refuses passwords and bad names, and treats a damaged list as an error', async () => {
    const prefs = memoryPrefs();
    const accounts = browserAccounts(prefs, { hasEarlierData: false, restart: () => undefined });
    expect((await accounts.create(newAccount({ password: 'secret1' }))).ok).toBe(false);
    expect((await accounts.create(newAccount({ username: 'a b' }))).ok).toBe(false);
    expect((await accounts.create(newAccount({ nickname: '  ' }))).ok).toBe(false);

    prefs.set('azu.accounts', '{"accounts":[{"id":"../x","file":"/etc"}]}');
    await expect(accounts.state()).rejects.toThrow('damaged');
  });
});

function fakeAccounts(created: NewAccount[], opened: [string, string | null][]): AccountsApi {
  const ok = (): Promise<AccountResult> => Promise.resolve({ ok: true });
  return {
    passwords: true,
    state: () =>
      Promise.resolve({
        accounts: [
          {
            id: 'a1',
            username: 'locked',
            nickname: 'Locked one',
            avatar: { kind: 'none' },
            style: 'neon',
            hasPassword: true,
            profileId: 'fedcba9876543210fedcba9876543210',
            hasRecoveryKey: false,
          },
        ],
        current: null,
        lastUsed: 'a1',
        hasEarlierData: false,
      }),
    create: (input) => {
      created.push(input);
      return ok();
    },
    open: (id, password) => {
      opened.push([id, password]);
      return Promise.resolve(
        password === 'right-one'
          ? { ok: true }
          : { ok: false, code: 'wrong_password', message: 'That password is not right.' },
      );
    },
    update: ok,
    setPassword: ok,
    switchAccount: () => undefined,
  };
}

describe('account screen', () => {
  it('asks for the password of a locked account', async () => {
    const opened: [string, string | null][] = [];
    let entered = false;
    render(
      <AccountGate
        accounts={fakeAccounts([], opened)}
        onOpen={() => {
          entered = true;
        }}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Locked one/ }));
    const field = await screen.findByLabelText('Password or PIN');
    fireEvent.change(field, { target: { value: 'wrong-one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByText('That password is not right.');
    expect(entered).toBe(false);

    fireEvent.change(field, { target: { value: 'right-one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByRole('button', { name: 'Unlock' });
    await new Promise((r) => setTimeout(r, 0));
    expect(entered).toBe(true);
    expect(opened).toEqual([
      ['a1', 'wrong-one'],
      ['a1', 'right-one'],
    ]);
  });

  it('creates an account with style, names, picture and password', async () => {
    const created: NewAccount[] = [];
    render(<AccountGate accounts={fakeAccounts(created, [])} onOpen={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add account' }));

    fireEvent.click(await screen.findByRole('radio', { name: /Minimal/ }));
    expect(document.documentElement.dataset['style']).toBe('minimal');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    fireEvent.change(await screen.findByLabelText('Your name'), {
      target: { value: 'Trin' },
    });
    // A username is made from the name; it can be changed.
    expect(screen.getByText(/@trin\b/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText(/^Username/), { target: { value: 'locked' } });
    expect(await screen.findByText('That username is already used here.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Username/), { target: { value: 'trinity' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    fireEvent.click(await screen.findByRole('button', { name: /Kira/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Use a password' }));
    fireEvent.change(screen.getByLabelText(/Password or PIN/), { target: { value: '271828' } });
    fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: '271829' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByText('The two do not match.')).toBeTruthy();
    expect(created).toEqual([]);

    fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: '271828' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(created).toEqual([
      {
        username: 'trinity',
        nickname: 'Trin',
        avatar: { kind: 'preset', id: 'kira' },
        style: 'minimal',
        password: '271828',
      },
    ]);
  });

  it('starts with the style on a new device', async () => {
    const accounts = {
      ...fakeAccounts([], []),
      state: () =>
        Promise.resolve({ accounts: [], lastUsed: null, current: null, hasEarlierData: false }),
    };
    render(<AccountGate accounts={accounts} onOpen={() => undefined} />);
    expect(await screen.findByRole('heading', { name: 'Welcome to Questline' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Neon/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Your name'));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('radio', { name: /Neon/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('scrolls a field that the keyboard covers into sight', async () => {
    const page = document.documentElement;
    render(<AccountGate accounts={fakeAccounts([], [])} onOpen={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    const field = screen.getByLabelText('Your name');
    // jsdom has no layout: a field at the foot of the page that follows the scrolling.
    field.getBoundingClientRect = () => new DOMRect(0, innerHeight - 60 - page.scrollTop, 300, 48);
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: page });
    try {
      page.style.setProperty('--azu-keyboard', '300px');
      await waitFor(() => {
        expect(field.getBoundingClientRect().bottom).toBeLessThan(innerHeight - 300);
      });
    } finally {
      page.style.removeProperty('--azu-keyboard');
      Reflect.deleteProperty(document, 'scrollingElement');
      page.scrollTop = 0;
    }
  });

  it('puts the style from before back when a new account is cancelled', async () => {
    render(<AccountGate accounts={fakeAccounts([], [])} onOpen={() => undefined} />);
    const add = await screen.findByRole('button', { name: 'Add account' });
    const before = document.documentElement.dataset['style'];
    fireEvent.click(add);
    const other = before === 'paper' ? /The Line/ : /Squared Paper/;
    fireEvent.click(await screen.findByRole('radio', { name: other }));
    expect(document.documentElement.dataset['style']).not.toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.documentElement.dataset['style']).toBe(before);
  });
});

describe('account menu', () => {
  it('lists the other profiles, switches to one, and opens Settings', async () => {
    const env = await testApi();
    const switched: (string | undefined)[] = [];
    const accounts: AccountsApi = {
      ...fakeAccounts([], []),
      switchAccount: (id) => {
        switched.push(id);
      },
    };
    render(<AzuApp api={{ ...env.api, accounts }} appVersion="t" />);

    fireEvent.click(await screen.findByRole('button', { name: /Profiles and settings/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Locked one/ }));
    expect(switched).toEqual(['a1']);

    fireEvent.click(screen.getByRole('button', { name: /Profiles and settings/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add account' }));
    expect(switched).toEqual(['a1', undefined]);

    fireEvent.click(screen.getByRole('button', { name: /Profiles and settings/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Appearance' })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('delete profile', () => {
  it('needs DELETE typed and the password, then restarts at the list', async () => {
    const env = await testApi();
    const calls: [string, string | null][] = [];
    const switched: (string | undefined)[] = [];
    const accounts: AccountsApi = {
      ...fakeAccounts([], []),
      deleteAccount: (confirm, password) => {
        calls.push([confirm, password]);
        return Promise.resolve(
          password === 'right-one'
            ? { ok: true }
            : { ok: false, code: 'wrong_password', message: 'That password is not right.' },
        );
      },
      switchAccount: (id) => {
        switched.push(id);
      },
    };
    const api = {
      ...env.api,
      accounts,
      profile: () => ({ ...env.api.profile(), hasPassword: true }),
    };
    render(<AzuApp api={api} appVersion="t" />);
    fireEvent.click(await screen.findByRole('button', { name: /Profiles and settings/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete profile' }));

    const dialog = await screen.findByRole('alertdialog');
    const go = within(dialog).getByRole('button', { name: 'Delete profile' });
    const word = within(dialog).getByLabelText(/to confirm/);
    const password = within(dialog).getByLabelText('Password');
    fireEvent.change(word, { target: { value: 'delete' } });
    fireEvent.change(password, { target: { value: 'wrong' } });
    expect((go as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(word, { target: { value: 'DELETE' } });
    expect((go as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(go);
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(switched).toEqual([]);

    fireEvent.change(password, { target: { value: 'right-one' } });
    fireEvent.click(go);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([
      ['DELETE', 'wrong'],
      ['DELETE', 'right-one'],
    ]);
    expect(switched).toEqual([undefined]);
  });

  it('retires a deleted browser profile and queues its file for removal', async () => {
    const prefs = memoryPrefs();
    const accounts = browserAccounts(prefs, { hasEarlierData: true, restart: () => undefined });
    await accounts.create(newAccount());
    expect((await accounts.deleteAccount?.('delete', null))?.ok).toBe(false);
    expect(await accounts.deleteAccount?.('DELETE', null)).toEqual({ ok: true });
    expect((await accounts.state()).accounts).toEqual([]);
    expect(accounts.pendingDrops()).toEqual(['/azu.sqlite']);
    // The old file's name is never handed out again, so nothing adopts its data.
    expect((await accounts.state()).hasEarlierData).toBe(false);
    await accounts.create(newAccount({ username: 'trin' }));
    expect(accounts.current()?.file).toMatch(/^\/azu-[0-9a-f]{32}\.sqlite$/);
    accounts.dropsDone(['/azu.sqlite']);
    expect(accounts.pendingDrops()).toEqual([]);
  });
});

describe('import existing profile', () => {
  const peer = (profileId: string, username: string) => ({
    ok: true as const,
    value: {
      profileId,
      username,
      deviceName: 'Pixel',
      import: false,
      fingerprint: 'AAAA',
      myFingerprint: 'BBBB',
      link: 'none' as const,
    },
  });
  const lan = (
    p: ReturnType<typeof peer>,
    received: string[],
  ): NonNullable<AccountsApi['lan']> => ({
    canScan: true,
    showCode: () => Promise.reject(new Error('a phone scans')),
    waitForPeer: () => Promise.reject(new Error('a phone scans')),
    scan: () => Promise.resolve('azu-sync:1;a=192.168.1.2:4000;c=00;k=00'),
    connect: () => Promise.resolve(p),
    stop: () => Promise.resolve(),
    receiveProfile: (password) => {
      received.push(password);
      return Promise.resolve({
        ok: true,
        value: { moved: { projects: 1, tasks: 3, habits: 2, notes: 0 }, link: 'received' },
      });
    },
    shareLink: () => Promise.reject(new Error('not used by an import')),
    takeLink: () => Promise.reject(new Error('not used by an import')),
    keepLink: () => Promise.reject(new Error('not used by an import')),
  });

  it('refuses the same username with a different profileId', async () => {
    const received: string[] = [];
    const accounts = {
      ...fakeAccounts([], []),
      lan: lan(peer('0123456789abcdef0123456789abcdef', 'locked'), received),
    };
    render(<AccountGate accounts={accounts} onOpen={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import existing profile' }));
    fireEvent.click(screen.getByRole('button', { name: 'Scan code' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'A similar profile already exists on this device',
    );
    expect(received).toEqual([]);
  });

  it("asks before keeping the sending device's storage", async () => {
    const kept: boolean[] = [];
    const base = lan(peer('0123456789abcdef0123456789abcdef', 'trin'), []);
    const accounts: AccountsApi = {
      ...fakeAccounts([], []),
      lan: {
        ...base,
        receiveProfile: () =>
          Promise.resolve({
            ok: true,
            value: {
              moved: { projects: 1, tasks: 3, habits: 2, notes: 0 },
              link: { provider: 'Supabase', project: 'https://x.supabase.co', account: 'a@b.test' },
            },
          }),
        keepLink: (keep) => {
          kept.push(keep);
          return Promise.resolve({ ok: true, value: 'none' });
        },
      },
      createRecoveryKey: () =>
        Promise.resolve({ ok: true, value: 'ABCDE-FGHJK-MNPQR-STVWX-YZ012' }),
    };
    render(<AccountGate accounts={accounts} onOpen={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Import existing profile' }));
    fireEvent.click(screen.getByRole('button', { name: 'Scan code' }));
    fireEvent.change(await screen.findByLabelText('New password or PIN'), {
      target: { value: 'new-secret' },
    });
    fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: 'new-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await screen.findByText('https://x.supabase.co');
    expect(screen.getByText(/a@b\.test/)).toBeTruthy();
    expect(kept).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Do not use it' }));
    await screen.findByText('Imported @trin from Pixel');
    expect(kept).toEqual([false]);
  });

  it('imports a new profile after a new password, then asks for a recovery key', async () => {
    const received: string[] = [];
    const accounts: AccountsApi = {
      ...fakeAccounts([], []),
      lan: lan(peer('0123456789abcdef0123456789abcdef', 'trin'), received),
      createRecoveryKey: () =>
        Promise.resolve({ ok: true, value: 'ABCDE-FGHJK-MNPQR-STVWX-YZ012' }),
    };
    let opened = false;
    render(
      <AccountGate
        accounts={accounts}
        onOpen={() => {
          opened = true;
        }}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Import existing profile' }));
    fireEvent.click(screen.getByRole('button', { name: 'Scan code' }));
    fireEvent.change(await screen.findByLabelText('New password or PIN'), {
      target: { value: 'new-secret' },
    });
    fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: 'new-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    // What arrived, and what is left to do for online sync.
    await screen.findByText('Imported @trin from Pixel');
    expect(screen.getByText('Received 3 tasks, 2 habits, 1 project, 0 notes.')).toBeTruthy();
    expect(screen.getByText(/sign in to the same storage account/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Make my recovery key' }));
    await screen.findByText('ABCDE-FGHJK-MNPQR-STVWX-YZ012');
    const go = screen.getByRole('button', { name: 'Continue' });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    const confirm = screen.getByLabelText('Paste the key here to confirm you saved it');
    fireEvent.change(confirm, { target: { value: 'abcde-fghjk' } });
    expect((go as HTMLButtonElement).disabled).toBe(true);
    // Spaces and case do not matter, so a typed copy counts too.
    fireEvent.change(confirm, { target: { value: 'abcdefghjk mnpqr stvwx yz012' } });
    expect((go as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(go);
    expect(received).toEqual(['new-secret']);
    expect(opened).toBe(true);
  });
});

describe('the phone’s own bars', () => {
  afterEach(() => {
    delete document.documentElement.dataset['theme'];
  });

  it('follow the app’s theme before a profile is open', async () => {
    const styles: boolean[] = [];
    const device = {
      setBarStyle: (dark: boolean) => {
        styles.push(dark);
        return Promise.resolve();
      },
    };
    document.documentElement.dataset['theme'] = 'dark';
    render(
      <AccountGate accounts={fakeAccounts([], [])} device={device} onOpen={() => undefined} />,
    );
    await screen.findByText('Locked one');
    expect(styles.at(-1)).toBe(true);
    document.documentElement.dataset['theme'] = 'light';
    await waitFor(() => {
      expect(styles.at(-1)).toBe(false);
    });
  });
});
