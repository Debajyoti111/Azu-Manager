import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

// Tauri serves the built files; TAURI_DEV_HOST is set by `tauri android dev` for the device.
const host = process.env['TAURI_DEV_HOST'];

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // The same variable gives the Android app its Google Play name (docs/GOOGLE_PLAY.md).
    __GOOGLE_PLAY__: JSON.stringify(process.env['AZU_GOOGLE_PLAY'] === '1'),
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host ?? false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: { target: 'es2022', sourcemap: false },
});
