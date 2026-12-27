// Draws the Questline logo and writes every icon the apps, the stores and the website use.
// The geometry and colours below are the one source: change them here, then run
// `npm run icons`. The only tool it needs is the Tauri CLI, which turns SVG into PNG.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => join(root, ...p);
const TAURI = 'apps/desktop-mobile/src-tauri';
const RES = `${TAURI}/gen/android/app/src/main/res`;

// ---- geometry, on a 512 x 512 board ----
const RING_AT = 208; // centre of the ring, x and y
const RADIUS = 112; // to the middle of the band
const STAR_AT = 380; // centre of the star, x and y
const DIAGONAL = Math.SQRT1_2;
const n = (v) => String(+v.toFixed(2));
const xy = (...v) => v.map(n).join(' ');

/** An open ring. Its two ends run parallel to the trail, so the gap is straight. */
function ring(width, gap) {
  const outer = RADIUS + width / 2;
  const inner = RADIUS - width / 2;
  const end = (r, side) => {
    const along = Math.sqrt(r * r - gap * gap);
    return xy(RING_AT + (along - side * gap) * DIAGONAL, RING_AT + (along + side * gap) * DIAGONAL);
  };
  return (
    `M${end(outer, 1)}A${n(outer)} ${n(outer)} 0 1 1 ${end(outer, -1)}` +
    `L${end(inner, -1)}A${n(inner)} ${n(inner)} 0 1 0 ${end(inner, 1)}Z`
  );
}

/** The trail: a comet tail along the diagonal, from `from` to `to` away from the ring's centre. */
function trail(from, to, thin, wide) {
  const p = (d, w) => xy(RING_AT + (d - w) * DIAGONAL, RING_AT + (d + w) * DIAGONAL);
  return (
    `M${p(from, thin)}L${p(to, wide)}L${p(to, -wide)}L${p(from, -thin)}` +
    `A${n(thin)} ${n(thin)} 0 0 0 ${p(from, thin)}Z`
  );
}

/** A four-point star. A larger `waist` makes it fuller. */
function star(r, waist) {
  const c = r * waist;
  const s = STAR_AT;
  return (
    `M${xy(s, s - r)}Q${xy(s + c, s - c)} ${xy(s + r, s)}Q${xy(s + c, s + c)} ${xy(s, s + r)}` +
    `Q${xy(s - c, s + c)} ${xy(s - r, s)}Q${xy(s - c, s - c)} ${xy(s, s - r)}Z`
  );
}

const FULL = { ring: ring(60, 37), trail: trail(48, 228, 10, 27), star: star(86, 0.23) };
// 32 px and below: heavier shapes and a wider gap, so nothing melts together.
const SMALL = { ring: ring(68, 46), trail: trail(46, 228, 14, 32), star: star(100, 0.27) };
// One colour: the trail stops short of the star, because no colour change parts them.
const MONO = { ring: ring(62, 42), trail: trail(48, 180, 12, 25), star: star(92, 0.25) };

// ---- colour ----
const RING_STOPS = [
  [0, '#3af2ff'],
  [0.42, '#4c9dff'],
  [0.74, '#8f63ff'],
  [1, '#e04df0'],
];
const TRAIL_STOPS = [
  [0, '#ff3fc8'],
  [0.5, '#ff62b8'],
  [1, '#ffc46b'],
];
const STAR_STOPS = [
  [0, '#fffdf0'],
  [1, '#ffd467'],
];
const BG_STOPS = [
  [0, '#33268a'],
  [0.55, '#17103f'],
  [1, '#090616'],
];
const HALO_STOPS = [
  [0, '#ff4fd8', 0.5],
  [0.45, '#d03fd8', 0.2],
  [1, '#8b3fd8', 0],
];

// ---- SVG ----
const stops = (list) =>
  list
    .map(
      ([o, c, a]) =>
        `<stop offset="${o}" stop-color="${c}"${a === undefined ? '' : ` stop-opacity="${a}"`}/>`,
    )
    .join('');
const line = (id, a, b, list) =>
  `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${a}" y1="${a}" x2="${b}" y2="${b}">${stops(list)}</linearGradient>`;
