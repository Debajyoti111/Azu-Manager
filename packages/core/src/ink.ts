/**
 * Handwriting. A sheet is stored as a PNG picture with its strokes in a private chunk, so it
 * syncs, backs up and shows (in older versions too) like any picture, and can be written on again.
 */

/** 0 text, 1 accent, 2 second accent, 3 gold: roles, so a sheet follows the theme it is read in. */
export type InkColour = 0 | 1 | 2 | 3;
export type InkPaper = 'lines' | 'dots' | 'plain';

export interface InkStroke {
  readonly tool: 'pen' | 'marker';
  readonly colour: InkColour;
  /** In sheet units, at full pressure. */
  readonly width: number;
  /** x, y and pressure (0 to 1) of every point, one after the other. */
  readonly points: readonly number[];
}

export interface Ink {
  readonly paper: InkPaper;
  /** In sheet units; a sheet is always `INK.width` wide. */
  readonly height: number;
  readonly strokes: readonly InkStroke[];
}

export const INK = {
  width: 1000,
  minHeight: 420,
  maxHeight: 4000,
  /** Between two lines of the paper. */
  line: 56,
  maxStrokes: 6000,
  maxPoints: 300_000,
  suffix: '.ink.png',
} as const;

export const EMPTY_INK: Ink = { paper: 'lines', height: INK.minHeight, strokes: [] };

export const isInkName = (name: string): boolean => name.endsWith(INK.suffix);

const PAPERS: readonly InkPaper[] = ['lines', 'dots', 'plain'];
const VERSION = 1;
/** Points are kept to a tenth of a unit. */
const FINE = 10;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function encode(ink: Ink): Uint8Array {
  const out: number[] = [];
  const uint = (n: number) => {
    let v = n;
    while (v > 127) {
      out.push((v & 127) | 128);
      v >>>= 7;
    }
    out.push(v);
  };
  const int = (n: number) => {
    uint(n < 0 ? -n * 2 - 1 : n * 2);
  };
  uint(VERSION);
  uint(PAPERS.indexOf(ink.paper));
  uint(Math.round(ink.height));
  uint(ink.strokes.length);
  for (const s of ink.strokes) {
    out.push((s.tool === 'marker' ? 4 : 0) | s.colour);
    uint(Math.round(s.width * FINE));
    uint(s.points.length / 3);
    let x = 0;
    let y = 0;
    for (let i = 0; i < s.points.length; i += 3) {
      const nx = Math.round((s.points[i] ?? 0) * FINE);
      const ny = Math.round((s.points[i + 1] ?? 0) * FINE);
      int(nx - x);
      int(ny - y);
      out.push(Math.round(clamp(s.points[i + 2] ?? 0, 0, 1) * 255));
      x = nx;
      y = ny;
    }
  }
  return Uint8Array.from(out);
}

/** Null for anything out of bounds: the bytes may come from another device or a changed file. */
function decode(bytes: Uint8Array): Ink | null {
  let at = 0;
  // Reading past the end gives zeros; `at` then says that something was missing.
  const byte = () => bytes[at++] ?? 0;
  const uint = () => {
    let v = 0;
    for (let shift = 0; shift < 28; shift += 7) {
      const b = byte();
      v |= (b & 127) << shift;
      if (b < 128) return v;
    }
    // Longer than any number written here.
    at = Infinity;
    return 0;
  };
  const int = () => {
    const v = uint();
    return v % 2 === 1 ? -(v + 1) / 2 : v / 2;
  };
  if (uint() !== VERSION) return null;
  const paper = PAPERS[uint()];
  const height = uint();
  const count = uint();
  if (!paper || height < 1 || height > INK.maxHeight || count > INK.maxStrokes) return null;
  const strokes: InkStroke[] = [];
  let total = 0;
  for (let s = 0; s < count; s++) {
    const head = byte();
    const width = uint() / FINE;
    const n = uint();
    total += n;
    if (
      at > bytes.length ||
      head > 7 ||
      width <= 0 ||
      width > 200 ||
      n < 1 ||
      total > INK.maxPoints
    )
      return null;
    const points: number[] = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i < n; i++) {
      x += int();
      y += int();
      if (x < 0 || x > INK.width * FINE || y < 0 || y > INK.maxHeight * FINE) return null;
      points.push(x / FINE, y / FINE, byte() / 255);
    }
    if (at > bytes.length) return null;
    strokes.push({
      tool: head & 4 ? 'marker' : 'pen',
      colour: (head & 3) as InkColour,
      width,
      points,
    });
  }
  return at === bytes.length ? { paper, height, strokes } : null;
}

