import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EMPTY_INK, INK, type Ink, type InkColour, type InkPaper, type InkStroke } from '@azu/core';
import type { HandwritingApi } from '../api.js';
import { Icon, type IconName } from '../components/Icon.js';
import { motionAllowed } from '../effects.js';
import { drawInk, themeColours } from './draw.js';
import { InkSurface, type InkTool, paperStyle } from './InkSurface.js';
import { penSeen } from './pen.js';
import { NOT_READY, prepareReading, readInk } from './read.js';

/** An open sheet, as the editor around it sees it. */
export interface OpenPad {
  /** Stores what is written. False when that failed, and the sheet stays open. */
  finish(): Promise<boolean>;
}

/** What the editor gives its handwritten sheets. */
export interface InkDesk {
  readonly handwriting: HandwritingApi | undefined;
  /** Where an open sheet puts its tools. */
  tools(): HTMLElement | null;
  /** Shows this sheet's tools; one that was open is stored and closed first. */
  open(pad: OpenPad): void;
  closed(pad: OpenPad): void;
  /** What still has to be stored before the log can close; null when nothing is left. */
  hold(settle: (() => Promise<void>) | null): void;
}

/** One sheet's place in the text. */
export interface InkPlace {
  /** A string says why it was not stored. */
  store(ink: Ink): Promise<string | null>;
  remove(): void;
  /** Puts text where the sheet is. */
  toText(lines: readonly string[]): void;
}

/** A handwritten sheet for reading, in the colours of the theme. */
export function InkView({ ink, label }: { readonly ink: Ink; readonly label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const c = canvas.current;
    if (!el || !c) return;
    const draw = () => {
      const scale = (el.clientWidth * Math.min(2, devicePixelRatio || 1)) / INK.width;
      const ctx = c.getContext('2d');
      if (scale <= 0 || !ctx) return;
      const drawn = drawInk(ink, themeColours(el), scale);
      c.width = drawn.width;
      c.height = drawn.height;
      ctx.drawImage(drawn, 0, 0);
    };
    draw();
    const scheme =
      typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
    scheme?.addEventListener('change', draw);
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(draw) : null;
    watch?.observe(el);
    return () => {
      watch?.disconnect();
      scheme?.removeEventListener('change', draw);
    };
  }, [ink]);
  return (
    <div
      ref={box}
      role="img"
      aria-label={label}
      className={`azu-ink-paper is-${ink.paper}`}
      style={paperStyle(ink)}
    >
      <canvas ref={canvas} />
    </div>
  );
}

/** A sheet in the editor: shown until it is tapped, then written on. */
export function InkBlock({
  ink: first,
  desk,
  place,
}: {
  /** Null for a new sheet, which opens at once. */
  readonly ink: Ink | null;
  readonly desk: InkDesk;
  readonly place: InkPlace;
}) {
  const [ink, setInk] = useState(first ?? EMPTY_INK);
  const [writing, setWriting] = useState(first === null);
  if (writing)
    return (
      <figure className="azu-figure azu-ink">
        <InkPad
          first={ink}
          desk={desk}
          place={place}
          onDone={(done) => {
            setInk(done);
            setWriting(false);
          }}
        />
      </figure>
    );
  return (
    <figure className="azu-figure azu-ink">
      <button
        type="button"
        className="azu-ink-open"
        aria-label="Write on this handwritten sheet"
        onClick={() => {
          setWriting(true);
        }}
      >
        <InkView ink={ink} label="Handwriting" />
      </button>
      <button
        type="button"
        className="azu-icon-button azu-picture-remove"
        aria-label="Remove handwriting"
        onClick={() => {
          place.remove();
        }}
      >
        <Icon name="close" />
      </button>
    </figure>
  );
}

const SIZES = { pen: [3.5, 6, 10], marker: [18, 28, 42] } as const;
const COLOURS = ['Text colour', 'Accent', 'Second accent', 'Gold'] as const;
const NEXT_PAPER: Record<InkPaper, InkPaper> = { lines: 'dots', dots: 'plain', plain: 'lines' };
/** Room that is kept free under the last line while writing. */
const ROOM = INK.line * 3;
/** Long, because each time the sheet is stored as a new picture. Leaving stores it at once. */
const KEEP_MS = 180_000;
const FULL = 'This sheet is full. Press Done writing and add another one.';

const THICKNESS = ['Thin', 'Medium', 'Thick'] as const;

const isPhone = () => typeof matchMedia === 'function' && !matchMedia('(min-width: 600px)').matches;

/** A sheet to write on takes about half of the screen, in sheet units. */
const HALF = 0.5;
const PAGE_PX = 720;
const openHeight = (ink: Ink): number => {
  const wide = Math.min(PAGE_PX, window.innerWidth - 32);
  const half = Math.round((window.innerHeight * HALF * INK.width) / wide);
  return Math.min(INK.maxHeight, Math.max(ink.height, half));
};
/** The keyboard goes away first; then the sheet is moved to where it can be seen. */
const KEYBOARD_MS = 300;

