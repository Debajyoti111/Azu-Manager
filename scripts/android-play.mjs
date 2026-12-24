// Builds the Google Play bundle, the one build that sells Questline Plus (docs/PLUS.md).
import { Buffer } from 'node:buffer';
import { createPublicKey } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const key = process.env.AZU_PLAY_LICENSE_KEY ?? '';
// Without a good key the app would give Plus away, or ignore what people paid for.
try {
  const parsed = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
  if (parsed.asymmetricKeyType !== 'rsa' || /\s/.test(key)) throw new Error('not an RSA key');
} catch {
  process.stderr.write(
    'AZU_PLAY_LICENSE_KEY must be the licence key from Play Console (Monetize with Play, Monetization setup), on one line.\n',
  );
  process.exit(1);
}
const args = ['run', 'tauri', '--workspace', 'apps/desktop-mobile', '--'];
const build = spawnSync('npm', [...args, 'android', 'build', '--aab'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(build.status ?? 1);
