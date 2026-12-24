import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseMarkdown, toMarkdown } from '@azu/core';
import { roadShare } from '../src/projects/groups.js';
import { Fragment, Slice } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { toBlocks, toDoc } from '../src/logs/convert.js';
import { makeRoom } from '../src/logs/room.js';
import { schema } from '../src/logs/schema.js';

/** What a note becomes when it is opened in the editor and saved without a change. */
const reopened = (md: string) => toMarkdown(toBlocks(toDoc(parseMarkdown(md))));

describe('the editor', () => {
  it('leaves a handwritten sheet out of the text until it is stored', () => {
    const doc = toDoc(parseMarkdown('Before'));
    const { picture } = schema.nodes;
    const withSheet = (attrs: Record<string, string>) =>
      toMarkdown(
        toBlocks(doc.replace(0, 0, new Slice(Fragment.from(picture.create(attrs)), 0, 0))),
      );
    expect(withSheet({ draft: 'one' })).toBe(toMarkdown(toBlocks(doc)));
    expect(withSheet({ draft: 'one', attachmentId: 'abc' })).toContain('(azu:abc)');
  });

  it('never lets in more than one log can store, and always lets text go', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom('*', 'a', '_*_*_', 'word '), fc.nat()), {
          minLength: 40,
          maxLength: 120,
        }),
        (keys) => {
          const max = 150;
          const fits = makeRoom(max);
          let state = EditorState.create({ doc: toDoc([]) });
          for (const [text, at] of keys) {
            const tr = state.tr.insertText(text, 1 + (at % state.doc.content.size));
            if (fits(tr)) state = state.apply(tr);
            expect(toMarkdown(toBlocks(state.doc)).length).toBeLessThanOrEqual(max);
          }
          expect(fits(state.tr.insertText('a'.repeat(max + 1), 1))).toBe(false);
          expect(fits(state.tr.delete(1, state.doc.content.size - 1))).toBe(true);
        },
      ),
    );
  });

  it('saves a note it only opened exactly as it was', () => {
    const md = [
      '# Title',
      'Some **bold**, *italic*, ++under++, ~~gone~~, ==marked==, `code` and [glow]{.glow}',
      'two\nlines',
      '- one\n    - two\n        1. three\n- four',
      '- [x] done\n- [ ] open',
      '> said\n>\n> twice',
      '![A cat](azu:0199-ab)',
      '![Far](https://drive.google.com/x)',
      '```\n**raw**\n```',
      '---',
      '[Plan](https://example.com/plan)',
    ].join('\n\n');
    expect(reopened(md)).toBe(md);
  });

  it('keeps every text through the editor', () => {
    const piece = fc.constantFrom(
      ...'ab \\*_`~=+[]()#>-.!'.split(''),
      '\n',
      '\n\n',
      '**',
      '- ',
      '1. ',
      '- [ ] ',
      '# ',
      '> ',
    );
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 24 }), (parts) => {
        const once = toMarkdown(parseMarkdown(parts.join('')));
        expect(reopened(once)).toBe(once);
      }),
      { numRuns: 3000 },
    );
  });
});

describe('the road', () => {
  const stop = (done: boolean, doneTasks = 0, openTasks = 0) => ({ done, doneTasks, openTasks });

  it('goes stop by stop and reaches the goal only when all is done', () => {
    expect(roadShare([], 0.4)).toBe(0.4);
    expect(roadShare([stop(false), stop(false), stop(false)], 0)).toBe(0);
    expect(roadShare([stop(true), stop(false, 1, 1), stop(false)], 0.5)).toBe(1.5 / 4);
    expect(roadShare([stop(true), stop(true), stop(true)], 0.9)).toBe(3 / 4);
    expect(roadShare([stop(true), stop(true), stop(true)], 1)).toBe(1);
  });

  it('is not lit past a stop that is still open', () => {
    expect(roadShare([stop(false), stop(true)], 0.5)).toBe(0);
  });
});
