import { webUrl } from './entities/project-link.js';

/**
 * Rich text for logs. The app edits and shows `RichBlock`s; storage, sync and assistants see
 * Markdown. The dialect is ordinary Markdown plus `++underline++`, `==highlight==` and
 * `[text]{.glow}`, with two differences: a single line break is kept, and a line holding only
 * a backslash is an empty paragraph. There is no raw HTML: "<b>" is the text "<b>".
 */
export type TextStyle = 'glow' | 'gold' | 'display';
export const TEXT_STYLES: readonly TextStyle[] = ['glow', 'gold', 'display'];

export interface Marks {
  readonly bold?: true;
  readonly italic?: true;
  readonly underline?: true;
  readonly strike?: true;
  readonly highlight?: true;
  readonly code?: true;
  readonly style?: TextStyle;
  /** Always passed `webUrl`. */
  readonly link?: string;
}

/** A run of text with one set of marks; "\n" inside it is a line break. */
export interface Span {
  readonly text: string;
  readonly marks: Marks;
}

export interface ListItem {
  readonly spans: readonly Span[];
  /** Only in a check list. */
  readonly checked: boolean;
  readonly children: readonly ListBlock[];
}

export interface ListBlock {
  readonly type: 'list';
  readonly kind: 'bullet' | 'ordered' | 'check';
  readonly items: readonly ListItem[];
}

/** Where a picture is: stored in the app, or a page on the web that the browser opens. */
export type PictureSource = { readonly attachmentId: string } | { readonly url: string };

export type RichBlock =
  | { readonly type: 'paragraph'; readonly spans: readonly Span[] }
  | { readonly type: 'heading'; readonly level: 1 | 2 | 3; readonly spans: readonly Span[] }
  | { readonly type: 'quote'; readonly paragraphs: readonly (readonly Span[])[] }
  | { readonly type: 'code'; readonly text: string }
  | { readonly type: 'divider' }
  | { readonly type: 'picture'; readonly source: PictureSource; readonly caption: string }
  | ListBlock;

const MAX_DEPTH = 6;

// ---------------------------------------------------------------------------------------------
// Inline text

type Simple = 'bold' | 'italic' | 'underline' | 'strike' | 'highlight';
const DELIMITERS: readonly (readonly [string, Simple])[] = [
  ['**', 'bold'],
  ['__', 'bold'],
  ['++', 'underline'],
  ['~~', 'strike'],
  ['==', 'highlight'],
  ['*', 'italic'],
  ['_', 'italic'],
];
/** A line break inside a list item or heading, which must stay on one line. */
const BREAK = '<br>';