const MARK_DEFS = [
  line('ring', 108, 312, RING_STOPS),
  line('trail', 244, STAR_AT, TRAIL_STOPS),
  line('star', STAR_AT - 86, STAR_AT + 86, STAR_STOPS),
].join('\n    ');
const TILE_DEFS = [
  `<radialGradient id="bg" gradientUnits="userSpaceOnUse" cx="184" cy="154" r="486">${stops(BG_STOPS)}</radialGradient>`,
  `<radialGradient id="halo" gradientUnits="userSpaceOnUse" cx="${STAR_AT}" cy="${STAR_AT}" r="230">${stops(HALO_STOPS)}</radialGradient>`,
].join('\n    ');
const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">\n  ${body.join('\n  ')}\n</svg>\n`;
const colourMark = (m) => [
  `<path d="${m.ring}" fill="url(#ring)"/>`,
  `<path d="${m.trail}" fill="url(#trail)"/>`,
  `<path d="${m.star}" fill="url(#star)"/>`,
];
const tile = (m, corner) => {
  const rect = (fill) =>
    `<rect width="512" height="512"${corner ? ` rx="${corner}"` : ''} fill="url(#${fill})"/>`;
  return svg([
    `<defs>\n    ${TILE_DEFS}\n    ${MARK_DEFS}\n  </defs>`,
    rect('bg'),
    rect('halo'),
    ...colourMark(m),
  ]);
};
/** Full-bleed art whose mark stays inside the circle a launcher may cut (80% of the width). */
const maskable = svg([
  `<defs>\n    ${TILE_DEFS}\n    ${MARK_DEFS}\n  </defs>`,
  '<rect width="512" height="512" fill="url(#bg)"/>',
  '<rect width="512" height="512" fill="url(#halo)"/>',
  '<g transform="translate(50 50) scale(0.8)">',
  ...colourMark(FULL).map((p) => `  ${p}`),
  '</g>',
]);

const CORNER = 116;
const art = {
  'logo.svg': tile(FULL, CORNER),
  'logo-small.svg': tile(SMALL, CORNER),
  'logo-square.svg': tile(FULL, 0),
  'logo-maskable.svg': maskable,
  'logo-mark.svg': svg([`<defs>\n    ${MARK_DEFS}\n  </defs>`, ...colourMark(FULL)]),
  'logo-mono.svg': svg([`<path d="${MONO.ring}${MONO.trail}${MONO.star}"/>`]),
};
mkdirSync(at('brand'), { recursive: true });
for (const [name, text] of Object.entries(art)) writeFileSync(at('brand', name), text);
copyFileSync(at('brand/logo-small.svg'), at('apps/web/public/icon.svg'));
copyFileSync(at('brand/logo-small.svg'), at('site/icon.svg'));

// ---- Android vectors ----
const argb = ([, c, a]) =>
  `#${Math.round((a ?? 1) * 255)
    .toString(16)
    .padStart(2, '0')}${c.slice(1)}`.toUpperCase();
const items = (list) =>
  list
    .map((s) => `<item android:offset="${s[0]}" android:color="${argb(s)}" />`)
    .join('\n                ');
const NOTE = '<!-- Written by scripts/make-icons.mjs; change the logo there. -->';
const vector = (size, view, body) => `<?xml version="1.0" encoding="utf-8"?>
${NOTE}
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="${size}dp"
    android:height="${size}dp"
    android:viewportWidth="${view}"
    android:viewportHeight="${view}">
${body}
</vector>
`;
const gradientPath = (d, gradient) => `    <path android:pathData="${d}">
        <aapt:attr name="android:fillColor">
            <gradient ${gradient[0]}>
                ${items(gradient[1])}
            </gradient>
        </aapt:attr>
    </path>`;
const linear = (a, b, list) => [
  `android:type="linear" android:startX="${a}" android:startY="${a}" android:endX="${b}" android:endY="${b}"`,
  list,
];
const radial = (x, y, r, list) => [
  `android:type="radial" android:centerX="${x}" android:centerY="${y}" android:gradientRadius="${r}"`,
  list,
];
/** Places the 512 board in a square of `view` units, `scale` times its size, centred. */
const placed = (view, scale, body) => {
  const move = n(view / 2 - 266 * scale); // 266: the middle of the mark itself
  return `    <group android:scaleX="${scale}" android:scaleY="${scale}" android:translateX="${move}" android:translateY="${move}">
${body}
    </group>`;
};
const androidMark = [
  gradientPath(FULL.ring, linear(108, 312, RING_STOPS)),
  gradientPath(FULL.trail, linear(244, STAR_AT, TRAIL_STOPS)),
  gradientPath(FULL.star, linear(STAR_AT - 86, STAR_AT + 86, STAR_STOPS)),
].join('\n');
const androidMono = [MONO.ring, MONO.trail, MONO.star]
  .map((d) => `    <path android:fillColor="#FFFFFFFF" android:pathData="${d}" />`)
  .join('\n');
const board = 'M0 0H108V108H0Z';
// A launcher shows the middle 72 of 108 units and may cut it to a circle of 66.
const LAUNCHER = 0.13;
mkdirSync(at(RES, 'drawable'), { recursive: true });
const res = (path, text) => writeFileSync(at(RES, path), text);
res('drawable/ic_launcher_foreground.xml', vector(108, 108, placed(108, LAUNCHER, androidMark)));
res('drawable/ic_launcher_monochrome.xml', vector(108, 108, placed(108, LAUNCHER, androidMono)));
res(
  'drawable/ic_launcher_background.xml',
  vector(
    108,
    108,
    [
      gradientPath(board, radial(43.9, 39.7, 68.3, BG_STOPS)),
      gradientPath(board, radial(69, 69, 32, HALO_STOPS)),
    ].join('\n'),
  ),
);
writeFileSync(
  at('apps/desktop-mobile/android-plugin/src/main/res/drawable/ic_stat_azu.xml'),
  vector(24, 24, placed(24, 0.054, androidMono)),
);

