import type { AvatarPref, UiStyle } from './api.js';
import { STYLES } from './looks.js';

/**
 * The account fields' rules. The Rust side checks the same rules again at its own edge
 * (accounts.rs); these give the user an answer while they type, and guard the browser store.
 */
export const normalizeUsername = (raw: string): string => raw.trim().toLowerCase();

export function usernameProblem(raw: string): string | null {
  const u = normalizeUsername(raw);
  if (u.length < 3 || u.length > 20) return 'Use 3 to 20 characters.';
  if (!/^[a-z0-9_.]+$/.test(u)) return 'Use only letters, digits, _ and .';
  if (u.startsWith('.') || u.endsWith('.')) return 'It cannot start or end with a dot.';
  return null;
}

/** A free username made from a nickname, so that nobody has to think of one. */
export function usernameFor(nickname: string, taken: readonly string[]): string {
  const plain = nickname
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 16);
  const base = plain.length >= 3 ? plain : plain === '' ? 'player' : `${plain}_me`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}_${String(n)}`;
    if (!taken.includes(name)) return name;
  }
}

/** Counted in code points, as the Rust side's `chars().count()` counts them. */
const codePoints = (s: string): number => Array.from(s).length;

export function nicknameProblem(raw: string): string | null {
  const n = raw.trim();
  // Control characters only: a nickname may be in any script.
  // eslint-disable-next-line no-control-regex
  if (n.length === 0 || codePoints(n) > 40 || /[\u0000-\u001f\u007f]/.test(n))
    return 'Use 1 to 40 characters.';
  return null;
}

export function passwordProblem(p: string): string | null {
  const n = codePoints(p);
  return n < 6 || n > 128 ? 'Use 6 to 128 characters.' : null;
}

/** About 4x what a 256 px JPEG needs; anything bigger was not written by this app. */
const MAX_AVATAR_CHARS = 400_000;

const isLookId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9-]{1,32}$/.test(v);

/** Stored or received pictures are untrusted: a known shape, a plain id or a JPEG/PNG URL. */
export function parseAvatar(v: unknown): AvatarPref {
  if (typeof v !== 'object' || v === null) return { kind: 'none' };
  const o = v as Partial<Record<string, unknown>>;
  const frame = isLookId(o['frame']) ? { frame: o['frame'] } : {};
  const id = o['id'];
  if (o['kind'] === 'preset' && isLookId(id)) return { kind: 'preset', id, ...frame };
  const url = o['dataUrl'];
  if (
    o['kind'] === 'image' &&
    typeof url === 'string' &&
    url.length <= MAX_AVATAR_CHARS &&
    /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(url)
  )
    return { kind: 'image', dataUrl: url, ...frame };
  return { kind: 'none', ...frame };
}

/** Neon when unreadable: profiles from before there was a choice were all Neon. */
export const parseStyle = (v: unknown): UiStyle =>
  STYLES.find((s) => s.style === v)?.style ?? 'neon';
