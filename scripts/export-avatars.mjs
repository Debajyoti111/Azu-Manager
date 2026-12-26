/**
 * Writes every avatar and frame of the app as one SVG file that stands on its own, for the
 * website and the store listing: `node scripts/export-avatars.mjs`. What moves in the app moves
 * in the file too. brand/avatars/index.json has the names and what unlocks each.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const OUT = 'brand/avatars';

const server = await createServer({
  configFile: false,
  root: at('packages/ui'),
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true },
});
try {
  const { CharacterPortrait } = await server.ssrLoadModule('/src/components/Avatar.tsx');
  const { FRAMES: art } = await server.ssrLoadModule('/src/avatars/frames.tsx');
  const { AVATARS, FRAMES } = await server.ssrLoadModule(at('packages/core/src/index.ts'));

  const css = readFileSync(at('packages/ui/src/avatars/art.css'), 'utf8').replace(
    /\/\*.*?\*\/\s*/gs,
    '',
  );
  const file = (look, inner, box) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}">` +
    `<title>${look.name}</title>${look.moves ? `<style>${css}</style>` : ''}${inner}</svg>\n`;

  mkdirSync(at(OUT), { recursive: true });
  const index = { avatars: [], frames: [] };
  const save = (kind, look, svg) => {
    const name = `${kind}-${look.id}.svg`;
    writeFileSync(at(`${OUT}/${name}`), svg);
    index[`${kind}s`].push({ ...look, file: name });
  };
  for (const a of AVATARS) {
    const svg = renderToStaticMarkup(createElement(CharacterPortrait, { id: a.id }));
    save('avatar', a, file(a, svg.replace(/^<svg[^>]*>|<\/svg>$/g, ''), '0 0 100 100'));
  }
  // The picture inside a frame is a circle of radius 46 around 60,60. Some art reaches past 120,
  // so the file is larger, with the app's own box inside: what turns, turns around its centre.
  for (const f of FRAMES) {
    const inner = `<svg width="120" height="120" viewBox="0 0 120 120" overflow="visible">${renderToStaticMarkup(art[f.id])}</svg>`;
    save('frame', f, file(f, inner, '-8 -8 136 136'));
  }
  writeFileSync(at(`${OUT}/index.json`), `${JSON.stringify(index, null, 2)}\n`);
} finally {
  await server.close();
}
