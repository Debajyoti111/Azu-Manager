// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppProvider, CloudSection, type CloudSyncApi, type CloudView } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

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
    expect(screen.getByText(/set a password for this profile/)).toBeTruthy();
  });

  it('asks for the recovery key when Drive has nothing for the profile', async () => {
    const { cloud } = fake(setup, { lookup: () => Promise.resolve({ ok: true, value: false }) });
    await show(cloud);
    click('Finish setup');
    expect(await screen.findByLabelText('Your recovery key')).toBeTruthy();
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
});
