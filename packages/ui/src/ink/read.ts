import { inkLines, type InkStroke } from '@azu/core';
import type { HandwritingApi } from '../api.js';

const language = () => (typeof navigator === 'undefined' ? 'en' : navigator.language || 'en');

export const prepareReading = (h: HandwritingApi): Promise<void> => h.prepare(language());

/** The written lines as text, empty ones left out. */
export async function readInk(
  h: HandwritingApi,
  strokes: readonly InkStroke[],
): Promise<readonly string[]> {
  const lines = inkLines(strokes).map((line) =>
    line.map((s) => s.points.filter((_, i) => i % 3 !== 2)),
  );
  if (lines.length === 0) return [];
  return (await h.read(lines, language())).map((t) => t.trim()).filter((t) => t !== '');
}

export const NOT_READY =
  'Reading handwriting needs a one-time download of about 20 MB. Connect to the internet and try again.';
