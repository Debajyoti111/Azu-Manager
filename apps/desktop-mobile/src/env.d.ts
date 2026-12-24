/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" builds the M0 test screen instead of the app. */
  readonly VITE_AZU_SPIKE?: string;
}

/** package.json version, injected by vite.config.ts. */
declare const __APP_VERSION__: string;

/** True in the Google Play build, where Questline Plus is on sale. */
declare const __SELLS_PLUS__: boolean;
