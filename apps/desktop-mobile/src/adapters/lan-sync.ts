import { invoke } from '@tauri-apps/api/core';
import type { LanWire } from '@azu/app-shell';
import { dataSummary } from '@azu/storage-sqlite';
import type {
  AccountResult,
  LanSyncApi,
  LinkOffer,
  LinkResult,
  SyncPeer,
  ValueResult,
} from '@azu/ui';
import { tauriExecutor } from './tauri-executor.js';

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
  | {
      state: 'connected';
      peer: Record<string, unknown>;
      peerFingerprint: string;
      myFingerprint: string;
      linkRole: string;
    }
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
    myFingerprint: str(s.myFingerprint),
    link: s.linkRole === 'offer' || s.linkRole === 'await' ? s.linkRole : 'none',
  };
}

const linkResult = (v: unknown): LinkResult => (v === 'received' || v === 'failed' ? v : 'none');

/** A link that waits for a yes arrives as an object, anything settled as a word. */
function linkArrival(v: unknown): LinkResult | LinkOffer {
  const o = v as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null) return linkResult(v);
  return {
    provider: str(o['provider']),
    project: typeof o['project'] === 'string' ? o['project'] : null,
    account: str(o['account']),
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
      const r = await invoke<{ text?: string; cameraDenied?: boolean }>(
        'plugin:azu-native|scan_qr',
      );
      if (r.cameraDenied)
        throw new Error(
          'Questline may not use the camera. Allow it in Android Settings, Apps, Questline, then try again.',
        );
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
        const r = await invoke<{ link?: unknown }>('sync_receive_copy', { password });
        // The imported profile is the open one now, so this reads what just arrived.
        const moved = await dataSummary(tauriExecutor());
        return { ok: true, value: { moved, link: linkArrival(r.link) } };
      } catch (e) {
        await invoke('sync_stop');
        return failure(e);
      }
    },
    async shareLink(approved) {
      try {
        await invoke('sync_share_link', { approved });
        return { ok: true };
      } catch (e) {
        return failure(e);
      }
    },
    takeLink: () => value(async () => linkArrival(await invoke('sync_take_link'))),
    keepLink: (keep) => value(async () => linkResult(await invoke('sync_keep_link', { keep }))),
  };
  const wire: LanWire = {
    approve: () => invoke('sync_approve'),
    send: (message) => invoke('sync_send', { message }),
    recv: (waitMs) => invoke<string>('sync_recv', { waitMs }),
    sendCopy: () => invoke<boolean>('sync_send_copy'),
    async receiveCopy() {
      await invoke('sync_receive_copy', { password: null });
    },
  };
  return { lan, wire };
}
