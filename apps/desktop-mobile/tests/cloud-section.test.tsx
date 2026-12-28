// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  AppProvider,
  AzuApp,
  CloudSection,
  ConfirmProvider,
  DeveloperSection,
  type CloudSyncApi,
  type CloudView,
} from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);
// jsdom has no layout and so no scrolling.
HTMLElement.prototype.scrollIntoView = () => undefined;

const counts = (tasks: number) => ({ projects: 0, tasks, notes: 0, newestChangeUtc: null });

function fake(initial: CloudView, over: Partial<CloudSyncApi> = {}) {
  const calls: string[] = [];
  const ok = (name: string) => {
    calls.push(name);
    return Promise.resolve({ ok: true as const });
  };
  const cloud: CloudSyncApi = {
    view: () => initial,
    subscribe: () => () => undefined,
    onRemoteRows: () => () => undefined,
    connect: () => ok('connect'),
    cancel: () => Promise.resolve(),
    lookup: () => Promise.resolve({ ok: true, value: true }),
    unlock: () =>
      Promise.resolve({
        ok: true,
        value: { mine: counts(2), theirs: counts(3), canReplace: true },
      }),
    takeOver: () => Promise.resolve({ ok: false, code: 'not_ready', message: 'no' }),
    finish: (choice) => ok(`finish:${choice}`),
    syncNow: () => ok('syncNow'),
    check: () => Promise.resolve(),
    setAutoSync: (on) => calls.push(`auto:${String(on)}`),
    dismissNote: () => undefined,
    addDeviceCode: (password) => {
      calls.push(`code:${password}`);
      return Promise.resolve({
        ok: true,
        value: { code: 'AB12-CD34-EF56-GH78', expiresAtUtc: 1 },
      });
    },
    disconnect: () => ok('disconnect'),
    deleteData: (confirm, password) => ok(`delete:${confirm}:${String(password)}`),
    setupText: () => Promise.resolve({ ok: true, value: { sql: 'SQL', rules: 'RULES' } }),
    sendCode: () => ok('sendCode'),
    connectProject: (project) => {
      calls.push(`project:${project.provider}`);
      return Promise.resolve({ ok: true, value: { move: false } });
    },
    prepareMove: (skipOld) => {
      calls.push(`move:${String(skipOld)}`);
      return Promise.resolve({ ok: true, value: { kind: 'done', othersTold: true } });
    },
    unlockMove: () => Promise.resolve({ ok: true, value: { kind: 'done', othersTold: true } }),
    completeMove: () => Promise.resolve({ ok: true, value: { kind: 'done', othersTold: true } }),
    keepCurrent: () => ok('keep'),
    newSyncKey: () => Promise.resolve({ ok: true, value: 'SU-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE' }),
    changeKey: (password) => {
      calls.push(`change:${password}`);
      return Promise.resolve({ ok: true, value: 'SU-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE' });
    },
    confirmKey: () => {
      calls.push('confirmKey');
      return Promise.resolve({ ok: true, value: 'pending' });
    },
    replaceExposedKey: () => ok('exposed'),
    checkKey: () => Promise.resolve({ ok: true, value: false }),
    dismissKeyNotice: () => calls.push('dismissNotice'),
    dismissKeyPrompt: () => calls.push('dismissPrompt'),
    ...over,
  };
  return { cloud, calls };
}

async function show(cloud: CloudSyncApi, locked = true) {
  const { api } = await testApi();
  const profile = { ...api.profile(), hasPassword: locked, hasRecoveryKey: locked };
  render(
    <AppProvider api={{ ...api, cloud, profile: () => profile }} now={() => 0}>
      <CloudSection />
    </AppProvider>,
  );
}

const click = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const enterCode = async () => {
  click('Finish setup');
  const input = await screen.findByLabelText('Code from your other device');
  fireEvent.change(input, { target: { value: 'ABCD' } });
  click('Continue');
};
const setup: CloudView = { state: 'setup', account: 'me@example.test' };
const ready = (over: Partial<Extract<CloudView, { state: 'ready' }>> = {}): CloudView => ({
  state: 'ready',
  account: 'me@example.test',
  syncing: false,
  activity: null,
  lastSyncedUtc: null,
  error: null,
  pending: 0,
  autoSync: false,
  note: null,
  ...over,
});

