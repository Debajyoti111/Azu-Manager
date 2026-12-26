/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" builds the M0 test screen instead of the app. */
  readonly VITE_AZU_SPIKE?: string;
}

/** package.json version, injected by vite.config.ts. */
declare const __APP_VERSION__: string;

/**
 * The app's public key from Play Console, or ''. On Android only the build that sells Plus has it;
 * on Windows it checks the receipt from the phone.
 */
declare const __PLAY_LICENSE_KEY__: string;
