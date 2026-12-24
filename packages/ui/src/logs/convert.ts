import type { Mark, Node } from 'prosemirror-model';
import type { ListBlock, Marks, PictureSource, RichBlock, Span, TextStyle } from '@azu/core';
import { schema } from './schema.js';

const { nodes, marks } = schema;
const SIMPLE = ['bold', 'italic', 'underline', 'strike', 'highlight', 'code'] as const;

function marksOf(m: Marks): Mark[] {
  const out: Mark[] = SIMPLE.filter((k) => m[k]).map((k) => marks[k].create());
  if (m.style) out.push(marks.style.create({ name: m.style }));
  if (m.link !== undefined) out.push(marks.link.create({ href: m.link }));
  return out;
}

const inline = (spans: readonly Span[]): Node[] =>
  spans.flatMap((s) =>
    s.text
      .split('\n')
      .flatMap((line, i) => [
        ...(i > 0 ? [nodes.line_break.create(null, null, marksOf(s.marks))] : []),
        ...(line ? [schema.text(line, marksOf(s.marks))] : []),
      ]),
  );

const listNode = (l: ListBlock): Node =>
  nodes[l.kind].create(
    null,
    l.items.map((i) =>
      nodes.item.create({ checked: i.checked }, [
        nodes.paragraph.create(null, inline(i.spans)),
        ...i.children.map(listNode),
      ]),
    ),
  );

function blockNode(b: RichBlock): Node {
  switch (b.type) {
    case 'paragraph':
      return nodes.paragraph.create(null, inline(b.spans));
    case 'heading':
      return nodes.heading.create({ level: b.level }, inline(b.spans));
    case 'quote':
      return nodes.quote.create(
        null,
        b.paragraphs.map((p) => nodes.paragraph.create(null, inline(p))),
      );
    case 'code':
      return nodes.code_block.create(null, b.text ? schema.text(b.text) : null);
    case 'divider':
      return nodes.divider.create();
    case 'picture':
      return nodes.picture.create({ ...b.source, caption: b.caption });
    case 'list':
      return listNode(b);
  }
}

/** Ends in a paragraph, so there is always a place to write on. */
export function toDoc(blocks: readonly RichBlock[]): Node {
  const content = blocks.filter((b) => b.type !== 'list' || b.items.length > 0).map(blockNode);
  if (content.at(-1)?.type !== nodes.paragraph) content.push(nodes.paragraph.create());
  return nodes.doc.create(null, content);
}

function spansOf(parent: Node): Span[] {
  const out: Span[] = [];
  parent.forEach((n) => {
    const m: { -readonly [K in keyof Marks]: Marks[K] } = {};
    for (const k of SIMPLE) if (marks[k].isInSet(n.marks)) m[k] = true;
    const style = marks.style.isInSet(n.marks);
    if (style) m.style = style.attrs['name'] as TextStyle;
    const link = marks.link.isInSet(n.marks);
    if (link) m.link = String(link.attrs['href']);
    out.push({ text: n.isText ? (n.text ?? '') : '\n', marks: m });
  });
  return out;
}

const children = (n: Node): Node[] => Array.from({ length: n.childCount }, (_, i) => n.child(i));

const listBlock = (n: Node): ListBlock => ({
  type: 'list',
  kind: n.type.name as ListBlock['kind'],
  items: children(n).map((i) => ({
    spans: i.firstChild ? spansOf(i.firstChild) : [],
    checked: n.type === nodes.check && i.attrs['checked'] === true,
    children: children(i).slice(1).map(listBlock),
  })),
});

/** A sheet with no picture yet has nothing to keep. */
const isDraft = (n: Node) =>
  n.type === nodes.picture && n.attrs['attachmentId'] === null && n.attrs['url'] === null;

export function toBlocks(doc: Node): RichBlock[] {
  const kept = children(doc).filter((n) => !isDraft(n));
  return kept.map((n): RichBlock => {
    switch (n.type) {
      case nodes.heading:
        return { type: 'heading', level: n.attrs['level'] as 1 | 2 | 3, spans: spansOf(n) };
      case nodes.quote:
        return { type: 'quote', paragraphs: children(n).map(spansOf) };
      case nodes.code_block:
        return { type: 'code', text: n.textContent };
      case nodes.divider:
        return { type: 'divider' };
      case nodes.picture: {
        const { attachmentId, url } = n.attrs as {
          attachmentId: string | null;
          url: string | null;
        };
        const source: PictureSource = attachmentId === null ? { url: url ?? '' } : { attachmentId };
        return { type: 'picture', source, caption: String(n.attrs['caption']) };
      }
      case nodes.bullet:
      case nodes.ordered:
      case nodes.check:
        return listBlock(n);
      default:
        return { type: 'paragraph', spans: spansOf(n) };
    }
  });
}