describe('CloudSection', () => {
  it('is absent in a build without cloud sync', async () => {
    await show(fake({ state: 'unavailable' }).cloud);
    expect(screen.queryByText('Google Drive sync')).toBeNull();
  });

  it('offers one action when not signed in', async () => {
    const { cloud, calls } = fake({ state: 'disconnected' });
    await show(cloud);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    click('Sign in with Google');
    await waitFor(() => {
      expect(calls).toEqual(['connect']);
    });
  });

  it('asks a profile from another device to sign in to the same account', async () => {
    const { cloud } = fake({ state: 'signin_needed', account: 'me@example.test' });
    await show(cloud);
    expect(screen.getByText('Use me@example.test')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sync with Drive' })).toBeNull();
  });

  it('says why another Google account was refused', async () => {
    const message = 'This profile syncs with me@example.test. Try again and pick that account.';
    const { cloud } = fake(
      { state: 'signin_needed', account: 'me@example.test' },
      { connect: () => Promise.resolve({ ok: false, code: 'wrong_account', message }) },
    );
    await show(cloud);
    click('Sign in with Google');
    await screen.findByText(message);
    expect(screen.getByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
  });

  it('asks for a password first on an open profile', async () => {
    await show(fake(setup).cloud, false);
    expect(screen.queryByRole('button', { name: 'Finish setup' })).toBeNull();
    expect(screen.getByText(/Set a password for this profile first/)).toBeTruthy();
  });

  it('shows a profile without a password one next step, and no Disconnect', async () => {
    const { cloud, calls } = fake({ state: 'disconnected' });
    await show(cloud, false);
    expect(screen.queryByText(/Signed in as/)).toBeNull();
    expect(screen.queryByText('Disconnect')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in with Google' })).toBeNull();
    // The button opens the password form that Account has higher up in Settings.
    const target = document.body.appendChild(document.createElement('button'));
    target.id = 'azu-set-password';
    let opened = 0;
    target.addEventListener('click', () => (opened += 1));
    click('Set a password');
    target.remove();
    expect(opened).toBe(1);
    expect(calls).toEqual([]);
  });

  it('shows a new sync key once and waits for it to be saved', async () => {
    const tried: string[] = [];
    const { cloud } = fake(setup, {
      lookup: () => Promise.resolve({ ok: true, value: false }),
      unlock: (secret) => {
        tried.push(secret);
        return Promise.resolve({ ok: false, code: 'offline', message: 'No internet.' });
      },
    });
    await show(cloud);
    click('Finish setup');
    const input = await screen.findByLabelText('Paste the sync key to confirm you saved it');
    const on = screen.getByRole<HTMLButtonElement>('button', { name: 'Turn sync on' });
    fireEvent.change(input, { target: { value: 'SU-WRONG' } });
    expect(on.disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'su aaaaa bbbbb ccccc ddddd eeeee' } });
    fireEvent.click(on);
    await screen.findByText('No internet.');
    expect(tried).toEqual(['SU-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE']);
  });

  it('changes the sync key after the password, and never claims success early', async () => {
    const { cloud, calls } = fake(ready({ keyState: 'active' }));
    await show(cloud);
    click('Change sync key');
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'pw' } });
    click('Make a new sync key');
    const input = await screen.findByLabelText('Paste the sync key to confirm you saved it');
    expect(calls).toEqual(['change:pw']);
    fireEvent.change(input, { target: { value: 'SU-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE' } });
    click('Use this key');
    await screen.findByText(/takes effect at the next successful sync/);
    expect(screen.queryByText(/is active/)).toBeNull();
  });

  it('asks once to make a sync key, and tells about one that lost', async () => {
    const { cloud, calls } = fake(ready({ keyState: 'none', keyPrompt: true, keyNotice: 'lost' }));
    await show(cloud);
    click('Not now');
    click('OK');
    expect(calls).toEqual(['dismissPrompt', 'dismissNotice']);
  });

  it('offers to move or keep when another storage is signed in', async () => {
    const { cloud, calls } = fake(ready({ switchingTo: 'supabase' }));
    await show(cloud);
    expect(screen.queryByRole('button', { name: 'Sync with Drive' })).toBeNull();
    click('Keep Google Drive');
    click('Move to Supabase (copy my data there)');
    await screen.findByText(/Your data is still in Google Drive/);
    expect(calls).toEqual(['keep', 'move:false']);
  });

  it('names the storage in use', async () => {
    await show(fake(ready({ provider: 'firebase' })).cloud);
    expect(screen.getByText('Firebase sync')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sync with Firebase' })).toBeTruthy();
  });

  it('shows the consent screen when both sides have data', async () => {
    const { cloud, calls } = fake(setup);
    await show(cloud);
    await enterCode();
    await screen.findByText('Both have data');
    expect(calls).toEqual([]);
    click('Merge (recommended)');
    await waitFor(() => {
      expect(calls).toEqual(['finish:merge']);
    });
  });

  it('does not offer to replace Drive after unlocking with a code', async () => {
    const { cloud } = fake(setup, {
      unlock: () =>
        Promise.resolve({
          ok: true,
          value: { mine: counts(2), theirs: counts(3), canReplace: false },
        }),
    });
    await show(cloud);
    await enterCode();
    await screen.findByText('Both have data');
    expect(screen.queryByRole('button', { name: "Keep this device's data" })).toBeNull();
  });

  it('asks once more before deleting what is in Google Drive', async () => {
    const { cloud, calls } = fake(setup);
    await show(cloud);
    await enterCode();
    await screen.findByText('Both have data');
    click("Keep this device's data");
    expect(screen.getByText(/What is in Google Drive now is deleted/)).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('confirms the first upload', async () => {
    const { cloud, calls } = fake(setup, {
      unlock: () =>
        Promise.resolve({
          ok: true,
          value: { mine: counts(2), theirs: counts(0), canReplace: true },
        }),
    });
    await show(cloud);
    await enterCode();
    await screen.findByText(/Upload 2 items/);
    expect(calls).toEqual([]);
  });

  it('keeps asking after a wrong code', async () => {
    const { cloud } = fake(setup, {
      unlock: () => Promise.resolve({ ok: false, code: 'wrong_key', message: 'Wrong code.' }),
    });
    await show(cloud);
    await enterCode();
    await screen.findByText('Wrong code.');
    expect(screen.getByLabelText('Code from your other device')).toBeTruthy();
  });

  it('shows the pending count with the upload button', async () => {
    const { cloud, calls } = fake(ready({ pending: 3 }));
    await show(cloud);
    expect(screen.getByText('3 changes not synced')).toBeTruthy();
    click('Sync with Drive');
    expect(calls).toEqual(['syncNow']);
  });

  it('shows upload progress while batches go out', async () => {
    const activity = { phase: 'upload', done: 2, total: 5 } as const;
    await show(fake(ready({ syncing: true, activity })).cloud);
    const bar = screen.getByRole('progressbar', { name: 'Uploading' });
    expect(bar.getAttribute('aria-valuenow')).toBe('2');
    expect(screen.getByText('2 of 5')).toBeTruthy();
  });

  it('shows an open-ended bar while downloading', async () => {
    await show(fake(ready({ syncing: true, activity: { phase: 'download' } })).cloud);
    const bar = screen.getByRole('progressbar', { name: 'Downloading' });
    expect(bar.getAttribute('aria-valuenow')).toBeNull();
  });

  it('has Auto-sync off until it is switched on', async () => {
    const { cloud, calls } = fake(ready());
    await show(cloud);
    const toggle = screen.getByRole('switch');
    expect((toggle as HTMLInputElement).checked).toBe(false);
    fireEvent.click(toggle);
    expect(calls).toEqual(['auto:true']);
  });

  it.each([
    ['offline', 'No internet connection. Sync will try again.'],
    ['rate_limited', 'Google Drive is busy. Try again in 2 min.'],
    ['quota', 'Your Google Drive is full. Free some space, then sync again.'],
  ])('shows the %s error with the upload button', async (code, message) => {
    const { cloud } = fake(ready({ error: { code, message } }));
    await show(cloud);
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.getByRole('button', { name: 'Sync with Drive' })).toBeTruthy();
  });

  it('offers a new sign-in after a 401', async () => {
    const { cloud, calls } = fake(
      ready({ error: { code: 'unauthorized', message: 'Sign in to Google again.' } }),
    );
    await show(cloud);
    click('Sign in again');
    await waitFor(() => {
      expect(calls).toEqual(['connect']);
    });
  });

  it('shows an add-device code only after the password', async () => {
    const { cloud, calls } = fake(ready());
    await show(cloud);
    click('Add a device');
    expect(calls).toEqual([]);
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'hunter22' } });
    click('Show code');
    await screen.findByText('AB12-CD34-EF56-GH78');
    expect(calls).toEqual(['code:hunter22']);
  });

  it('disconnects only after a confirmation', async () => {
    const { cloud, calls } = fake(ready());
    await show(cloud);
    click('Disconnect');
    expect(calls).toEqual([]);
    click('Disconnect');
    await waitFor(() => {
      expect(calls).toEqual(['disconnect']);
    });
  });

  it('deletes the online copy only after DELETE and the password', async () => {
    const { cloud, calls } = fake(ready());
    await show(cloud);
    click('Delete online data');
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/Everything on this device stays/)).toBeTruthy();
    const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Delete online data' });
    fireEvent.change(dialog.getByLabelText(/to confirm/), { target: { value: 'DELETE' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Password'), { target: { value: 'pass' } });
    fireEvent.click(confirm);
    expect(await screen.findByText(/Your data in Google Drive is deleted/)).toBeTruthy();
    expect(calls).toEqual(['delete:DELETE:pass']);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks a profile without a password for the word only', async () => {
    const { cloud, calls } = fake(ready());
    await show(cloud, false);
    click('Delete online data');
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.queryByLabelText('Password')).toBeNull();
    fireEvent.change(dialog.getByLabelText(/to confirm/), { target: { value: 'DELETE' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete online data' }));
    await waitFor(() => {
      expect(calls).toEqual(['delete:DELETE:null']);
    });
  });

  it.each(['supabase', 'firebase'] as const)(
    'leaves the data of a %s project to the person',
    async (provider) => {
      await show(fake(ready({ provider })).cloud);
      expect(screen.queryByRole('button', { name: 'Delete online data' })).toBeNull();
      expect(screen.getByText(/project is managed completely by you/)).toBeTruthy();
    },
  );
});

describe('Onboarding', () => {
  const reachSync = async (
    hasPassword: boolean,
    { cloud, calls } = fake({ state: 'disconnected' }),
  ) => {
    const { api } = await testApi(undefined, { onboarded: false });
    const profile = { ...api.profile(), hasPassword };
    render(<AzuApp api={{ ...api, cloud, profile: () => profile }} appVersion="t" />);
    await screen.findByRole('heading', { name: 'Want a habit or two?' });
    click('Skip');
    return calls;
  };

  it('does not offer or claim a Google sign-in on a profile without a password', async () => {
    await reachSync(false);
    await screen.findByRole('heading', { name: 'Sync your devices later' });
    expect(screen.queryByText(/You are signed in/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
  });

  it('offers the Google sign-in on a profile with a password', async () => {
    await reachSync(true);
    await screen.findByRole('heading', { name: 'Sign in with Google to sync' });
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
  });

  it('finishes the setup right there after the Google sign-in', async () => {
    const calls = await reachSync(true, fake(setup));
    await screen.findByRole('heading', { name: 'Finish setting up sync' });
    expect(screen.getByText(/sync is not on yet/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Finish later' })).toBeTruthy();
    await enterCode();
    fireEvent.click(await screen.findByRole('button', { name: /Merge|Combine/ }));
    await waitFor(() => {
      expect(calls).toContain('finish:merge');
    });
  });

  it('says when sync is on', async () => {
    await reachSync(true, fake(ready()));
    await screen.findByRole('heading', { name: 'Sync is on' });
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
  });
});

describe('DeveloperSection', () => {
  const open = async (cloud: CloudSyncApi, on = true) => {
    const { api } = await testApi();
    api.setDeveloperOptions(on);
    const profile = { ...api.profile(), hasPassword: true };
    render(
      <AppProvider api={{ ...api, cloud, profile: () => profile }} now={() => 0}>
        <ConfirmProvider>
          <DeveloperSection />
        </ConfirmProvider>
      </AppProvider>,
    );
    return api;
  };
  const type = (label: string, value: string) => {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  };
  const url = 'https://abcdefghijklmnopqrst.supabase.co';

  it('is absent where there is no online sync', async () => {
    await open(fake({ state: 'unavailable' }).cloud);
    expect(screen.queryByText('Developer options')).toBeNull();
  });

  it('is off at first and turns on only after a yes', async () => {
    const api = await open(fake({ state: 'disconnected' }).cloud, false);
    const toggle = screen.getByRole<HTMLInputElement>('switch');
    expect(toggle.checked).toBe(false);
    expect(screen.queryByLabelText('Project URL')).toBeNull();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText('Cancel'));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(api.developerOptions()).toBe(false);
    fireEvent.click(toggle);
    click('Turn on');
    await screen.findByLabelText('Project URL');
    expect(api.developerOptions()).toBe(true);
  });

  it('turning it off hides the form and leaves a storage in use alone', async () => {
    const project = { provider: 'supabase', url, key: 'sb_publishable_0123456789abcdef' } as const;
    const { cloud, calls } = fake(ready({ provider: 'supabase', project }));
    const api = await open(cloud);
    fireEvent.click(screen.getByRole('switch'));
    expect(await screen.findByText(/Still syncing with Supabase/)).toBeTruthy();
    expect(screen.queryByLabelText('Project URL')).toBeNull();
    expect(api.developerOptions()).toBe(false);
    expect(calls).toEqual([]);
  });

  it('refuses a secret key and clears the field', async () => {
    const { cloud, calls } = fake({ state: 'disconnected' });
    await open(cloud);
    type('Publishable key', 'sb_secret_0123456789abcdef');
    expect(screen.getByRole('alert').textContent).toContain('secret key');
    expect(screen.getByLabelText<HTMLInputElement>('Publishable key').value).toBe('');
    expect(calls).toEqual([]);
  });

  it('validates, emails a code, then signs in', async () => {
    const { cloud, calls } = fake({ state: 'disconnected' });
    await open(cloud);
    type('Project URL', 'http://example.com');
    click('Email me a code');
    expect(screen.getByRole('alert').textContent).toContain('supabase.co');
    type('Project URL', url);
    type('Publishable key', 'sb_publishable_0123456789abcdef');
    type('Email', 'me@example.test');
    click('Email me a code');
    const code = await screen.findByLabelText('Code from the email, or paste the sign-in link');
    fireEvent.change(code, { target: { value: '123456' } });
    click('Sign in and check');
    await screen.findByText(/access rules passed/);
    expect(calls).toEqual(['sendCode', 'project:supabase']);
  });

  it('reads a pasted firebaseConfig and fills a linked project in', async () => {
    const { cloud } = fake({ state: 'disconnected' });
    await open(cloud);
    type('Provider', 'firebase');
    const apiKey = `AIza${'a'.repeat(35)}`;
    type('Paste firebaseConfig (optional)', `{ apiKey: "${apiKey}", projectId: "my-project" }`);
    expect(screen.getByLabelText<HTMLInputElement>('API key').value).toBe(apiKey);
    expect(screen.getByLabelText<HTMLInputElement>('Project ID').value).toBe('my-project');
    cleanup();
    await open(
      fake({
        state: 'signin_needed',
        account: 'me@example.test',
        provider: 'firebase',
        project: { provider: 'firebase', apiKey, projectId: 'my-project' },
      }).cloud,
    );
    expect(screen.getByLabelText<HTMLInputElement>('Project ID').value).toBe('my-project');
  });
});

describe('ways out', () => {
  it('uses a storage the profile moved away from only after the password', async () => {
    const tried: string[] = [];
    const moved = 'Another device moved this profile to Supabase.';
    const { cloud, calls } = fake(
      { ...setup, moved },
      {
        takeOver: (password) => {
          tried.push(password);
          return Promise.resolve({
            ok: true,
            value: { mine: counts(2), theirs: counts(3), canReplace: true },
          });
        },
      },
    );
    await show(cloud);
    expect(screen.getByText(moved)).toBeTruthy();
    click('Use this storage anyway');
    expect(screen.getByText(/will no longer sync with this one/)).toBeTruthy();
    expect(tried).toEqual([]);
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret-1' } });
    click('Use this storage');
    await screen.findByText('Both have data');
    click('Merge (recommended)');
    await waitFor(() => {
      expect(calls).toEqual(['finish:merge']);
    });
    expect(tried).toEqual(['secret-1']);
  });

  it('offers only to replace data that cannot be read', async () => {
    const { cloud, calls } = fake(setup, {
      unlock: () =>
        Promise.resolve({
          ok: true,
          value: { mine: counts(2), theirs: counts(0), canReplace: true, unreadable: true },
        }),
    });
    await show(cloud);
    await enterCode();
    await screen.findByText(/cannot be read/);
    expect(calls).toEqual([]);
    click('Replace');
    await waitFor(() => {
      expect(calls).toEqual(['finish:keep_this']);
    });
  });

  it('replaces exposed keys without the other changes only after "Continue anyway"', async () => {
    const tried: (boolean | undefined)[] = [];
    const { cloud } = fake(ready(), {
      replaceExposedKey: (anyway) => {
        tried.push(anyway);
        return Promise.resolve(
          anyway
            ? { ok: true }
            : { ok: false, code: 'unpulled', message: 'Changes could not be fetched.' },
        );
      },
    });
    await show(cloud);
    fireEvent.click(screen.getByText('More'));
    click('My sync key was exposed');
    click('Continue');
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret-1' } });
    click('Make a new sync key');
    fireEvent.change(await screen.findByLabelText('Paste the sync key to confirm you saved it'), {
      target: { value: 'SU-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE' },
    });
    click('Encrypt and upload again');
    await screen.findByRole('button', { name: 'Continue anyway' });
    expect(tried).toEqual([false]);
    click('Continue anyway');
    await screen.findByText(/Uploaded again under new keys/);
    expect(tried).toEqual([false, true]);
  });
});
