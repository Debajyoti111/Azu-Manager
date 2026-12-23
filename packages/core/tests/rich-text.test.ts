import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  blocksToText,
  parseMarkdown,
  pictureIds,
  plainToBlocks,
  toMarkdown,
  webUrl,
  type ListBlock,
  type Marks,
  type RichBlock,
  type Span,
} from '../src/index.js';

const one = (md: string) => {
  const [b] = parseMarkdown(md);
  if (b?.type !== 'paragraph') throw new Error('expected a paragraph');
  return b.spans;
};

describe('rich text', () => {
  it('reads the marks of the dialect', () => {
    expect(one('a **b** *c* ++d++ ~~e~~ ==f== `g`')).toEqual([
      { text: 'a ', marks: {} },
      { text: 'b', marks: { bold: true } },
      { text: ' ', marks: {} },
      { text: 'c', marks: { italic: true } },
      { text: ' ', marks: {} },
      { text: 'd', marks: { underline: true } },
      { text: ' ', marks: {} },
      { text: 'e', marks: { strike: true } },
      { text: ' ', marks: {} },
      { text: 'f', marks: { highlight: true } },
      { text: ' ', marks: {} },
      { text: 'g', marks: { code: true } },
    ]);
    expect(one('***x***')).toEqual([{ text: 'x', marks: { bold: true, italic: true } }]);
    expect(one('[go](https://example.com/a) [hey]{.glow}')).toEqual([
      { text: 'go', marks: { link: 'https://example.com/a' } },
      { text: ' ', marks: {} },
      { text: 'hey', marks: { style: 'glow' } },
    ]);
  });

  it('leaves ordinary punctuation and unsafe links as text', () => {
    for (const text of [
      '2 * 3 * 4 = 24',
      'snake_case_name',
      'a == b and c ++ d',
      '[run](javascript:alert(1))',
      '<b>not html</b>',
      '**never closed',
      '[ ] [x](y',
    ])
      expect(blocksToText(parseMarkdown(text))).toBe(text);
  });

  it('reads blocks, nested lists and pictures', () => {
    const md = [
      '# Title',
      '- one\n    - two\n- three',
      '- [x] done\n- [ ] open',
      '> said\n>\n> twice',
      '---',
      '![A cat](azu:0199-ab)',
      '![Far](https://drive.google.com/x)',
      '```\n**raw**\n```',
      'line one\nline two',
    ].join('\n\n');
    const blocks = parseMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'list',
      'list',
      'quote',
      'divider',
      'picture',
      'picture',
      'code',
      'paragraph',
    ]);
    expect((blocks[1] as ListBlock).items[0]?.children[0]?.items).toHaveLength(1);
    expect(pictureIds(blocks)).toEqual(['0199-ab']);
    expect(toMarkdown(blocks)).toBe(md);
  });

  it('shows plain notes exactly as typed', () => {
    const text = '# not a title\n* star\n\n\n**two** lines';
    const blocks = plainToBlocks(text);
    expect(blocksToText(blocks)).toBe('# not a title\n* star\n\n**two** lines');
    expect(blocksToText(parseMarkdown(toMarkdown(blocks)))).toBe(
      '# not a title\n* star\n**two** lines',
    );
  });

  it('writes a line with outer spaces the same way the second time', () => {
    for (const text of ['a~ ', ' ~a', 'a* ', 'a_ \n']) {
      const md = toMarkdown([
        {
          type: 'list',
          kind: 'bullet',
          items: [{ spans: [{ text, marks: {} }], checked: false, children: [] }],
        },
      ]);
      expect(toMarkdown(parseMarkdown(md))).toBe(md);
    }
  });

  it('gives back every document it wrote', () => {
    const text = fc
      .array(
        fc.constantFrom(...'ab1 \\*_`~=+[]()#>-.!{}<|'.split(''), '\n', '<br>', '- ', '1. ', 'é'),
        { minLength: 1, maxLength: 12 },
      )
      .map((a) => a.join(''));
    const flag = fc.constantFrom(true as const, undefined);
    const marks = fc
      .record({
        bold: flag,
        italic: flag,
        underline: flag,
        strike: flag,
        highlight: flag,
        code: flag,
        style: fc.constantFrom('glow' as const, 'gold' as const, undefined),
        link: fc.constantFrom('https://example.com/(a)', undefined),
      })
      .map((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v)) as Marks);
    const spans: fc.Arbitrary<Span[]> = fc.array(fc.record({ text, marks }), { maxLength: 5 });
    const item = fc.record({ spans, checked: fc.boolean(), children: fc.constant([]) });
    const list: fc.Arbitrary<ListBlock> = fc.record({
      type: fc.constant('list' as const),
      kind: fc.constantFrom('bullet' as const, 'ordered' as const, 'check' as const),
      items: fc.array(item, { minLength: 1, maxLength: 3 }),
    });
    const block: fc.Arbitrary<RichBlock> = fc.oneof(
      fc.record({ type: fc.constant('paragraph' as const), spans }),
      fc.record({
        type: fc.constant('heading' as const),
        level: fc.constantFrom(1 as const, 2 as const, 3 as const),
        spans,
      }),
      fc.record({
        type: fc.constant('quote' as const),
        paragraphs: fc.array(spans, { minLength: 1, maxLength: 2 }),
      }),
      fc.record({ type: fc.constant('code' as const), text }),
      list,
    );
    const letters = (s: string) => s.replace(/\s+/g, '');
    fc.assert(
      fc.property(fc.array(block, { maxLength: 4 }), (doc) => {
        const md = toMarkdown(doc);
        const back = parseMarkdown(md);
        expect(letters(blocksToText(back))).toBe(letters(blocksToText(doc)));
        expect(toMarkdown(back)).toBe(md);
      }),
      { numRuns: 3000 },
    );
  });
});

describe('webUrl', () => {
  it('passes web addresses only', () => {
    expect(webUrl('example.com/a b')).toBeNull();
    expect(webUrl(' Example.com/A?q=1 ')).toBe('https://example.com/A?q=1');
    expect(webUrl('http://localhost:3000/x')).toBe('http://localhost:3000/x');
    expect(webUrl('example.com:8080')).toBe('https://example.com:8080');
    for (const bad of [
      'javascript:alert(1)',
      'file:///c:/x',
      'intent://x#Intent;end',
      'https://user:pw@example.com',
      'data:text/html,x',
      'mailto:a@b.co',
      'hello',
      '',
    ])
      expect(webUrl(bad)).toBeNull();
  });
});
