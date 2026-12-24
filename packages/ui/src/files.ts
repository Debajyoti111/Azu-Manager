import { ATTACHMENT, isPicture } from '@azu/core';
import type { PickedFile } from './api.js';

/** Why a picked file was not read. `too_big`: the person can add a link to it instead. */
export type FileProblem = 'too_big' | 'unreadable';
export type ReadFile =
  | { readonly ok: true; readonly file: PickedFile }
  | { readonly ok: false; readonly problem: FileProblem };

/** Sharp on a large phone or a PC window, a fraction of what a camera saves. */
const MAX_SIDE = 2048;
const THUMB_SIDE = 480;

const TOO_BIG: ReadFile = { ok: false, problem: 'too_big' };
const UNREADABLE: ReadFile = { ok: false, problem: 'unreadable' };

const mimeOf = (file: File): string =>
  (file.type.split(';')[0] ?? '').trim().toLowerCase() || 'application/octet-stream';

function draw(bitmap: ImageBitmap | HTMLCanvasElement, maxSide: number): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** A preview small enough to load with every list; empty when even the smallest is too large. */
export function thumbOf(bitmap: ImageBitmap | HTMLCanvasElement): string {
  for (const [side, quality] of [
    [THUMB_SIDE, 0.72],
    [360, 0.6],
    [240, 0.5],
  ] as const) {
    const url = draw(bitmap, side).toDataURL('image/webp', quality);
    if (url.length <= ATTACHMENT.maxThumbChars) return url;
  }
  return '';
}

/** Decoded with createImageBitmap, so no object URL is needed under the strict CSP. */
const decode = (file: File): Promise<ImageBitmap | null> =>
  createImageBitmap(file).catch(() => null);

/**
 * A picture for a log or a project's cover: drawn again at a size a screen can use, which also
 * drops where and when it was taken. A GIF is kept as it is, or it would stop moving.
 */
export async function readPicture(file: File): Promise<ReadFile> {
  if (file.size > ATTACHMENT.maxFile) return TOO_BIG;
  const bitmap = await decode(file);
  if (!bitmap) return UNREADABLE;
  try {
    const thumb = thumbOf(bitmap);
    if (mimeOf(file) === 'image/gif')
      return {
        ok: true,
        file: {
          name: file.name || 'picture.gif',
          mime: 'image/gif',
          bytes: new Uint8Array(await file.arrayBuffer()),
          width: bitmap.width,
          height: bitmap.height,
          thumb,
        },
      };
    const canvas = draw(bitmap, MAX_SIDE);
    const blob = await new Promise<Blob | null>((done) => {
      canvas.toBlob(done, 'image/webp', 0.85);
    });
    if (!blob) return UNREADABLE;
    const ext = blob.type === 'image/webp' ? 'webp' : 'png';
    return {
      ok: true,
      file: {
        name: `${file.name.replace(/\.[^.]*$/, '') || 'picture'}.${ext}`,
        mime: blob.type,
        bytes: new Uint8Array(await blob.arrayBuffer()),
        width: canvas.width,
        height: canvas.height,
        thumb,
      },
    };
  } catch {
    return UNREADABLE;
  } finally {
    bitmap.close();
  }
}

/** A file for a project, kept exactly as it is; a picture also gets a preview. */
export async function readFile(file: File): Promise<ReadFile> {
  if (file.size > ATTACHMENT.maxFile) return TOO_BIG;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return UNREADABLE;
  }
  const plain = { name: file.name || 'file', mime: mimeOf(file), bytes };
  if (!isPicture(plain.mime)) return { ok: true, file: plain };
  const bitmap = await decode(file);
  if (!bitmap) return { ok: true, file: plain };
  try {
    return {
      ok: true,
      file: { ...plain, width: bitmap.width, height: bitmap.height, thumb: thumbOf(bitmap) },
    };
  } catch {
    return { ok: true, file: plain };
  } finally {
    bitmap.close();
  }
}
