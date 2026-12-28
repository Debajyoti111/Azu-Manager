// Builds the bundle for Google Play: its own package name, and tips through Google Play only
// (docs/GOOGLE_PLAY.md).
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const args = ['run', 'tauri', '--workspace', 'apps/desktop-mobile', '--'];
const build = spawnSync('npm', [...args, 'android', 'build', '--aab'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    AZU_GOOGLE_PLAY: '1',
    // Cargo.toml strips the library. Here Gradle does it, after it has copied the symbols into
    // the part of the bundle that only Play Console reads.
    CARGO_PROFILE_RELEASE_STRIP: 'none',
  },
});
process.exit(build.status ?? 1);
