import { useId, useState } from 'react';
import { AVATARS, mayWear } from '@azu/core';
import type { AvatarPref } from '../api.js';
import { CREATURES } from '../avatars/creatures.js';
import { FRAMES } from '../avatars/frames.js';
import { useApp } from '../context.js';

type Hair = 'spiky' | 'bob' | 'messy' | 'long' | 'twin' | 'ponytail';
type Extra = 'visor' | 'catEars' | 'headphones' | 'star' | 'ties' | 'none';

interface Character {
  readonly id: string;
  readonly name: string;
  readonly hair: Hair;
  readonly hairColor: string;
  readonly eyes: string;
  readonly skin: string;
  readonly outfit: string;
  readonly glow: readonly [string, string];
  readonly extra: Extra;
}

/** Azu's own people (original art, drawn here), so nothing is downloaded or licensed. */
const CHARACTERS: readonly Character[] = [
  {
    id: 'kira',
    name: 'Kira',
    hair: 'spiky',
    hairColor: '#3a3f9e',
    eyes: '#2fd8ea',
    skin: '#ffe0cc',
    outfit: '#1b1840',
    glow: ['#5ef2ff', '#7b3cff'],
    extra: 'visor',
  },
  {
    id: 'yuki',
    name: 'Yuki',
    hair: 'bob',
    hairColor: '#e4e7ff',
    eyes: '#e0389f',
    skin: '#ffe6d8',
    outfit: '#2a1f4f',
    glow: ['#ff5fd2', '#3d2a8f'],
    extra: 'catEars',
  },
  {
    id: 'ren',
    name: 'Ren',
    hair: 'messy',
    hairColor: '#1d1b2e',
    eyes: '#ff9a1f',
    skin: '#f3cfb3',
    outfit: '#c2188f',
    glow: ['#ffb347', '#ff5fd2'],
    extra: 'headphones',
  },
  {
    id: 'sora',
    name: 'Sora',
    hair: 'long',
    hairColor: '#7b5cff',
    eyes: '#19c4d8',
    skin: '#ffe0cc',
    outfit: '#101030',
    glow: ['#5ef2ff', '#1a1a5e'],
    extra: 'star',
  },
  {
    id: 'mika',
    name: 'Mika',
    hair: 'twin',
    hairColor: '#ff6fae',
    eyes: '#6a2bea',
    skin: '#ffe6d8',
    outfit: '#1f8fa0',
    glow: ['#7b3cff', '#ff6fae'],
    extra: 'ties',
  },
  {
    id: 'jin',
    name: 'Jin',
    hair: 'ponytail',
    hairColor: '#d8344f',
    eyes: '#e0a800',
    skin: '#e8b894',
    outfit: '#1b1840',
    glow: ['#ffd23f', '#e0435a'],
    extra: 'none',
  },
];

const CRANIUM = 'M27 52C25 28 38 18 50 18C62 18 75 28 73 52Z';
const BACK: Record<Hair, string> = {
  spiky:
    'M26 54L19 42L28 39L23 27L34 29L36 16L44 22L50 11L56 22L64 16L66 29L77 27L72 39L81 42L74 54Z',
  bob: 'M25 68C21 30 37 17 50 17C63 17 79 30 75 68C70 72 66 70 66 64L34 64C34 70 30 72 25 68Z',
  messy:
    'M25 56L21 44L27 42L24 30L33 30L35 20L43 22L50 15L57 22L65 20L67 30L76 30L73 42L79 44L75 56Z',
  long: 'M23 100C16 62 21 19 50 17C79 19 84 62 77 100Z',
  twin: 'M29 40C13 46 9 72 18 92C22 74 25 60 33 51ZM71 40C87 46 91 72 82 92C78 74 75 60 67 51Z',
  ponytail: 'M64 26C86 26 93 50 86 78C82 64 77 50 66 42Z',
};
const BANGS: Record<Hair, string> = {
  spiky:
    'M30 47L33 33L38 42L42 28L47 40L50 26L54 40L58 28L62 42L67 33L70 47C70 30 62 22 50 22C38 22 30 30 30 47Z',
  bob: 'M29 49C28 30 38 21 50 21C62 21 72 30 71 49L66 44L61 48L56 43L50 48L44 43L39 48L34 44Z',
  messy:
    'M29 49C27 28 40 18 52 19C66 20 74 30 71 51L67 41L63 47L58 36L54 45L49 34L45 45L40 37L36 47L33 40Z',
  long: 'M29 52C27 30 40 20 52 20C64 21 72 30 71 50C66 41 58 35 48 34C42 39 36 45 29 52Z',
  twin: 'M29 49C28 29 39 20 50 20C61 20 72 29 71 49L65 41L60 47L54 38L48 46L42 39L37 47L33 41Z',
  ponytail: 'M29 50C27 29 40 19 52 20C63 21 72 29 71 47C64 40 56 30 50 30C45 36 37 44 29 50Z',
};