// ---- shapes for the app's own logo and opening animation ----
writeFileSync(
  at('packages/ui/src/components/logo-shapes.ts'),
  `// Written by scripts/make-icons.mjs; change the logo there.
export const LOGO = {
  ring: '${FULL.ring}',
  trail: '${FULL.trail}',
  star: '${FULL.star}',
} as const;
`,
);

// ---- PNG, ICO and ICNS ----
const temp = mkdtempSync(join(tmpdir(), 'questline-icons-'));
const cli = at('node_modules/@tauri-apps/cli/tauri.js');
const tauriIcon = (input, out, ...more) =>
  execFileSync(process.execPath, [cli, 'icon', at('brand', input), '-o', out, ...more], {
    cwd: at('apps/desktop-mobile'),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
const png = (input, size) => {
  const out = join(temp, `${input}-${size}`);
  tauriIcon(input, out, '-p', String(size));
  return readFileSync(join(out, `${size}x${size}.png`));
};
try {
  const rounded = join(temp, 'rounded');
  const square = join(temp, 'square');
  tauriIcon('logo.svg', rounded);
  tauriIcon('logo-square.svg', square);
  const icons = at(TAURI, 'icons');
  for (const f of readdirSync(icons))
    if (/\.(png|icns)$/.test(f)) copyFileSync(join(rounded, f), join(icons, f));
  // iOS rounds the corners itself and shows black where an icon is transparent.
  for (const f of readdirSync(join(icons, 'ios')))
    copyFileSync(join(square, 'ios', f), join(icons, 'ios', f));
  for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'])
    for (const f of ['ic_launcher.png', 'ic_launcher_round.png'])
      copyFileSync(join(rounded, 'android', `mipmap-${d}`, f), at(RES, `mipmap-${d}`, f));

  for (const [name, size] of [
    ['32x32.png', 32],
    ['Square30x30Logo.png', 30],
  ])
    writeFileSync(join(icons, name), png('logo-small.svg', size));

  // The Windows icon: small sizes use the heavier drawing, which the CLI cannot mix in.
  const frames = [16, 20, 24, 32, 40, 48, 64, 256].map((size) => ({
    size,
    data: png(size <= 32 ? 'logo-small.svg' : 'logo.svg', size),
  }));
  const head = Buffer.alloc(6 + 16 * frames.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(frames.length, 4);
  let offset = head.length;
  frames.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size % 256, e);
    head.writeUInt8(size % 256, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  writeFileSync(join(icons, 'icon.ico'), Buffer.concat([head, ...frames.map((f) => f.data)]));

  // The Microsoft Store package. Windows picks a size, and `unplated` puts no square behind it.
  const msix = at('msix/Assets');
  mkdirSync(msix, { recursive: true });
  writeFileSync(join(msix, 'StoreLogo.png'), png('logo.svg', 50));
  writeFileSync(join(msix, 'StoreLogo.scale-200.png'), png('logo.svg', 100));
  writeFileSync(join(msix, 'Square150x150Logo.png'), png('logo.svg', 150));
  writeFileSync(join(msix, 'Square150x150Logo.scale-200.png'), png('logo.svg', 300));
  writeFileSync(join(msix, 'Square44x44Logo.png'), png('logo.svg', 44));
  writeFileSync(join(msix, 'Square44x44Logo.scale-200.png'), png('logo.svg', 88));
  for (const size of [16, 24, 32, 48, 256])
    for (const form of ['', '_altform-unplated', '_altform-lightunplated'])
      writeFileSync(
        join(msix, `Square44x44Logo.targetsize-${size}${form}.png`),
        png(size <= 32 ? 'logo-small.svg' : 'logo.svg', size),
      );

  // Beside the name in the app, at 36 px on screens up to four times as dense.
  writeFileSync(at('packages/ui/src/logo.png'), png('logo.svg', 144));

  const web = at('apps/web/public');
  writeFileSync(join(web, 'apple-touch-icon.png'), png('logo-square.svg', 180));
  writeFileSync(join(web, 'icon-192.png'), png('logo.svg', 192));
  writeFileSync(join(web, 'icon-512.png'), png('logo.svg', 512));
  writeFileSync(join(web, 'icon-maskable-512.png'), png('logo-maskable.svg', 512));

  // For the listings: Google Play rounds the corners itself, so it gets the square.
  writeFileSync(at('brand/google-play-512.png'), png('logo-square.svg', 512));
  writeFileSync(at('brand/microsoft-store-300.png'), png('logo.svg', 300));
  writeFileSync(at('brand/google-sign-in-120.png'), png('logo.svg', 120));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