// ---- The PNG around it ----

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** `azIk`: ancillary, private and safe to copy, by the case of its letters (PNG specification, 5.4). */
const CHUNK = [0x61, 0x7a, 0x49, 0x6b];

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC[(c ^ b) & 255] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Calls `see` with each chunk's type offset and data length until it returns true. */
function findChunk(
  png: Uint8Array,
  see: (type: number, length: number) => boolean,
): { readonly type: number; readonly length: number } | null {
  if (!SIGNATURE.every((b, i) => png[i] === b)) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let at = SIGNATURE.length;
  while (at + 12 <= png.length) {
    const length = view.getUint32(at);
    if (at + 12 + length > png.length) return null;
    if (see(at + 4, length)) return { type: at + 4, length };
    at += 12 + length;
  }
  return null;
}
const typed = (png: Uint8Array, name: readonly number[]) => (type: number) =>
  name.every((c, i) => png[type + i] === c);

/** The picture with the strokes inside. Null when `png` is not a whole PNG. */
export function putInk(png: Uint8Array, ink: Ink): Uint8Array | null {
  const end = findChunk(png, typed(png, [73, 69, 78, 68]));
  if (!end) return null;
  const data = encode(ink);
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(CHUNK, 4);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc(chunk.subarray(4, 8 + data.length)));
  const at = end.type - 4;
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, at));
  out.set(chunk, at);
  out.set(png.subarray(at), at + chunk.length);
  return out;
}

/** The strokes of a handwritten sheet; null for any other picture. */
export function takeInk(png: Uint8Array): Ink | null {
  const found = findChunk(png, typed(png, CHUNK));
  return found && decode(png.subarray(found.type + 4, found.type + 4 + found.length));
}

// ---- Working on strokes ----

function distance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const long = dx * dx + dy * dy;
  const t = long === 0 ? 0 : clamp(((px - ax) * dx + (py - ay) * dy) / long, 0, 1);
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** Whether an eraser of this radius at (x, y) touches the stroke. */
export function touches(s: InkStroke, x: number, y: number, radius: number): boolean {
  const reach = radius + s.width / 2;
  const p = s.points;
  for (let i = 0; i < p.length; i += 3) {
    const j = Math.max(0, i - 3);
    if (distance(x, y, p[j] ?? 0, p[j + 1] ?? 0, p[i] ?? 0, p[i + 1] ?? 0) <= reach) return true;
  }
  return false;
}

/**
 * The strokes grouped into written lines, top to bottom, for turning them into text: a
 * recognizer reads one line at a time. A stroke joins the line whose height it mostly shares.
 */
export function inkLines(strokes: readonly InkStroke[]): InkStroke[][] {
  const lines: { top: number; bottom: number; strokes: InkStroke[] }[] = [];
  const boxed = strokes
    .filter((s) => s.tool === 'pen')
    .map((s) => {
      const ys = s.points.filter((_, i) => i % 3 === 1);
      return {
        s,
        top: ys.reduce((a, b) => Math.min(a, b), Infinity),
        bottom: ys.reduce((a, b) => Math.max(a, b), -Infinity),
      };
    });
  for (const { s, top, bottom } of boxed) {
    const middle = (top + bottom) / 2;
    // The paper's line is the room a dot or an accent may stand off from its word.
    const line = lines
      .map((l) => ({ l, off: Math.abs((l.top + l.bottom) / 2 - middle) }))
      .filter(({ l, off }) => off < Math.max(INK.line * 0.75, (l.bottom - l.top) / 2))
      .sort((a, b) => a.off - b.off)[0]?.l;
    if (line) {
      line.strokes.push(s);
      line.top = Math.min(line.top, top);
      line.bottom = Math.max(line.bottom, bottom);
    } else lines.push({ top, bottom, strokes: [s] });
  }
  return lines.sort((a, b) => a.top + a.bottom - b.top - b.bottom).map((l) => l.strokes);
}
