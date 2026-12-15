import { invoke } from '@tauri-apps/api/core';
import type { LanWire } from '@azu/app-shell';
import type { AccountResult, LanSyncApi, SyncPeer, ValueResult } from '@azu/ui';

type Failure = Extract<AccountResult, { ok: false }>;

function failure(e: unknown): Failure {
  const r = e as { code?: unknown; message?: unknown } | null;
  if (r && typeof r.code === 'string' && typeof r.message === 'string')
    return { ok: false, code: r.code, message: r.message };
  return { ok: false, code: 'internal', message: String(e) };
}

async function value<T>(run: () => Promise<T>): Promise<ValueResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (e) {
    return failure(e);
  }
}

type Status =
  | { state: 'idle' | 'waiting' }
  | { state: 'connected'; peer: Record<string, unknown>; peerFingerprint: string }
  | { state: 'failed'; code: string; message: string };

/** Rust's answer is checked like any other input before the UI uses it. */
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function peerOf(s: Extract<Status, { state: 'connected' }>): SyncPeer {
  return {
    profileId: str(s.peer['profileId']),
    username: str(s.peer['username']),
    deviceName: str(s.peer['deviceName']),
    import: s.peer['import'] === true,
    fingerprint: str(s.peerFingerprint),
  };
}

const POLL_MS = 400;

/** Wi-Fi sync over the Rust commands in sync.rs. `android` decides whether a scanner exists. */
export function tauriLanSync(android: boolean): { lan: LanSyncApi; wire: LanWire } {
  const lan: LanSyncApi = {
    canScan: android,
    showCode: (password, importing) =>
      value(() =>
        invoke<{
          width: number;
          modules: boolean[];
          text: string;
          fingerprint: string;
          expiresInMs: number;
        }>('sync_show_code', { password, import: importing }),
      ),
    async waitForPeer() {
      // Bounded by Rust: the listener gives up when the code expires.
      for (;;) {
        const s = await invoke<Status>('sync_status');
        if (s.state === 'connected') return { ok: true, value: peerOf(s) };
        if (s.state === 'failed') return { ok: false, code: s.code, message: s.message };
        if (s.state === 'idle') return { ok: false, code: 'stopped', message: 'Stopped.' };
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    },
    async scan() {
      if (!android) return null;
      const r = await invoke<{ text?: string; cancelled?: boolean }>('plugin:azu-native|scan_qr');
      return typeof r.text === 'string' ? r.text : null;
    },
    connect: (password, code, importing) =>
      value(async () => {
        const s = await invoke<Status>('sync_connect', { password, code, import: importing });
        if (s.state !== 'connected')
          throw Object.assign(new Error('Not connected.'), { code: 'protocol' });
        return peerOf(s);
      }),
    stop: () => invoke('sync_stop'),
    async receiveProfile(password) {
      try {
        await invoke('sync_receive_copy', { password });
        return { ok: true };
      } catch (e) {
        await invoke('sync_stop');
        return failure(e);
      }
    },
  };
  const wire: LanWire = {
    send: (message) => invoke('sync_send', { message }),
    recv: (waitMs) => invoke<string>('sync_recv', { waitMs }),
    sendCopy: () => invoke('sync_send_copy'),
    async receiveCopy() {
      await invoke('sync_receive_copy', { password: null });
      return 0;
    },
  };
  return { lan, wire };
}
