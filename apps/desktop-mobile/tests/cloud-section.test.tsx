// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppProvider, CloudSection, type CloudSyncApi, type CloudView } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const counts = (tasks: number) => ({ projects: 0, tasks, notes: 0, newestChangeUtc: null });

function fake(initial: CloudView, over: Partial<CloudSyncApi> = {}) {
  const calls: string[] = [];
  const cloud: CloudSyncApi = {
    view: () => initial,
    subscribe: () => () => undefined,
    onRemoteRows: () => () => undefined,
    connect: () => {
      calls.push('connect');
      return Promise.resolve({ ok: true });
    },
    cancel: () => Promise.resolve(),
    unlock: () => Promise.resolve({ ok: true, value: { mine: counts(2), theirs: counts(3) } }),
    finish: (choice) => {
      calls.push(`finish:${choice}`);
      return Promise.resolve({ ok: true });
    },
    syncNow: () => {
      calls.push('syncNow');
      return Promise.resolve({ ok: true });
    },
    disconnect: () => {
      calls.push('disconnect');
      return Promise.resolve({ ok: true });
    },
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
const enterKey = () => {
  click('Finish setup');
  fireEvent.change(screen.getByLabelText('Your recovery key'), { target: { value: 'ABCDE' } });
  click('Continue');
};
const setup: CloudView = { state: 'setup', account: 'me@example.test' };
const ready = (error: { code: string; message: string } | null): CloudView => ({
  state: 'ready',
  account: 'me@example.test',
  syncing: false,
  lastSyncedUtc: null,
  error,
});

describe('CloudSection', () => {
  it('is absent in a build without cloud sync', async () => {
    await show(fake({ state: 'unavailable' }).cloud);
    expect(screen.queryByText('Sync with Google Drive')).toBeNull();
  });

  it('offers Connect to a locked profile', async () => {
    const { cloud, calls } = fake({ state: 'disconnected' });
    await show(cloud);
    click('Connect Google Drive');
    await waitFor(() => {
      expect(calls).toEqual(['connect']);
    });
  });

  it('asks for a password first on an open profile', async () => {
    await show(fake({ state: 'disconnected' }).cloud, false);
    expect(screen.queryByRole('button', { name: 'Connect Google Drive' })).toBeNull();
    expect(screen.getByText(/Set a password for this profile first/)).toBeTruthy();
  });

  it('shows the consent screen when both sides have data', async () => {
    const { cloud, calls } = fake(setup);
    await show(cloud);
    enterKey();
    await screen.findByText('This device and Google Drive both have data');
    expect(calls).toEqual([]);
    click('Merge (recommended)');
    await waitFor(() => {
      expect(calls).toEqual(['finish:merge']);
    });
  });

  it('asks once more before deleting what is in Google Drive', async () => {
    const { cloud, calls } = fake(setup);
    await show(cloud);
    enterKey();
    await screen.findByText('This device and Google Drive both have data');
    click("Keep this device's data");
    expect(screen.getByText(/What is in Google Drive now is deleted/)).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('confirms the first upload', async () => {
    const { cloud, calls } = fake(setup, {
      unlock: () => Promise.resolve({ ok: true, value: { mine: counts(2), theirs: counts(0) } }),
    });
    await show(cloud);
    enterKey();
    await screen.findByText(/Upload 2 items/);
    expect(calls).toEqual([]);
  });

  it('keeps asking after a wrong recovery key', async () => {
    const { cloud } = fake(setup, {
      unlock: () => Promise.resolve({ ok: false, code: 'wrong_key', message: 'Wrong key.' }),
    });
    await show(cloud);
    enterKey();
    await screen.findByText('Wrong key.');
    expect(screen.getByLabelText('Your recovery key')).toBeTruthy();
  });

  it.each([
    ['offline', 'No internet connection. Sync will try again.'],
    ['rate_limited', 'Google Drive is busy. Try again in 2 min.'],
    ['quota', 'Your Google Drive is full. Free some space, then sync again.'],
  ])('shows the %s error with Sync now', async (code, message) => {
    const { cloud, calls } = fake(ready({ code, message }));
    await show(cloud);
    expect(screen.getByRole('alert').textContent).toBe(message);
    click('Sync now');
    expect(calls).toEqual(['syncNow']);
  });

  it('offers a new sign-in after a 401', async () => {
    const { cloud, calls } = fake(
      ready({ code: 'unauthorized', message: 'Sign in to Google again to keep syncing.' }),
    );
    await show(cloud);
    click('Sign in again');
    await waitFor(() => {
      expect(calls).toEqual(['connect']);
    });
  });

  it('disconnects only after a confirmation', async () => {
    const { cloud, calls } = fake(ready(null));
    await show(cloud);
    click('Disconnect');
    expect(calls).toEqual([]);
    click('Disconnect');
    await waitFor(() => {
      expect(calls).toEqual(['disconnect']);
    });
  });
});
