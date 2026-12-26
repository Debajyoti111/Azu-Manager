import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

// Tauri serves the built files; TAURI_DEV_HOST is set by `tauri android dev` for the device.
const host = process.env['TAURI_DEV_HOST'];

const licenseKey = process.env['AZU_PLAY_LICENSE_KEY']?.trim() ?? '';
const experimental = process.env['AZU_EXPERIMENTAL'] === '1';
// Pretend purchases must never meet real ones.
if (licenseKey && experimental)
  throw new Error('AZU_EXPERIMENTAL and AZU_PLAY_LICENSE_KEY cannot be set together.');

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // The same variable gives the Android plugin its key (docs/PLUS.md).
    __PLAY_LICENSE_KEY__: JSON.stringify(licenseKey),
    __EXPERIMENTAL__: JSON.stringify(experimental),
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
