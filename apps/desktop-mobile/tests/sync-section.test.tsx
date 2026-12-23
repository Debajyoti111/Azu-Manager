import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { syncSessionApi, type LanWire } from '@azu/app-shell';
import { AzuApp, type AccountsApi, type LanSyncApi, type SyncPeer } from '@azu/ui';
import { testApi } from './support.js';

afterEach(cleanup);

const peer: SyncPeer = {
  profileId: '0123456789abcdef0123456789abcdef',
  username: 'neo',
  deviceName: 'Pixel',
  import: false,
  fingerprint: 'AAAA-BBBB',
  myFingerprint: 'CCCC-DDDD',
  link: 'none',
};

/** Settings → Sync on the showing device, with a peer that has just connected. */
async function showCodeTo(connected: SyncPeer, incoming: string[]) {
  const env = await testApi();
  const sent: string[] = [];
  let copies = 0;
  const lan: LanSyncApi = {
    canScan: false,
    showCode: () =>
      Promise.resolve({
        ok: true,
        value: {
          text: 'azu-sync:1;x',
          modules: [true],
          address: '192.168.1.2:4000',
          fingerprint: 'CCCC-DDDD',
          width: 1,
          expiresInMs: 300_000,
        },
      }),
    waitForPeer: () => Promise.resolve({ ok: true, value: connected }),
    scan: () => Promise.reject(new Error('a PC shows')),
    connect: () => Promise.reject(new Error('a PC shows')),
    stop: () => Promise.resolve(),
    receiveProfile: () => Promise.reject(new Error('not an import')),
    shareLink: () => Promise.resolve({ ok: true }),
    takeLink: () => Promise.resolve({ ok: true, value: 'none' }),
    keepLink: () => Promise.resolve({ ok: true, value: 'received' }),
  };
  const wire: LanWire = {
    approve: () => Promise.resolve(),
    send: (m) => {
      sent.push(m);
      return Promise.resolve();
    },
    recv: () => Promise.resolve(incoming.shift() ?? '{"t":"choice","choice":"cancel"}'),
    sendCopy: () => {
      copies++;
      return Promise.resolve(true);
    },
    receiveCopy: () => Promise.resolve(),
  };
  const accounts = {
    createRecoveryKey: () => Promise.reject(new Error('has one')),
    state: () => Promise.resolve({ accounts: [], hasEarlierData: false }),
  };
  const profile = { ...env.api.profile(), hasPassword: true, hasRecoveryKey: true };
  render(
    <AzuApp
      api={{
        ...env.api,
        profile: () => profile,
        accounts: accounts as unknown as AccountsApi,
        sync: syncSessionApi(lan, wire, env.db),
      }}
      appVersion="test"
    />,
  );
  await screen.findByRole('heading', { name: /Wed 9 Dec/ });
  fireEvent.click(screen.getByRole('button', { name: /Profiles and settings/ }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Show code' }));
  fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show code' }));
  return { sent, copies: () => copies };
}

const COUNTS = '{"t":"counts","counts":{"projects":0,"tasks":1,"notes":0,"newestChangeUtc":null}}';

describe('sync on the showing device', () => {
  it('sends no profile to a new device before Send profile is clicked', async () => {
    const w = await showCodeTo({ ...peer, import: true }, []);
    await screen.findByRole('button', { name: 'Send profile' });
    expect(screen.getByText('AAAA-BBBB')).toBeTruthy();
    expect([w.copies(), w.sent]).toEqual([0, []]);
    fireEvent.click(screen.getByRole('button', { name: 'Send profile' }));
    await screen.findByText('Pixel now has this profile');
    expect(w.copies()).toBe(1);
  });

  it('refusing a new device sends nothing and says so', async () => {
    const w = await showCodeTo({ ...peer, import: true }, []);
    await screen.findByRole('button', { name: 'Send profile' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await screen.findByText('Nothing was sent');
    expect([w.copies(), w.sent]).toEqual([0, []]);
  });

  it('sends nothing about the profile until the device is allowed', async () => {
    const w = await showCodeTo(peer, [COUNTS]);
    await screen.findByRole('button', { name: 'Allow' });
    expect(screen.getByText('Allow Pixel to sync this profile?')).toBeTruthy();
    expect(w.sent).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Do not allow' }));
    await screen.findByText('Nothing was changed');
    expect(w.sent).toEqual(['{"t":"choice","choice":"cancel"}']);
  });
});
