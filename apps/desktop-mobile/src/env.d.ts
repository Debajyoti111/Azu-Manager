/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" builds the M0 test screen instead of the app. */
  readonly VITE_AZU_SPIKE?: string;
}

/** package.json version, injected by vite.config.ts. */
declare const __APP_VERSION__: string;

/** The Google Play build, which takes tips through Google Play only. */
declare const __GOOGLE_PLAY__: boolean;