const isPunct = (c: string | undefined): c is string => c !== undefined && /[!-/:-@[-`{-~]/.test(c);
const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c);
const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);

function sameMarks(a: Marks, b: Marks): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof Marks>;
  return [...keys].every((k) => a[k] === b[k]);
}

/** Joins neighbours with equal marks and drops empty runs. */
export function joinSpans(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    if (s.text === '') continue;
    const last = out.at(-1);
    if (last && sameMarks(last.marks, s.marks))
      out[out.length - 1] = { text: last.text + s.text, marks: last.marks };
    else out.push(s);
  }
  return out;
}

interface Piece {
  text: string;
  marks: Marks;
}

/**
 * Delimiters are matched with a stack: an opener stays in the output as text until its closer
 * turns up, so an unmatched "*" is simply a "*" and nothing is ever lost.
 */
function parseInline(src: string, breaks = false): Span[] {
  const pieces: Piece[] = [];
  const open: { token: string; at: number }[] = [];
  let text = '';
  const flush = () => {
    if (text) pieces.push({ text, marks: {} });
    text = '';
  };
  const mark = (from: number, m: Marks) => {
    for (const p of pieces.slice(from + 1)) p.marks = { ...p.marks, ...m };
    pieces.splice(from, 1);
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === '\\' && isPunct(src[i + 1])) {
      text += src[i + 1] as string;
      i += 2;
      continue;
    }
    if (breaks && src.startsWith(BREAK, i)) {
      text += '\n';
      i += BREAK.length;
      continue;
    }
    if (c === '`') {
      const fence = /^`+/.exec(src.slice(i))?.[0] ?? '`';
      let end = src.indexOf(fence, i + fence.length);
      while (end !== -1 && src[end + fence.length] === '`') {
        let next = end;
        while (src[next] === '`') next++;
        end = src.indexOf(fence, next);
      }
      if (end !== -1) {
        let code = src.slice(i + fence.length, end);
        if (fence.length > 1 && code.startsWith(' ') && code.endsWith(' ') && code.length > 1)
          code = code.slice(1, -1);
        flush();
        if (code) pieces.push({ text: code, marks: { code: true } });
        i = end + fence.length;
        continue;
      }
      text += fence;
      i += fence.length;
      continue;
    }
    if (c === '[') {
      flush();
      open.push({ token: '[', at: pieces.length });
      pieces.push({ text: '[', marks: {} });
      i++;
      continue;
    }
    if (c === ']') {
      const at = open.findLastIndex((o) => o.token === '[');
      const start = open[at];
      const tail = /^\]\(([^()\s]*)\)/.exec(src.slice(i));
      const style = /^\]\{\.([a-z]+)\}/.exec(src.slice(i));
      const url = tail ? webUrl(tail[1] ?? '') : null;
      const named = TEXT_STYLES.find((s) => s === style?.[1]);
      if (start && (url !== null || named)) {
        flush();
        mark(start.at, url !== null ? { link: url } : named ? { style: named } : {});
        open.length = at;
        i += (tail ?? style)?.[0].length ?? 1;
        continue;
      }
      text += ']';
      i++;
      continue;
    }
    // "***" with "*" open closes the inner mark first.
    const inner = src.startsWith('***', i) && open.some((o) => o.token === '*');
    const first = DELIMITERS.find(([d]) => (inner ? d === '*' : src.startsWith(d, i)));
    if (first) {
      const [token, name] = first;
      const before = src[i - 1];
      const after = src[i + token.length];
      const underscore = token.startsWith('_');
      const at = open.findLastIndex((o) => o.token === token);
      const start = open[at];
      if (start && !isSpace(before) && !(underscore && isWord(after))) {
        flush();
        // Nothing between the two: leave them as typed.
        if (start.at < pieces.length - 1) {
          mark(start.at, { [name]: true });
          open.length = at;
          i += token.length;
          continue;
        }
      }
      if (!isSpace(after) && !(underscore && isWord(before))) {
        flush();
        open.push({ token, at: pieces.length });
        pieces.push({ text: token, marks: {} });
      } else text += token;
      i += token.length;
      continue;
    }
    text += c;
    i++;
  }
  flush();
  return joinSpans(pieces);
}

