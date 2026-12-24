import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  baseKeymap,
  chainCommands,
  exitCode,
  setBlockType,
  toggleMark,
} from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import type { MarkType, Node, NodeType } from 'prosemirror-model';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { type Command, EditorState, Plugin, TextSelection } from 'prosemirror-state';
import { EditorView, type NodeView } from 'prosemirror-view';
import {
  type EntityId,
  type Ink,
  linkHost,
  type PictureSource,
  type RichBlock,
  type TextStyle,
  webUrl,
} from '@azu/core';
import type { AzuApi } from '../api.js';
import { Icon, type IconName } from '../components/Icon.js';
import { PictureFigure } from '../components/Picture.js';
import { readPicture } from '../files.js';
import { inkFile } from '../ink/draw.js';
import { InkBlock, type InkDesk, type InkPlace, type OpenPad } from '../ink/InkBlock.js';
import { PenToText } from '../ink/PenToText.js';
import type { PickedFile } from '../api.js';
import { toBlocks, toDoc } from './convert.js';
import { makeRoom } from './room.js';
import { schema } from './schema.js';

const { nodes, marks } = schema;

const FULL =
  'This is as long as one note or page can be, so that was not added. Continue in a new one.';

export interface RichEditorProps {
  readonly api: AzuApi;
  readonly blocks: readonly RichBlock[];
  readonly label: string;
  readonly placeholder: string;
  readonly autoFocus?: boolean;
  /** Called on every change. Reading the text costs time, so the caller does it when it saves. */
  readonly onChange: (read: () => RichBlock[]) => void;
  /** Stores a picture with this log. A string says why it did not work. */
  readonly storePicture: (file: PickedFile) => Promise<{ readonly id: EntityId } | string>;
  readonly onOpenPicture: (id: EntityId) => void;
  /** An open handwritten sheet's way to be stored before the log closes; null when it is. */
  readonly holdInk: (settle: (() => Promise<void>) | null) => void;
}

/** What the toolbar shows as pressed. */
interface Active {
  readonly marks: ReadonlySet<string>;
  readonly style: TextStyle | null;
  readonly block: string;
  readonly list: string | null;
  readonly link: string | null;
}
const NOTHING: Active = {
  marks: new Set(),
  style: null,
  block: 'paragraph',
  list: null,
  link: null,
};

/** The innermost list around the selection. */
function listAt(state: EditorState): { readonly pos: number; readonly node: Node } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.spec.group?.includes('list')) return { pos: $from.before(d), node };
  }
  return null;
}

function activeIn(state: EditorState): Active {
  const { from, to, $from, empty } = state.selection;
  const here = state.storedMarks ?? $from.marks();
  const has = (t: MarkType) =>
    empty ? t.isInSet(here) !== undefined : state.doc.rangeHasMark(from, to, t);
  const style = marks.style.isInSet(empty ? here : (state.doc.nodeAt(from)?.marks ?? []));
  // Just inside a link the mark is not "stored", because typing there leaves the link.
  const link = marks.link.isInSet([
    ...($from.nodeAfter?.marks ?? []),
    ...($from.nodeBefore?.marks ?? []),
  ]);
  const inQuote = $from.depth > 1 && $from.node(1).type === nodes.quote;
  return {
    marks: new Set(
      Object.values(marks)
        .filter(has)
        .map((t) => t.name),
    ),
    style: (style?.attrs['name'] as TextStyle | undefined) ?? null,
    block: inQuote
      ? 'quote'
      : $from.parent.type === nodes.heading
        ? `heading${String($from.parent.attrs['level'])}`
        : $from.parent.type.name,
    list: listAt(state)?.node.type.name ?? null,
    link: link ? String(link.attrs['href']) : null,
  };
}

const toggleList =
  (type: NodeType): Command =>
  (state, dispatch, view) => {
    const at = listAt(state);
    if (!at)
      return chainCommands(wrapInList(type), toParagraphThen(wrapInList(type)))(
        state,
        dispatch,
        view,
      );
    if (at.node.type === type) return liftListItem(nodes.item)(state, dispatch, view);
    dispatch?.(state.tr.setNodeMarkup(at.pos, type));
    return true;
  };