function Eye({
  x,
  color,
  wink,
}: {
  readonly x: number;
  readonly color: string;
  readonly wink: boolean;
}) {
  if (wink)
    return (
      <path
        d={`M${String(x - 5)} 59Q${String(x)} 63 ${String(x + 5)} 59`}
        stroke="#1a1430"
        strokeWidth="1.8"
        fill="none"
        strokeLinecap="round"
      />
    );
  return (
    <g>
      <ellipse cx={x} cy={59} rx={4.6} ry={6.2} fill="#ffffff" />
      <ellipse cx={x} cy={60} rx={4} ry={5.4} fill={color} />
      <ellipse cx={x} cy={61} rx={2.2} ry={3.2} fill="#1a1430" />
      <circle cx={x - 1.6} cy={57.4} r={1.5} fill="#ffffff" />
      <circle cx={x + 1.5} cy={62.6} r={0.7} fill="#ffffff" />
      <path
        d={`M${String(x - 5.6)} 54.6Q${String(x)} 51.4 ${String(x + 5.6)} 54.6`}
        stroke="#1a1430"
        strokeWidth="2"
        fill="none"
        strokeLinecap="round"
      />
    </g>
  );
}

function Extra({ c }: { readonly c: Character }) {
  switch (c.extra) {
    case 'visor':
      return <rect x="30" y="38" width="40" height="4" rx="2" fill={c.glow[0]} opacity="0.9" />;
    case 'catEars':
      return (
        <g fill={c.hairColor} stroke={c.glow[0]} strokeWidth="1.2">
          <path d="M30 30L28 12L42 22Z" />
          <path d="M70 30L72 12L58 22Z" />
        </g>
      );
    case 'headphones':
      return (
        <g>
          <path d="M26 52C24 26 76 26 74 52" stroke={c.glow[1]} strokeWidth="3" fill="none" />
          <rect x="21" y="48" width="8" height="14" rx="3" fill={c.glow[1]} />
          <rect x="71" y="48" width="8" height="14" rx="3" fill={c.glow[1]} />
        </g>
      );
    case 'star':
      return (
        <path
          d="M66 30l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4-2.9-2.8 4-.6z"
          fill={c.glow[0]}
        />
      );
    case 'ties':
      return (
        <g fill={c.glow[0]}>
          <circle cx="31" cy="46" r="3" />
          <circle cx="69" cy="46" r="3" />
        </g>
      );
    case 'none':
      return null;
  }
}

