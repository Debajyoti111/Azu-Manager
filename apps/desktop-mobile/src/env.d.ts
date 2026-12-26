/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" builds the M0 test screen instead of the app. */
  readonly VITE_AZU_SPIKE?: string;
}

/** package.json version, injected by vite.config.ts. */
declare const __APP_VERSION__: string;

/**
 * The app's public key from Play Console, or ''. Only store builds have it: with it the free limits
 * hold, and on Windows it checks the receipt from the phone.
 */
declare const __PLAY_LICENSE_KEY__: string;

/** The Experimental build: the only one where people can try Plus out with pretend purchases. */
declare const __EXPERIMENTAL__: boolean;
