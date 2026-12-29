import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepOpening, openingName } from '../src/adapters/opening.js';

const app = join(import.meta.dirname, '..');
const read = (...path: string[]) => readFileSync(join(app, ...path), 'utf8');
const script = read('public', 'opening.js');
const root = document.documentElement;

const kept = new Map<string, string>();
const prefs = {
  get: (k: string) => kept.get(k) ?? null,
  set: (k: string, v: string) => {
    kept.set(k, v);
  },
};

/** What public/opening.js puts on the page of the next start. */
function nextStart(): { style: string | undefined; theme: string | undefined } {
  delete root.dataset['style'];
  delete root.dataset['theme'];
  // The script as it is served, with the preferences of this test in place of the browser's.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
  new Function('localStorage', script)({ getItem: prefs.get });
  return { style: root.dataset['style'], theme: root.dataset['theme'] };
}

afterEach(() => {
  kept.clear();
  delete root.dataset['style'];
  delete root.dataset['theme'];
});

describe('the ground the app opens on', () => {
  it('starts in Neon, which has no name on the page, and the theme of the device', () => {
    expect(nextStart()).toEqual({ style: undefined, theme: undefined });
  });

  it('starts in the style and theme that were last on screen', async () => {
    const tell = vi.fn();
    keepOpening(prefs, tell);
    root.dataset['style'] = 'paper';
    prefs.set('azu.theme', '{"mode":"light"}');
    await vi.waitFor(() => {
      expect(tell).toHaveBeenCalledTimes(2);
    });
    expect(nextStart()).toEqual({ style: 'paper', theme: 'light' });
    expect(openingName()).toBe('paper-light');
    await vi.waitFor(() => {
      expect(tell).toHaveBeenLastCalledWith('paper-light');
    });
  });

  it('knows Neon, which has no name on the page', () => {
    keepOpening(prefs);
    expect(nextStart()).toEqual({ style: undefined, theme: undefined });
    expect(openingName()).toBe('neon');
  });

  it('is not thrown by preferences that make no sense', () => {
    prefs.set('azu.style', 'gone');
    prefs.set('azu.theme', '{');
    expect(nextStart()).toEqual({ style: undefined, theme: undefined });
  });

  it('opens a new installation in the style that a new profile starts with', () => {
    const main = join('src-tauri', 'gen', 'android', 'app', 'src', 'main');
    const looks = read('..', '..', 'packages', 'ui', 'src', 'looks.ts');
    const first = /DEFAULT_STYLE: UiStyle = '(\w+)'/.exec(looks)?.[1] ?? '';
    expect(first).not.toBe('');
    expect(script).toContain(`let style = '${first}'`);
    expect(read('src-tauri', 'src', 'opening.rs')).toMatch(new RegExp(`= \\[\\s*\\("${first}"`));
    expect(read(main, 'java', 'com', 'azulul', 'azu', 'MainActivity.kt')).toContain(
      `OPENINGS.getValue("${first}")`,
    );
    for (const values of ['values', 'values-v31'])
      expect(read(main, 'res', values, 'themes.xml')).toContain(
        `windowBackground">@color/opening_${first}<`,
      );
  });

  it('has the same colours on Android and Windows as in the styles', () => {
    const res = join('src-tauri', 'gen', 'android', 'app', 'src', 'main', 'res');
    const colours = read(res, 'values', 'opening.xml');
    const windows = read('src-tauri', 'src', 'opening.rs');
    const ui = join('..', '..', 'packages', 'ui', 'src');
    const azu = read(ui, 'azu.css');
    const minimal = azu.indexOf("[data-style='minimal']");
    const css: Record<string, string> = {
      neon: azu.slice(0, minimal),
      minimal: azu.slice(minimal),
      handheld: read(ui, 'themes', 'handheld.css'),
      line: read(ui, 'themes', 'line.css'),
      paper: read(ui, 'themes', 'paper.css'),
    };
    for (const [style, text] of Object.entries(css)) {
      const [light, dark] = [...text.matchAll(/--azu-surface: (#\w{6});/g)].map((m) => m[1]);
      for (const [theme, colour] of [
        ['light', light],
        ['dark', dark],
      ]) {
        const name = `opening_${style}_${String(theme)}`;
        expect(colours.toLowerCase()).toContain(`"${name}">${String(colour)}<`);
      }
      expect(windows).toContain(`("${style}", "${String(light)}", "${String(dark)}")`);
    }
  });
});