/** Lowest point of the writing. */
const bottomOf = (strokes: readonly InkStroke[]) =>
  strokes.reduce((low, s) => s.points.reduce((l, v, i) => (i % 3 === 1 && v > l ? v : l), low), 0);

function InkPad({
  first,
  desk,
  place,
  onDone,
}: {
  readonly first: Ink;
  readonly desk: InkDesk;
  readonly place: InkPlace;
  readonly onDone: (ink: Ink) => void;
}) {
  const [opened] = useState<Ink>(() => ({ ...first, height: openHeight(first) }));
  const [ink, setInk] = useState(opened);
  const [past, setPast] = useState<readonly Ink[]>([]);
  const [future, setFuture] = useState<readonly Ink[]>([]);
  const [tool, setTool] = useState<InkTool>('pen');
  const [colour, setColour] = useState<InkColour>(0);
  const [size, setSize] = useState(1);
  // A phone seldom has a pen. On a tablet the finger scrolls, and one press lets it write.
  const [finger, setFinger] = useState(() => isPhone() && !penSeen());
  const chosen = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  const now = useRef(opened);
  /** Without the empty paper below the writing, which was only there to write on. */
  const kept = useRef((from: Ink): Ink => {
    const height = Math.max(
      INK.minHeight,
      first.height,
      Math.ceil(bottomOf(from.strokes) + INK.line * 2),
    );
    return { ...from, height: Math.min(from.height, height) };
  });
  const dirty = useRef(false);
  const saves = useRef(Promise.resolve());
  /** Right after the sheet, to find it by. */
  const mark = useRef<HTMLSpanElement>(null);
  const live = useRef({ desk, place, onDone });
  useLayoutEffect(() => {
    live.current = { desk, place, onDone };
  });

  const settle = useRef(() => {
    saves.current = saves.current.then(async () => {
      // An empty sheet is never stored; Done takes it out of the text.
      if (!dirty.current || now.current.strokes.length === 0) return;
      dirty.current = false;
      const problem = await live.current.place
        .store(kept.current(now.current))
        .catch(() => 'Not stored.');
      setMessage(problem);
      if (problem !== null) dirty.current = true;
      if (!dirty.current) live.current.desk.hold(null);
    });
    return saves.current;
  });
  const pad = useRef<OpenPad>({
    finish: async () => {
      await settle.current();
      if (now.current.strokes.length === 0) {
        live.current.desk.hold(null);
        live.current.place.remove();
        return true;
      }
      if (dirty.current) return false;
      live.current.onDone(kept.current(now.current));
      return true;
    },
  });

  useEffect(() => {
    const me = pad.current;
    const { desk: d } = live.current;
    d.open(me);
    setSlot(d.tools());
    // The text behind keeps the keyboard up, over the sheet.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const seen = setTimeout(() => {
      mark.current?.previousElementSibling?.scrollIntoView({
        block: 'center',
        behavior: motionAllowed() ? 'smooth' : 'auto',
      });
    }, KEYBOARD_MS);
    const keep = setInterval(() => void settle.current(), KEEP_MS);
    return () => {
      clearInterval(keep);
      clearTimeout(seen);
      d.closed(me);
    };
  }, []);

  const show = (next: Ink) => {
    now.current = next;
    dirty.current = true;
    desk.hold(settle.current);
    setInk(next);
    setMessage(null);
  };
  const change = (next: Ink) => {
    setPast([...past.slice(-199), ink]);
    setFuture([]);
    show(next);
  };
  const onStrokes = (strokes: readonly InkStroke[]) => {
    const points = strokes.reduce((n, s) => n + s.points.length / 3, 0);
    if (strokes.length > INK.maxStrokes || points > INK.maxPoints) {
      setMessage(FULL);
      return false;
    }
    // The paper grows as the writing nears its end.
    const need = Math.min(INK.maxHeight, Math.ceil(bottomOf(strokes) + ROOM));
    change({
      ...ink,
      strokes,
      height: need > ink.height ? Math.min(INK.maxHeight, need + INK.line * 4) : ink.height,
    });
    return true;
  };
  const toText = async () => {
    const { handwriting } = desk;
    if (!handwriting || reading) return;
    setReading(true);
    setMessage('Reading your handwriting…');
    try {
      await prepareReading(handwriting);
    } catch {
      setReading(false);
      setMessage(NOT_READY);
      return;
    }
    try {
      const lines = await readInk(handwriting, now.current.strokes);
      if (lines.length === 0) {
        setMessage('This handwriting could not be read.');
        return;
      }
      // Stored first, so that Undo in the text brings the sheet back.
      await settle.current();
      if (dirty.current) return;
      place.toText(lines);
    } catch {
      setMessage('This handwriting could not be read.');
    } finally {
      setReading(false);
    }
  };

  const button = (
    icon: IconName,
    label: string,
    onClick: () => void,
    more: { pressed?: boolean; disabled?: boolean } = {},
  ) => (
    <button
      type="button"
      className="azu-tool"
      aria-label={label}
      title={label}
      aria-pressed={more.pressed}
      disabled={more.disabled}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  );
  const sizes = SIZES[tool === 'marker' ? 'marker' : 'pen'];
  const narrow = isPhone();
  const tools = (
    <div className="azu-ink-tools" role="toolbar" aria-label="Handwriting">
      <div className="azu-ink-row">
        <div className="azu-ink-set">
          {button(
            'pen',
            'Pen',
            () => {
              setTool('pen');
            },
            { pressed: tool === 'pen' },
          )}
          {button(
            'marker',
            'Marker',
            () => {
              setTool('marker');
            },
            { pressed: tool === 'marker' },
          )}
          {button(
            'eraser',
            'Eraser',
            () => {
              setTool('eraser');
            },
            { pressed: tool === 'eraser' },
          )}
        </div>
        <div className="azu-ink-set">
          {button(
            'undo',
            'Undo',
            () => {
              const last = past.at(-1);
              if (!last) return;
              setPast(past.slice(0, -1));
              setFuture([ink, ...future]);
              show(last);
            },
            { disabled: past.length === 0 },
          )}
          {button(
            'redo',
            'Redo',
            () => {
              const [next, ...rest] = future;
              if (!next) return;
              setPast([...past, ink]);
              setFuture(rest);
              show(next);
            },
            { disabled: future.length === 0 },
          )}
        </div>
        <button
          type="button"
          className="azu-button azu-ink-done"
          onClick={() => void pad.current.finish()}
        >
          Done writing
        </button>
      </div>
      <div className="azu-ink-row is-more">
        <div className="azu-ink-set" role="group" aria-label="Colour">
          {COLOURS.map((name, i) => (
            <button
              key={name}
              type="button"
              className={`azu-tool azu-ink-colour is-${String(i)}`}
              aria-label={name}
              title={name}
              aria-pressed={colour === i}
              onClick={() => {
                setColour(i as InkColour);
                if (tool === 'eraser') setTool('pen');
              }}
            >
              <span />
            </button>
          ))}
        </div>
        {narrow ? (
          <button
            type="button"
            className={`azu-tool azu-ink-size is-${String(size)}`}
            aria-label={`Thickness: ${THICKNESS[size] ?? 'Medium'}. Tap for the next one`}
            title="Thickness"
            onClick={() => {
              setSize((size + 1) % THICKNESS.length);
              if (tool === 'eraser') setTool('pen');
            }}
          >
            <span />
          </button>
        ) : (
          <div className="azu-ink-set" role="group" aria-label="Thickness">
            {THICKNESS.map((name, i) => (
              <button
                key={name}
                type="button"
                className={`azu-tool azu-ink-size is-${String(i)}`}
                aria-label={name}
                title={name}
                aria-pressed={size === i}
                onClick={() => {
                  setSize(i);
                  if (tool === 'eraser') setTool('pen');
                }}
              >
                <span />
              </button>
            ))}
          </div>
        )}
        <div className="azu-ink-set">
          {button('paper', 'Paper: lines, dots or plain', () => {
            change({ ...ink, paper: NEXT_PAPER[ink.paper] });
          })}
          {button(
            'hand',
            'Write with a finger too',
            () => {
              chosen.current = true;
              setFinger(!finger);
            },
            { pressed: finger },
          )}
          {desk.handwriting && (
            <button
              type="button"
              className="azu-tool-choice"
              title="Turn into text"
              disabled={reading || ink.strokes.length === 0}
              onClick={() => void toText()}
            >
              <Icon name="text" />
              <span className={narrow ? 'azu-sr' : undefined}>Turn into text</span>
            </button>
          )}
        </div>
      </div>
      {message && (
        <p className={reading ? 'azu-muted' : 'azu-error'} role={reading ? 'status' : 'alert'}>
          {message}
        </p>
      )}
    </div>
  );
  return (
    <>
      <InkSurface
        ink={ink}
        tool={tool}
        colour={colour}
        width={sizes[size] ?? sizes[1]}
        finger={finger}
        label="Sheet for handwriting"
        onStrokes={onStrokes}
        onPen={() => {
          if (finger && !chosen.current) setFinger(false);
        }}
      />
      <span ref={mark} hidden />
      {ink.strokes.length === 0 && (
        <p className="azu-ink-hint">
          {finger
            ? 'Write or draw here. Scroll with two fingers.'
            : 'Write here with your pen. To use a finger, press the hand.'}
        </p>
      )}
      {slot && createPortal(tools, slot)}
    </>
  );
}