const escapeText = (text: string, oneLine: boolean): string => {
  const out = text
    .replace(/[\\`*_[\]]/g, '\\$&')
    .replace(/([~=+])(?=\1)|(?<=([~=+]))\2|^[~=+]|[~=+]$/g, '\\$&');
  return oneLine ? out.replaceAll(BREAK, `\\${BREAK}`).replaceAll('\n', BREAK) : out;
};

function codeSpan(code: string): string {
  const text = code.replace(/\n/g, ' ');
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  if (longest === 0) return `\`${text}\``;
  const fence = '`'.repeat(longest + 1);
  return `${fence} ${text} ${fence}`;
}

/** Outermost first; the parser undoes them in the same nesting. */
const ORDER: readonly (keyof Marks)[] = [
  'link',
  'style',
  'bold',
  'italic',
  'underline',
  'strike',
  'highlight',
];

function wrap(key: keyof Marks, value: string | true, inner: string): string {
  switch (key) {
    case 'link':
      return `[${inner}](${String(value).replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
    case 'style':
      return `[${inner}]{.${String(value)}}`;
    case 'bold':
      return `**${inner}**`;
    case 'italic':
      return `*${inner}*`;
    case 'underline':
      return `++${inner}++`;
    case 'strike':
      return `~~${inner}~~`;
    default:
      return `==${inner}==`;
  }
}

function writeSpans(spans: readonly Span[], oneLine: boolean, depth = 0): string {
  const key = ORDER[depth];
  if (key === undefined)
    return spans
      .map((s) => (s.marks.code ? codeSpan(s.text) : escapeText(s.text, oneLine)))
      .join('');
  let out = '';
  for (let i = 0; i < spans.length;) {
    const value = spans[i]?.marks[key];
    let j = i + 1;
    while (j < spans.length && spans[j]?.marks[key] === value) j++;
    const inner = writeSpans(spans.slice(i, j), oneLine, depth + 1);
    out += value === undefined ? inner : wrap(key, value, inner);
    i = j;
  }
  return out;
}

/** Marks never start or end on a space: Markdown would not read them back. */
function trimMarks(spans: readonly Span[]): Span[] {
  const blank = (s: Span) => !s.marks.code && s.text.trim() === '';
  const parts: Span[] = [];
  for (const s of spans) {
    const plain = s.marks.code || Object.keys(s.marks).length === 0;
    const pieces = plain ? [s.text] : s.text.split(/(\s+)/).filter((t) => t !== '');
    for (const text of pieces) {
      const part: Span = { text, marks: s.marks };
      const last = parts.at(-1);
      // Spaces next to each other count as one, with the marks they share.
      if (last && blank(last) && blank(part)) {
        const shared = Object.entries(last.marks).filter(
          ([k, v]) => part.marks[k as keyof Marks] === v,
        );
        parts[parts.length - 1] = {
          text: last.text + text,
          marks: Object.fromEntries(shared),
        };
      } else parts.push(part);
    }
  }
  /** For each part, the marks of the nearest words after it. */
  const after: Marks[] = [];
  let near: Marks = {};
  for (const p of [...parts].reverse()) {
    after.push(near);
    if (!blank(p)) near = p.marks;
  }
  after.reverse();
  let before: Marks = {};
  return joinSpans(
    parts.map((p, i): Span => {
      if (!blank(p)) {
        before = p.marks;
        return p;
      }
      // Outermost first: a space is inside a mark only while everything around it is shared.
      const kept: [string, unknown][] = [];
      for (const k of ORDER) {
        if (before[k] !== p.marks[k] || after[i]?.[k] !== p.marks[k]) break;
        if (p.marks[k] !== undefined) kept.push([k, p.marks[k]]);
      }
      return { text: p.text, marks: Object.fromEntries(kept) };
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Blocks

const LIST_LINE = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s(?:\[([ xX])\]\s)?(.*)$/;
const PICTURE_LINE = /^!\[((?:\\.|[^\]\\])*)\]\(([^()\s]+)\)$/;
const ATTACHMENT_ID = /^azu:([0-9a-z-]{1,64})$/;
const unescape = (s: string): string => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');

function parsePicture(line: string): RichBlock | null {
  const m = PICTURE_LINE.exec(line);
  if (!m) return null;
  const caption = unescape(m[1] ?? '');
  const id = ATTACHMENT_ID.exec(m[2] ?? '')?.[1];
  if (id) return { type: 'picture', source: { attachmentId: id }, caption };
  const url = webUrl(m[2] ?? '');
  return url === null ? null : { type: 'picture', source: { url }, caption };
}

interface OpenList {
  readonly indent: number;
  readonly kind: ListBlock['kind'];
  readonly items: { spans: Span[]; checked: boolean; children: ListBlock[] }[];
}

/** Reads the list lines from `start`; returns the blocks and the first line after them. */
function parseList(lines: readonly string[], start: number): { blocks: ListBlock[]; next: number } {
  const blocks: ListBlock[] = [];
  const stack: OpenList[] = [];
  let i = start;
  for (; i < lines.length; i++) {
    const m = LIST_LINE.exec(lines[i] ?? '');
    if (!m) break;
    const indent = (m[1] ?? '').replace(/\t/g, '    ').length;
    const kind = m[4] !== undefined ? 'check' : m[3] !== undefined ? 'ordered' : 'bullet';
    while (stack.length > 1 && indent < (stack.at(-1)?.indent ?? 0)) stack.pop();
    const item = {
      spans: parseInline(m[5] ?? '', true),
      checked: m[4] === 'x' || m[4] === 'X',
      children: [],
    };
    const top = stack.at(-1);
    const deeper = top !== undefined && indent >= top.indent + 2 && stack.length < MAX_DEPTH;
    if (top && !deeper && top.kind === kind) {
      top.items.push(item);
      continue;
    }
    const list: OpenList = { indent: deeper || !top ? indent : top.indent, kind, items: [item] };
    if (top && !deeper) stack.pop();
    const parent = stack.at(-1)?.items.at(-1);
    const block: ListBlock = { type: 'list', kind, items: list.items };
    if (parent) parent.children.push(block);
    else blocks.push(block);
    stack.push(list);
  }
  return { blocks, next: i };
}

export function parseMarkdown(markdown: string): RichBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: RichBlock[] = [];
  let para: string[] = [];
  const endPara = () => {
    if (para.length) out.push({ type: 'paragraph', spans: parseInline(para.join('\n')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() === '') {
      endPara();
      continue;
    }
    if (line === '\\') {
      endPara();
      out.push({ type: 'paragraph', spans: [] });
      continue;
    }
    const fence = /^(`{3,})[^`]*$/.exec(line)?.[1];
    if (fence) {
      const end = lines.indexOf(fence, i + 1);
      if (end !== -1) {
        endPara();
        out.push({ type: 'code', text: lines.slice(i + 1, end).join('\n') });
        i = end;
        continue;
      }
    }
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    if (heading) {
      endPara();
      out.push({
        type: 'heading',
        level: Math.min(heading[1]?.length ?? 1, 3) as 1 | 2 | 3,
        spans: parseInline(heading[2] ?? '', true),
      });
      continue;
    }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
      endPara();
      out.push({ type: 'divider' });
      continue;
    }
    const picture = parsePicture(line);
    if (picture) {
      endPara();
      out.push(picture);
      continue;
    }
    if (line.startsWith('>')) {
      endPara();
      const quoted: string[][] = [[]];
      for (; lines[i]?.startsWith('>'); i++) {
        const q = (lines[i] ?? '').replace(/^> ?/, '');
        if (q === '') quoted.push([]);
        else quoted.at(-1)?.push(q);
      }
      i--;
      out.push({
        type: 'quote',
        paragraphs: quoted.filter((q) => q.length).map((q) => parseInline(q.join('\n'))),
      });
      continue;
    }
    if (LIST_LINE.test(line)) {
      endPara();
      const { blocks, next } = parseList(lines, i);
      out.push(...blocks);
      i = next - 1;
      continue;
    }
    para.push(line);
  }
  endPara();
  return out.filter((b) => b.type !== 'quote' || b.paragraphs.length > 0);
}

/** Keeps a paragraph's line from reading as a heading, list, quote, rule or picture. */
const guardLine = (line: string): string =>
  line
    .replace(/^(\s*)(#{1,6} |>|[-+]\s|-{3,}$|!\[)/, '$1\\$2')
    .replace(/^(\s*\d{1,9})([.)]\s)/, '$1\\$2');

/** What is cut off goes before escaping, which looks at what stands next to a sign. */
function trimEnds(spans: readonly Span[], start: RegExp, end: RegExp): Span[] {
  const out = [...spans];
  const cut = (i: number, what: RegExp): boolean => {
    const s = out.at(i);
    if (!s || s.marks.code) return false;
    const text = s.text.replace(what, '');
    out.splice(i, 1, ...(text === '' ? [] : [{ ...s, text }]));
    return text === '';
  };
  while (cut(0, start));
  while (cut(-1, end));
  return out;
}

/** Lines of a paragraph; the empty ones at its ends would be dropped. */
const writeLines = (spans: readonly Span[]): string =>
  writeSpans(trimEnds(trimMarks(spans), /^\s*\n/, /\n\s*$/), false);

const writeParagraph = (spans: readonly Span[]): string =>
  writeLines(spans)
    .split('\n')
    // A blank line would end the paragraph; an empty one inside it is dropped.
    .filter((l) => l.trim() !== '')
    .map(guardLine)
    .join('\n');

const writeLine = (spans: readonly Span[]): string =>
  writeSpans(trimEnds(trimMarks(spans), /^\s+/, /\s+$/), true).trim();

function writeList(list: ListBlock, depth: number): string[] {
  const pad = '    '.repeat(depth);
  return list.items.flatMap((item, i) => {
    const sign =
      list.kind === 'ordered'
        ? `${String(i + 1)}. `
        : list.kind === 'check'
          ? `- [${item.checked ? 'x' : ' '}] `
          : '- ';
    return [
      `${pad}${sign}${writeLine(item.spans)}`,
      ...item.children.flatMap((c) => writeList(c, depth + 1)),
    ];
  });
}

export function toMarkdown(blocks: readonly RichBlock[]): string {
  const parts = blocks.map((b): string => {
    switch (b.type) {
      case 'paragraph':
        return writeParagraph(b.spans) || '\\';
      case 'heading':
        return `${'#'.repeat(b.level)} ${writeLine(b.spans)}`;
      case 'quote':
        return b.paragraphs
          .map(writeLines)
          .map((p) =>
            p
              .split('\n')
              .filter((l) => l.trim() !== '')
              .map((l) => `> ${l}`)
              .join('\n'),
          )
          .filter((p) => p !== '')
          .join('\n>\n');
      case 'code': {
        const longest = Math.max(2, ...(b.text.match(/`+/g) ?? []).map((r) => r.length));
        const fence = '`'.repeat(longest + 1);
        return `${fence}\n${b.text}\n${fence}`;
      }
      case 'divider':
        return '---';
      case 'picture': {
        const target = 'url' in b.source ? b.source.url : `azu:${b.source.attachmentId}`;
        const caption = b.caption.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&');
        return `![${caption}](${target.replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
      }
      case 'list':
        return writeList(b, 0).join('\n');
    }
  });
  const written = parts.filter((p) => p !== '');
  while (written.at(-1) === '\\') written.pop();
  return written.join('\n\n');
}

/** Plain text from before rich text, shown exactly as it was typed. */
export function plainToBlocks(text: string): RichBlock[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n\n/)
    .map((p) => ({ type: 'paragraph', spans: p ? [{ text: p, marks: {} }] : [] }));
}

export const noteBlocks = (n: {
  readonly body: string;
  readonly format: 'plain' | 'markdown';
}): RichBlock[] => (n.format === 'markdown' ? parseMarkdown(n.body) : plainToBlocks(n.body));

/** The words alone, for previews and search. */
export function blocksToText(blocks: readonly RichBlock[]): string {
  const spans = (s: readonly Span[]) => s.map((x) => x.text).join('');
  const list = (l: ListBlock): string[] =>
    l.items.flatMap((i) => [spans(i.spans), ...i.children.flatMap(list)]);
  return blocks
    .flatMap((b): string[] => {
      switch (b.type) {
        case 'paragraph':
        case 'heading':
          return [spans(b.spans)];
        case 'quote':
          return b.paragraphs.map(spans);
        case 'code':
          return [b.text];
        case 'picture':
          return [b.caption];
        case 'divider':
          return [];
        case 'list':
          return list(b);
      }
    })
    .filter((t) => t.trim() !== '')
    .join('\n');
}

/** Ids of the stored pictures a text shows. */
export const pictureIds = (blocks: readonly RichBlock[]): string[] =>
  blocks.flatMap((b) =>
    b.type === 'picture' && 'attachmentId' in b.source ? [b.source.attachmentId] : [],
  );