/** A heading cannot sit in a list, so it becomes plain text first. */
const toParagraphThen =
  (next: Command): Command =>
  (state, dispatch, view) => {
    let after = state;
    const made = setBlockType(nodes.paragraph)(state, (tr) => {
      after = state.apply(tr);
      dispatch?.(tr);
    });
    return made && next(dispatch ? (view?.state ?? after) : after, dispatch, view);
  };

/** Items of a list are plain text; a list is left first, then the style can be chosen. */
const setBlock =
  (type: NodeType, attrs?: { level: number }): Command =>
  (state, dispatch, view) =>
    (listAt(state) ? liftListItem(nodes.item) : setBlockType(type, attrs))(state, dispatch, view);

const toggleQuote: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  const top = $from.node(1);
  const range = $from.blockRange($to, (n) => n.type === nodes.doc || n.type === nodes.quote);
  if (!range) return false;
  if (top.type === nodes.quote) {
    dispatch?.(state.tr.lift(range, 0));
    return true;
  }
  if (!nodes.quote.validContent(state.doc.slice(range.start, range.end).content)) return false;
  dispatch?.(state.tr.wrap(range, [{ type: nodes.quote }]).scrollIntoView());
  return true;
};

const lineBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(nodes.line_break.create()).scrollIntoView());
  return true;
});

