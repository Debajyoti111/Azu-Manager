import { useSyncExternalStore } from 'react';
import type { CloudProvider, CloudSyncApi, CloudView } from '../api.js';

const NONE: CloudView = { state: 'unavailable' };

/** The live view of cloud sync; "unavailable" where the platform has none. */
export function useCloudView(cloud: CloudSyncApi | undefined): CloudView {
  return useSyncExternalStore(
    (listener) => cloud?.subscribe(listener) ?? (() => undefined),
    () => cloud?.view() ?? NONE,
  );
}

export function providerName(provider: CloudProvider | undefined): string {
  return provider === 'supabase'
    ? 'Supabase'
    : provider === 'firebase'
      ? 'Firebase'
      : 'Google Drive';
}

export function pendingText(n: number): string {
  return `${String(n)} ${n === 1 ? 'change' : 'changes'} not synced`;
}