/** One character as a square SVG portrait. */
function Portrait({ c }: { readonly c: Character }) {
  const id = useId();
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={c.glow[0]} />
          <stop offset="1" stopColor={c.glow[1]} />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${id}g)`} />
      <path d={BACK[c.hair]} fill={c.hairColor} />
      <path d={CRANIUM} fill={c.hairColor} />
      <rect x="44" y="74" width="12" height="12" fill={c.skin} />
      <path d="M18 100C20 86 34 82 50 82C66 82 80 86 82 100Z" fill={c.outfit} />
      <path d="M43 83L50 92L57 83" stroke={c.glow[0]} strokeWidth="1.6" fill="none" />
      <path d="M30 48C30 32 70 32 70 48C70 66 62 78 50 82C38 78 30 66 30 48Z" fill={c.skin} />
      <ellipse cx="38" cy="67" rx="4" ry="2" fill="#ff7aa8" opacity="0.45" />
      <ellipse cx="62" cy="67" rx="4" ry="2" fill="#ff7aa8" opacity="0.45" />
      <Eye x={40} color={c.eyes} wink={false} />
      <Eye x={60} color={c.eyes} wink={c.id === 'mika'} />
      <path
        d="M47 71Q50 73.5 53 71"
        stroke="#8a3a4a"
        strokeWidth="1.4"
        fill="none"
        strokeLinecap="round"
      />
      <path d={BANGS[c.hair]} fill={c.hairColor} />
      <Extra c={c} />
    </svg>
  );
}

export function CharacterPortrait({ id }: { readonly id: string }) {
  const creature = CREATURES[id];
  if (creature !== undefined)
    return (
      <svg viewBox="0 0 100 100" aria-hidden="true">
        {creature}
      </svg>
    );
  const c = CHARACTERS.find((x) => x.id === id) ?? CHARACTERS[0];
  return c ? <Portrait c={c} /> : null;
}

/**
 * The user's picture: an uploaded photo, a character, or a plain mark, in its frame. Decorative.
 * The small size leaves the frame out: it always sits inside the level's ring.
 */
export function Avatar({
  pref,
  size = 'md',
}: {
  readonly pref: AvatarPref;
  readonly size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  const picture =
    pref.kind === 'image' ? (
      <img src={pref.dataUrl} alt="" />
    ) : pref.kind === 'preset' ? (
      <CharacterPortrait id={pref.id} />
    ) : (
      <svg className="azu-avatar-none" viewBox="0 0 24 24">
        <circle cx="12" cy="9" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </svg>
    );
  const frame = size === 'sm' || pref.frame === undefined ? undefined : FRAMES[pref.frame];
  return (
    <span
      className={`azu-avatar azu-avatar-${size}${frame === undefined ? '' : ' is-framed'}`}
      aria-hidden="true"
    >
      {frame === undefined ? (
        picture
      ) : (
        <>
          <span className="azu-avatar-pic">{picture}</span>
          <svg className="azu-avatar-frame" viewBox="0 0 120 120">
            {frame}
          </svg>
        </>
      )}
    </span>
  );
}

export function useAvatar(): AvatarPref {
  return useApp().api.profile().avatar;
}

/** Another picture in the frame that is there. */
export const withPicture = (now: AvatarPref, next: AvatarPref): AvatarPref =>
  now.frame === undefined ? next : { ...next, frame: now.frame };

/** Picks a photo and hands over the picture made from it. */
export function PhotoButton({
  label,
  onChange,
}: {
  readonly label: string;
  readonly onChange: (next: AvatarPref) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <label className="azu-outline-button azu-file-button">
        {label}
        <input
          type="file"
          accept="image/*"
          className="azu-sr"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            setError(null);
            photoToAvatar(file).then(onChange, (err: unknown) => {
              setError(err instanceof Error ? err.message : 'That picture could not be read.');
            });
          }}
        />
      </label>
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The first picture, in account set-up. Everything else is on the avatars screen (LooksScreen). */
export function PictureChooser({
  value,
  allLooks,
  onChange,
}: {
  readonly value: AvatarPref;
  readonly allLooks: boolean;
  readonly onChange: (next: AvatarPref) => void;
}) {
  return (
    <>
      <ul className="azu-avatar-grid" aria-label="Characters">
        {AVATARS.filter((a) => mayWear(a, 1, { allLooks })).map((a) => (
          <li key={a.id}>
            <button
              type="button"
              className="azu-avatar-choice"
              aria-label={a.name}
              title={a.name}
              aria-pressed={value.kind === 'preset' && value.id === a.id}
              onClick={() => {
                onChange({ kind: 'preset', id: a.id });
              }}
            >
              <Avatar pref={{ kind: 'preset', id: a.id }} />
            </button>
          </li>
        ))}
      </ul>
      <div className="azu-inline">
        {allLooks && (
          <PhotoButton
            label={value.kind === 'image' ? 'Change photo' : 'Upload photo'}
            onChange={onChange}
          />
        )}
        {value.kind === 'image' && <Avatar pref={value} size="md" />}
        {value.kind !== 'none' && (
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              onChange({ kind: 'none' });
            }}
          >
            No picture
          </button>
        )}
      </div>
    </>
  );
}

const SIDE = 256;
const MAX_UPLOAD = 20 * 1024 * 1024;

/**
 * A picked photo, centre-cropped to a small square JPEG so it stays light. Decoded with
 * createImageBitmap, so no blob: or object URL is needed under the strict CSP.
 */
export async function photoToAvatar(file: File): Promise<AvatarPref> {
  if (!file.type.startsWith('image/')) throw new Error('That file is not a picture.');
  if (file.size > MAX_UPLOAD) throw new Error('That picture is too large (over 20 MB).');
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = SIDE;
    canvas.height = SIDE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This device cannot resize pictures.');
    ctx.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      SIDE,
      SIDE,
    );
    return { kind: 'image', dataUrl: canvas.toDataURL('image/jpeg', 0.85) };
  } finally {
    bitmap.close();
  }
}