const plugins = [
  inputRules({
    rules: [
      wrappingInputRule(/^\s*([-*])\s$/, nodes.bullet),
      wrappingInputRule(/^(\d+)\.\s$/, nodes.ordered),
      wrappingInputRule(/^\[ ?\]\s$/, nodes.check),
      wrappingInputRule(/^>\s$/, nodes.quote),
      textblockTypeInputRule(/^(#{1,3})\s$/, nodes.heading, (m) => ({ level: m[1]?.length ?? 1 })),
      textblockTypeInputRule(/^```$/, nodes.code_block),
    ],
  }),
  keymap({
    'Mod-z': undo,
    'Shift-Mod-z': redo,
    'Mod-y': redo,
    'Mod-b': toggleMark(marks.bold),
    'Mod-i': toggleMark(marks.italic),
    'Mod-u': toggleMark(marks.underline),
    'Shift-Mod-h': toggleMark(marks.highlight),
    Enter: splitListItem(nodes.item, { checked: false }),
    'Shift-Enter': lineBreak,
    Tab: sinkListItem(nodes.item),
    'Shift-Tab': liftListItem(nodes.item),
  }),
  keymap(baseKeymap),
  history(),
  // There is always a line to write on after a picture, a list or a quote.
  new Plugin({
    appendTransaction: (_, __, state) =>
      state.doc.lastChild?.type === nodes.paragraph
        ? null
        : state.tr.insert(state.doc.content.size, nodes.paragraph.create()),
  }),
];

/** A list item; its check box is only drawn in a check list (azu.css). */
function itemView(first: Node, view: EditorView, getPos: () => number | undefined): NodeView {
  let node = first;
  const dom = document.createElement('li');
  const box = document.createElement('button');
  box.type = 'button';
  box.className = 'azu-check-box';
  box.contentEditable = 'false';
  box.setAttribute('role', 'checkbox');
  box.setAttribute('aria-label', 'Done');
  const mark = document.createElement('span');
  mark.className = 'azu-check-mark';
  box.append(mark);
  const contentDOM = document.createElement('div');
  dom.append(box, contentDOM);
  const show = () => {
    const done = node.attrs['checked'] === true;
    dom.classList.toggle('is-done', done);
    box.setAttribute('aria-checked', String(done));
  };
  show();
  // Keeps the keyboard and the cursor where they are.
  box.addEventListener('pointerdown', (e) => {
    e.preventDefault();
  });
  box.addEventListener('click', () => {
    const pos = getPos();
    if (pos === undefined) return;
    view.dispatch(
      view.state.tr.setNodeMarkup(pos, null, { checked: node.attrs['checked'] !== true }),
    );
  });
  return {
    dom,
    contentDOM,
    update: (next) => {
      if (next.type !== nodes.item) return false;
      node = next;
      show();
      return true;
    },
    stopEvent: (e) => box.contains(e.target as globalThis.Node),
    ignoreMutation: (m) => m.type !== 'selection' && !contentDOM.contains(m.target),
  };
}

/** What a picture in the text needs from the editor around it. */
interface PictureDesk {
  readonly api: AzuApi;
  readonly ink: InkDesk;
  readonly onOpen: (id: EntityId) => void;
  readonly storeInk: (
    find: FindNode,
    ink: Ink,
    storing: (id: EntityId) => void,
  ) => Promise<string | null>;
}

/** Where a node is in a document; null when it was deleted. */
type FindNode = (doc: Node) => number | null;

function pictureView(
  first: Node,
  view: EditorView,
  getPos: () => number | undefined,
  desk: PictureDesk,
): NodeView {
  let node = first;
  const dom = document.createElement('div');
  dom.className = 'azu-figure-slot';
  dom.contentEditable = 'false';
  const root: Root = createRoot(dom);
  const { attachmentId, url, draft } = first.attrs as {
    attachmentId: string | null;
    url: string | null;
    draft: string | null;
  };
  /** The picture that this handwritten sheet was just stored as. */
  let storedAs: string | null = null;
  const remove = () => {
    const pos = getPos();
    if (pos !== undefined) view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
  };
  const place: InkPlace = {
    store: (ink) =>
      desk.storeInk(
        (doc) => {
          let at: number | null = null;
          doc.forEach((n, pos) => {
            if (n.type === nodes.picture && n.eq(node)) at = pos;
          });
          return at;
        },
        ink,
        (id) => {
          storedAs = id;
        },
      ),
    remove,
    toText: (lines) => {
      const pos = getPos();
      if (pos === undefined) return;
      const text = lines.map((l) => nodes.paragraph.create(null, schema.text(l)));
      view.dispatch(view.state.tr.replaceWith(pos, pos + node.nodeSize, text).scrollIntoView());
    },
  };
  const inkEditor = (ink: Ink | null) => <InkBlock ink={ink} desk={desk.ink} place={place} />;
  if (attachmentId === null && url === null) root.render(inkEditor(null));
  else
    root.render(
      <PictureFigure
        api={desk.api}
        source={attachmentId === null ? { url: url ?? '' } : { attachmentId }}
        caption={String(first.attrs['caption'])}
        onOpen={desk.onOpen}
        onCaption={(caption) => {
          const pos = getPos();
          if (pos !== undefined)
            view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, caption }));
        }}
        onRemove={remove}
        inkEditor={inkEditor}
      />,
    );
  return {
    dom,
    update: (next) => {
      if (next.type !== nodes.picture) return false;
      const id = next.attrs['attachmentId'] as string | null;
      // Storing an open sheet gives it a new picture; the sheet itself stays as it is.
      const same = id === node.attrs['attachmentId'] || (id !== null && id === storedAs);
      if (!same || next.attrs['url'] !== url || next.attrs['draft'] !== draft) return false;
      node = next;
      return true;
    },
    stopEvent: () => true,
    ignoreMutation: () => true,
    destroy: () => {
      // Not while React is in the middle of the render that removed the editor.
      setTimeout(() => {
        root.unmount();
      });
    },
  };
}

type Tray = 'style' | 'list' | 'picture' | 'link' | 'pen';

/** The writing area with its toolbar. The text is the browser's to edit; this only shapes it. */
export default function RichEditor(props: RichEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const [active, setActive] = useState<Active>(NOTHING);
  const [tray, setTray] = useState<Tray | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The strip that turns writing into text is open. */
  const [strip, setStrip] = useState(false);
  const [inking, setInking] = useState(false);
  const pad = useRef<OpenPad | null>(null);
  const inkTools = useRef<HTMLDivElement>(null);

  const addPictures = async (files: readonly File[]) => {
    setMessage(null);
    setBusy(true);
    try {
      for (const f of files) {
        const read = await readPicture(f);
        if (!read.ok) {
          setMessage(
            read.problem === 'too_big'
              ? `“${f.name}” is over 10 MB. Put it on Google Drive or another site, then paste its link here.`
              : `“${f.name}” is a kind of picture this app cannot show. Save it as JPG or PNG first.`,
          );
          setTray('picture');
          return;
        }
        const stored = await latest.current.storePicture(read.file);
        if (typeof stored === 'string') {
          setMessage(stored);
          setTray('picture');
          return;
        }
        insertPicture({ attachmentId: stored.id });
      }
      setTray(null);
    } finally {
      setBusy(false);
    }
  };
  const insertPicture = (source: PictureSource) => {
    insertNode(nodes.picture.create({ ...source }));
  };
  const insertNode = (node: Node) => {
    const v = view.current;
    if (!v) return;
    const { $from } = v.state.selection;
    // After the block the cursor is in, so a list or a sentence is not cut in two.
    const at = $from.depth === 0 ? v.state.selection.to : $from.after(1);
    const tr = v.state.tr.insert(at, node);
    const rest = tr.doc.nodeAt(at + 1);
    if (rest?.type !== nodes.paragraph) tr.insert(at + 1, nodes.paragraph.create());
    v.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(at + 2))).scrollIntoView());
  };
  /** Text from the pen goes where the cursor is, with a space between it and the words around it. */
  const insertWritten = (text: string) => {
    const v = view.current;
    if (!v) return;
    const { $from } = v.state.selection;
    const { parent, parentOffset } = $from;
    const before = parent.textBetween(0, parentOffset, undefined, ' ');
    const after = parent.textBetween(parentOffset, parent.content.size, undefined, ' ');
    const lead = before === '' || /\s$/.test(before) ? '' : ' ';
    const trail = /^\w/.test(after) ? ' ' : '';
    v.dispatch(v.state.tr.insertText(`${lead}${text}${trail}`).scrollIntoView());
  };
  const add = useRef(addPictures);
  useEffect(() => {
    add.current = addPictures;
  });

  useEffect(() => {
    if (!host.current) return;
    const { api, blocks, label, placeholder, autoFocus } = latest.current;
    const pictures = (list: FileList | undefined) =>
      [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
    const fits = makeRoom();
    const ink: InkDesk = {
      handwriting: api.handwriting,
      refusal: () =>
        (api.plus?.view().limits.handwritingToText ?? true)
          ? null
          : 'Turning handwriting into text comes with Questline Plus.',
      tools: () => inkTools.current,
      open: (next) => {
        const last = pad.current;
        pad.current = next;
        setInking(true);
        setTray(null);
        setStrip(false);
        if (last) void last.finish();
      },
      closed: (which) => {
        if (pad.current !== which) return;
        pad.current = null;
        setInking(false);
      },
      hold: (settle) => {
        latest.current.holdInk(settle);
      },
    };
    const desk: PictureDesk = {
      api,
      ink,
      onOpen: (id) => {
        latest.current.onOpenPicture(id);
      },
      storeInk: async (find, sheet, storing) => {
        if (find(v.state.doc) === null) return null;
        const stored = await latest.current.storePicture(await inkFile(sheet));
        if (typeof stored === 'string') return stored;
        const pos = find(v.state.doc);
        if (pos === null) return null;
        storing(stored.id);
        const attrs = { ...v.state.doc.nodeAt(pos)?.attrs, attachmentId: stored.id };
        // Not a step to undo: the sheet has its own Undo.
        const tr = v.state.tr.setNodeMarkup(pos, null, attrs).setMeta('addToHistory', false);
        // The log may have closed while this was stored. Its last text still gets the sheet.
        if (v.isDestroyed) {
          const { doc } = tr;
          latest.current.onChange(() => toBlocks(doc));
        } else v.dispatch(tr);
        return null;
      },
    };
    const v = new EditorView(host.current, {
      state: EditorState.create({ doc: toDoc(blocks), plugins }),
      attributes: {
        class: 'azu-rich azu-editor',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': label,
        'data-placeholder': placeholder,
      },
      // Room for the toolbar and the keyboard's edge under the line being written.
      scrollMargin: { top: 80, bottom: 120, left: 0, right: 0 },
      scrollThreshold: { top: 80, bottom: 120, left: 0, right: 0 },
      nodeViews: {
        item: itemView,
        picture: (n, vw, pos) => pictureView(n, vw, pos, desk),
      },
      handlePaste: (_, e) => {
        const files = pictures(e.clipboardData?.files);
        if (files.length === 0) return false;
        void add.current(files);
        return true;
      },
      handleDrop: (_, e) => {
        const files = pictures(e.dataTransfer?.files);
        if (files.length === 0) return false;
        void add.current(files);
        return true;
      },
      dispatchTransaction(tr) {
        if (!fits(tr)) {
          setMessage(FULL);
          return;
        }
        const state = v.state.apply(tr);
        v.updateState(state);
        mark(state);
        setActive(activeIn(state));
        if (tr.docChanged) {
          const { doc } = state;
          setMessage(null);
          latest.current.onChange(() => toBlocks(doc));
        }
      },
    });
    const mark = (state: EditorState) => {
      const only = state.doc.childCount === 1 ? state.doc.firstChild : null;
      v.dom.classList.toggle('is-empty', only?.type === nodes.paragraph && only.content.size === 0);
    };
    mark(v.state);
    view.current = v;
    if (autoFocus) v.focus();
    return () => {
      view.current = null;
      v.destroy();
    };
  }, []);

  const run = (c: Command) => {
    const v = view.current;
    if (!v) return;
    c(v.state, v.dispatch, v);
    v.focus();
  };
  const toggleTray = (t: Tray) => {
    setMessage(null);
    setTray(tray === t ? null : t);
  };
  const setStyle = (name: TextStyle): Command =>
    active.style === name
      ? toggleMark(marks.style)
      : (state, dispatch) => {
          const m = marks.style.create({ name });
          const { from, to, empty } = state.selection;
          dispatch?.(empty ? state.tr.addStoredMark(m) : state.tr.addMark(from, to, m));
          return true;
        };
  const button = (
    icon: ReactNode,
    label: string,
    pressed: boolean,
    onClick: () => void,
    className = '',
  ) => (
    <button
      type="button"
      className={`azu-tool ${className}`}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onPointerDown={(e) => {
        // The text keeps the focus, so the keyboard stays up and the selection stays.
        e.preventDefault();
      }}
      onClick={onClick}
    >
      {icon}
    </button>
  );
  const choice = (
    label: string,
    pressed: boolean,
    c: Command,
    className?: string,
    icon?: IconName,
  ) => (
    <button
      type="button"
      className={`azu-tool-choice ${className ?? ''}`}
      aria-pressed={pressed}
      onPointerDown={(e) => {
        e.preventDefault();
      }}
      onClick={() => {
        run(c);
      }}
    >
      {icon && <Icon name={icon} />}
      {label}
    </button>
  );

  return (
    <div className="azu-write">
      <div ref={host} />
      <div className={`azu-tools${inking ? ' is-inking' : ''}`}>
        <div ref={inkTools} />
        {strip && props.api.handwriting && (
          <div className="azu-tray">
            <PenToText handwriting={props.api.handwriting} onText={insertWritten} />
            <button
              type="button"
              className="azu-tool-choice"
              onClick={() => {
                setStrip(false);
              }}
            >
              Close
            </button>
          </div>
        )}
        {(tray || active.link || message) && (
          <div className="azu-tray" role="group" aria-label="More formatting">
            {message && (
              <p className="azu-error" role="alert">
                {message}
              </p>
            )}
            {!tray && active.link && (
              <LinkRow
                href={active.link}
                onOpen={(href) => {
                  void props.api.openLink(href);
                }}
                onRemove={() => {
                  run(removeLink);
                }}
              />
            )}
            {tray === 'style' && (
              <div className="azu-tray-row">
                {choice('Text', active.block === 'paragraph', setBlock(nodes.paragraph))}
                {choice(
                  'Title',
                  active.block === 'heading1',
                  setBlock(nodes.heading, { level: 1 }),
                  'is-title',
                )}
                {choice(
                  'Heading',
                  active.block === 'heading2',
                  setBlock(nodes.heading, { level: 2 }),
                  'is-heading',
                )}
                {choice('Quote', active.block === 'quote', toggleQuote)}
                {choice('Glow', active.style === 'glow', setStyle('glow'), 'azu-style-glow')}
                {choice('Gold', active.style === 'gold', setStyle('gold'), 'azu-style-gold')}
                {choice(
                  'Display',
                  active.style === 'display',
                  setStyle('display'),
                  'azu-style-display',
                )}
                {choice(
                  'Strike',
                  active.marks.has('strike'),
                  toggleMark(marks.strike),
                  'is-strike',
                )}
                {choice('Undo', false, undo)}
                {choice('Redo', false, redo)}
              </div>
            )}
            {tray === 'list' && (
              <div className="azu-tray-row">
                {choice(
                  'Checklist',
                  active.list === 'check',
                  toggleList(nodes.check),
                  '',
                  'checklist',
                )}
                {choice('Bullets', active.list === 'bullet', toggleList(nodes.bullet), '', 'list')}
                {choice('Numbers', active.list === 'ordered', toggleList(nodes.ordered))}
                {choice('Indent', false, sinkListItem(nodes.item))}
                {choice('Outdent', false, liftListItem(nodes.item))}
              </div>
            )}
            {tray === 'picture' && (
              <>
                <label className="azu-outline-button azu-file-button">
                  {busy ? 'Adding…' : 'Choose a picture'}
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    className="azu-sr"
                    disabled={busy}
                    onChange={(e) => {
                      const files = [...(e.target.files ?? [])];
                      e.target.value = '';
                      if (files.length > 0) void addPictures(files);
                    }}
                  />
                </label>
                <AddressRow
                  label="Or link to a picture on the web"
                  action="Add"
                  onAdd={(url) => {
                    insertPicture({ url });
                    setTray(null);
                    setMessage(null);
                    view.current?.focus();
                  }}
                />
              </>
            )}
            {tray === 'pen' && (
              <PenChoice
                reads={props.api.handwriting !== undefined}
                onKeep={() => {
                  setTray(null);
                  insertNode(nodes.picture.create({ draft: crypto.randomUUID() }));
                }}
                onText={() => {
                  setTray(null);
                  setStrip(true);
                }}
              />
            )}
            {tray === 'link' && (
              <AddressRow
                label="Link to a page"
                action="Add link"
                onAdd={(url) => {
                  run(addLink(url));
                  setTray(null);
                }}
              />
            )}
          </div>
        )}
        <div className="azu-tool-row" role="toolbar" aria-label="Formatting">
          {button(
            'B',
            'Bold',
            active.marks.has('bold'),
            () => {
              run(toggleMark(marks.bold));
            },
            'is-bold',
          )}
          {button(
            'I',
            'Italic',
            active.marks.has('italic'),
            () => {
              run(toggleMark(marks.italic));
            },
            'is-italic',
          )}
          {button(
            'U',
            'Underline',
            active.marks.has('underline'),
            () => {
              run(toggleMark(marks.underline));
            },
            'is-underline',
          )}
          {button(<mark>H</mark>, 'Highlight', active.marks.has('highlight'), () => {
            run(toggleMark(marks.highlight));
          })}
          {button('Aa', 'Text style', tray === 'style', () => {
            toggleTray('style');
          })}
          {button(<Icon name="pen" />, 'Write with a pen', tray === 'pen' || strip, () => {
            if (strip) setStrip(false);
            else toggleTray('pen');
          })}
          {button(<Icon name="list" />, 'Lists', tray === 'list' || active.list !== null, () => {
            toggleTray('list');
          })}
          {button(<Icon name="picture" />, 'Add a picture', tray === 'picture', () => {
            toggleTray('picture');
          })}
          {button(
            <Icon name="link" />,
            'Add a link',
            tray === 'link' || active.link !== null,
            () => {
              toggleTray('link');
            },
          )}
        </div>
      </div>
    </div>
  );
}

/** How writing with the pen is kept: as it is, or as text. */
function PenChoice({
  reads,
  onKeep,
  onText,
}: {
  /** The app can read handwriting itself. */
  readonly reads: boolean;
  readonly onKeep: () => void;
  readonly onText: () => void;
}) {
  return (
    <>
      <div className="azu-pen-choice">
        <button type="button" onClick={onKeep}>
          <Icon name="pen" />
          <span>
            <strong>Keep my handwriting</strong>
            <small>Write or draw on a sheet in this page</small>
          </span>
        </button>
        {reads && (
          <button type="button" onClick={onText}>
            <Icon name="text" />
            <span>
              <strong>Turn into text</strong>
              <small>Write by hand and get normal text</small>
            </span>
          </button>
        )}
      </div>
      {!reads && (
        <p className="azu-muted">
          For normal text, write with the pen straight on the lines of this page. iPads and Windows
          tablets turn that into text themselves when their handwriting setting is on.
        </p>
      )}
    </>
  );
}

const addLink =
  (href: string): Command =>
  (state, dispatch) => {
    const m = marks.link.create({ href });
    const { from, to, empty } = state.selection;
    dispatch?.(
      empty
        ? state.tr.insert(from, schema.text(linkHost(href), [m])).scrollIntoView()
        : state.tr.addMark(from, to, m),
    );
    return true;
  };

/** Takes the link off the whole run of text the cursor is in. */
const removeLink: Command = (state, dispatch) => {
  const { $from } = state.selection;
  const start = $from.start();
  const tr = state.tr;
  $from.parent.forEach((n, offset) => {
    const from = start + offset;
    const to = from + n.nodeSize;
    if (marks.link.isInSet(n.marks) && from <= $from.pos && to >= $from.pos)
      tr.removeMark(from, to, marks.link);
  });
  dispatch?.(tr);
  return true;
};

function LinkRow({
  href,
  onOpen,
  onRemove,
}: {
  readonly href: string;
  readonly onOpen: (href: string) => void;
  readonly onRemove: () => void;
}) {
  return (
    <div className="azu-tray-row">
      <button
        type="button"
        className="azu-tool-choice azu-tray-link"
        onClick={() => {
          onOpen(href);
        }}
      >
        <Icon name="out" />
        <span>Open {linkHost(href)}</span>
      </button>
      <button type="button" className="azu-tool-choice" onClick={onRemove}>
        Remove link
      </button>
    </div>
  );
}

function AddressRow({
  label,
  action,
  onAdd,
}: {
  readonly label: string;
  readonly action: string;
  readonly onAdd: (url: string) => void;
}) {
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState(false);
  const submit = () => {
    const url = webUrl(text);
    if (url === null) setWrong(true);
    else onAdd(url);
  };
  return (
    <div className="azu-field">
      <label className="azu-field">
        <span>{label}</span>
        <span className="azu-inline azu-address">
          <input
            className="azu-input"
            type="url"
            inputMode="url"
            placeholder="https://"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setWrong(false);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              submit();
            }}
          />
          <button
            type="button"
            className="azu-button"
            disabled={text.trim() === ''}
            onClick={submit}
          >
            {action}
          </button>
        </span>
      </label>
      {wrong && (
        <p className="azu-error" role="alert">
          Enter a web address, like https://example.com
        </p>
      )}
    </div>
  );
}
