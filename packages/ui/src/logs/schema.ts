import { type Attrs, Schema } from 'prosemirror-model';
import { TEXT_STYLES, webUrl } from '@azu/core';

/**
 * What the editor can hold: exactly the blocks and marks of core's rich text, so nothing typed
 * or pasted is lost when it is saved. `parseDOM` is also the filter for pasted web pages.
 */
export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'inline*',
      parseDOM: [{ tag: 'p' }],
      toDOM: () => ['p', 0],
    },
    heading: {
      group: 'block',
      content: 'inline*',
      attrs: { level: { default: 1 } },
      defining: true,
      parseDOM: [
        { tag: 'h1', attrs: { level: 1 } },
        { tag: 'h2', attrs: { level: 1 } },
        { tag: 'h3', attrs: { level: 2 } },
        { tag: 'h4', attrs: { level: 3 } },
        { tag: 'h5', attrs: { level: 3 } },
        { tag: 'h6', attrs: { level: 3 } },
      ],
      toDOM: (n) => [`h${String(Number(n.attrs['level']) + 1)}`, 0],
    },
    quote: {
      group: 'block',
      content: 'paragraph+',
      defining: true,
      parseDOM: [{ tag: 'blockquote' }],
      toDOM: () => ['blockquote', 0],
    },
    code_block: {
      group: 'block',
      content: 'text*',
      marks: '',
      code: true,
      defining: true,
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
      toDOM: () => ['pre', ['code', 0]],
    },
    divider: { group: 'block', parseDOM: [{ tag: 'hr' }], toDOM: () => ['hr'] },
    /**
     * `attachmentId` or `url`, never both. With neither it is a handwritten sheet that is not
     * stored yet; `draft` tells such sheets apart. Pictures inside a pasted page are left out.
     */
    picture: {
      group: 'block',
      atom: true,
      draggable: false,
      attrs: {
        attachmentId: { default: null },
        url: { default: null },
        caption: { default: '' },
        draft: { default: null },
      },
      toDOM: (n) => ['figure', String(n.attrs['caption'])],
    },
    bullet: {
      group: 'block list',
      content: 'item+',
      parseDOM: [{ tag: 'ul' }],
      toDOM: () => ['ul', 0],
    },
    ordered: {
      group: 'block list',
      content: 'item+',
      parseDOM: [{ tag: 'ol' }],
      toDOM: () => ['ol', 0],
    },
    check: {
      group: 'block list',
      content: 'item+',
      parseDOM: [{ tag: 'ul.azu-checks', priority: 60 }],
      toDOM: () => ['ul', { class: 'azu-checks' }, 0],
    },
    /** One kind for all lists, so a list changes kind without touching its items. */
    item: {
      content: 'paragraph list*',
      attrs: { checked: { default: false } },
      defining: true,
      parseDOM: [
        { tag: 'li', getAttrs: (el): Attrs => ({ checked: el.classList.contains('is-done') }) },
      ],
      toDOM: (n) => ['li', n.attrs['checked'] ? { class: 'is-done' } : {}, 0],
    },
    text: { group: 'inline' },
    line_break: {
      group: 'inline',
      inline: true,
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
    },
  },
  marks: {
    link: {
      attrs: { href: {} },
      inclusive: false,
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs: (el): Attrs | false => {
            const href = webUrl(el.getAttribute('href') ?? '');
            return href === null ? false : { href };
          },
        },
      ],
      // Not an anchor: the page itself must never follow a link, the app opens it outside.
      toDOM: (m) => ['span', { class: 'azu-rich-link', title: String(m.attrs['href']) }, 0],
    },
    style: {
      attrs: { name: {} },
      parseDOM: TEXT_STYLES.map((name) => ({ tag: `span.azu-style-${name}`, attrs: { name } })),
      toDOM: (m) => ['span', { class: `azu-style-${String(m.attrs['name'])}` }, 0],
    },
    highlight: { parseDOM: [{ tag: 'mark' }], toDOM: () => ['mark', 0] },
    bold: {
      parseDOM: [{ tag: 'strong' }, { tag: 'b' }, { style: 'font-weight=bold' }],
      toDOM: () => ['strong', 0],
    },
    italic: {
      parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }],
      toDOM: () => ['em', 0],
    },
    underline: { parseDOM: [{ tag: 'u' }], toDOM: () => ['u', 0] },
    strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }], toDOM: () => ['s', 0] },
    code: { parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] },
  },
});
