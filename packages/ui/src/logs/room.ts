import type { Transaction } from 'prosemirror-state';
import { ReplaceStep } from 'prosemirror-transform';
import { NOTE_BODY_MAX, toMarkdown } from '@azu/core';
import { toBlocks } from './convert.js';

/** The most Markdown one typed character can need: its escape, or a new item with its marks. */
const TYPED_COST = 40;

/** The characters added when this is plain typing, or null when only measuring can tell. */
function typed(tr: Transaction): number | null {
  const [step, more] = tr.steps;
  if (more || !(step instanceof ReplaceStep)) return null;
  const { content } = step.slice;
  const text = content.childCount === 1 ? content.firstChild?.text : undefined;
  return text === undefined ? null : text.length;
}

/**
 * Says whether a change still fits in one log. The store refuses a longer text, so letting it
 * onto the screen would lose it later. Measuring means writing the whole text as Markdown, so
 * typing uses up known room first and is measured only when that runs out.
 */
export function makeRoom(max = NOTE_BODY_MAX): (tr: Transaction) => boolean {
  let room = 0;
  return (tr) => {
    // Always possible, or a log that is full could not be made shorter.
    if (!tr.docChanged || tr.doc.content.size < tr.before.content.size) return true;
    const added = typed(tr);
    if (added !== null && added * 2 + TYPED_COST <= room) {
      room -= added * 2 + TYPED_COST;
      return true;
    }
    const left = max - toMarkdown(toBlocks(tr.doc)).length;
    if (left < 0) return false;
    room = left;
    return true;
  };
}
