import { onBackButtonPress } from '@tauri-apps/api/app';

/** The plugin has no way to be cancelled; a restart must not wait for it for ever. */
const RELEASE_MS = 500;

let wanted = false;
let listener: { unregister(): Promise<void> } | null = null;
let last: Promise<void> = Promise.resolve();

async function settle(): Promise<void> {
  if (wanted && !listener) {
    listener = await onBackButtonPress(() => {
      window.history.back();
    });
  } else if (!wanted && listener) {
    const old = listener;
    listener = null;
    await old.unregister();
  }
}

/**
 * Takes Back over from Android while the app has something to go back to. The web view's own
 * canGoBack leaves out steps added without a tap, such as the one that keeps an edited task open,
 * and Android would then leave the app. With nothing open Back is Android's again.
 */
export function takeBack(want: boolean): void {
  wanted = want;
  // Without the listener Back still works, by canGoBack.
  last = last.then(settle).catch(() => undefined);
}

/** Before the page restarts: Android would go on calling the old page's listener. */
export async function releaseBack(): Promise<void> {
  takeBack(false);
  await Promise.race([last, new Promise((r) => setTimeout(r, RELEASE_MS))]);
}
