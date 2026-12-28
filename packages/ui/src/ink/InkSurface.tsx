import { type CSSProperties, useEffect, useLayoutEffect, useRef } from 'react';
import { INK, type Ink, type InkColour, type InkStroke, touches } from '@azu/core';
import { drawStroke, type InkColours, themeColours } from './draw.js';

export type InkTool = 'pen' | 'marker' | 'eraser';

/** A hand resting on the screen may touch it a moment after the pen has left it. */
const PALM_MS = 500;
/** Closer points than this say nothing new. In sheet units. */
const STEP = 1;
const ERASER = 14;
/** Beyond this a canvas costs memory and shows nothing more. */
const MAX_DENSITY = 2;

interface Gesture {
  readonly pointer: number;
  readonly type: string;
  readonly erase: boolean;
  readonly points: number[];
  strokes: readonly InkStroke[];
}

/**
 * The paper to write on. A pen always writes. A finger scrolls, unless `finger` lets it write
 * too, so a resting hand leaves no marks. Reports the strokes after each one.
 */
export function InkSurface({
  ink,
  tool,
  colour,
  width,
  finger,
  label,
  onStrokes,
  onPen,
}: {
  readonly ink: Ink;
  readonly tool: InkTool;
  readonly colour: InkColour;
  readonly width: number;
  readonly finger: boolean;
  readonly label: string;
  /** False refuses them: the sheet goes back to what it was. */
  readonly onStrokes: (strokes: readonly InkStroke[]) => boolean;
  /** A pen is being used. */
  readonly onPen?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const pen = useRef<HTMLCanvasElement>(null);
  const marker = useRef<HTMLCanvasElement>(null);
  /** What the canvases show now. */
  const shown = useRef<readonly InkStroke[]>([]);
  const colours = useRef<InkColours>(['#888', '#888', '#888', '#888']);
  const props = useRef({ ink, tool, colour, width, finger, onStrokes, onPen });
  useLayoutEffect(() => {
    props.current = { ink, tool, colour, width, finger, onStrokes, onPen };
  });

  const layer = (s: Pick<InkStroke, 'tool'>) =>
    (s.tool === 'marker' ? marker : pen).current?.getContext('2d') ?? null;
  const redraw = (strokes: readonly InkStroke[]) => {
    for (const c of [pen.current, marker.current]) {
      const ctx = c?.getContext('2d');
      if (!c || !ctx) continue;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.setTransform(c.width / INK.width, 0, 0, c.width / INK.width, 0, 0);
    }
    for (const s of strokes) {
      const ctx = layer(s);
      if (ctx) drawStroke(ctx, s, colours.current);
    }
    shown.current = strokes;
  };
  const draw = useRef(redraw);
  useLayoutEffect(() => {
    draw.current = redraw;
  });

  // The canvases follow the size of the paper on screen and the theme.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const density = Math.min(MAX_DENSITY, devicePixelRatio || 1);
      const w = Math.round(el.clientWidth * density);
      const h = Math.round((w * ink.height) / INK.width);
      for (const c of [pen.current, marker.current])
        if (c && (c.width !== w || c.height !== h)) {
          c.width = w;
          c.height = h;
        }
      colours.current = themeColours(el);
      draw.current(props.current.ink.strokes);
    };
    fit();
    const scheme =
      typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
    scheme?.addEventListener('change', fit);
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
    watch?.observe(el);
    return () => {
      watch?.disconnect();
      scheme?.removeEventListener('change', fit);
    };
  }, [ink.height]);

  // Undo and erase redraw; the stroke that was just written is already there.
  useLayoutEffect(() => {
    if (shown.current !== ink.strokes) draw.current(ink.strokes);
  }, [ink.strokes]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let now: Gesture | null = null;
    let penLeft = -Infinity;
    let lastType = '';
    // Where a finger writes it cannot scroll, so two fingers do.
    const fingers = new Map<number, number>();
    let panning = false;
    const scroller = el.closest('.azu-screen-layer');

    const place = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const scale = INK.width / r.width;
      const { height } = props.current.ink;
      return {
        x: Math.min(INK.width, Math.max(0, (e.clientX - r.left) * scale)),
        y: Math.min(height, Math.max(0, (e.clientY - r.top) * scale)),
      };
    };
    const stroke = (g: Gesture): InkStroke => ({
      tool: props.current.tool === 'marker' ? 'marker' : 'pen',
      colour: props.current.colour,
      width: props.current.width,
      points: g.points,
    });
    const take = (g: Gesture, e: PointerEvent) => {
      const { x, y } = place(e);
      if (g.erase) {
        const left = g.strokes.filter((s) => !touches(s, x, y, ERASER));
        if (left.length < g.strokes.length) {
          g.strokes = left;
          draw.current(left);
        }
        return;
      }
      const n = g.points.length;
      if (n > 0 && Math.hypot(x - (g.points[n - 3] ?? 0), y - (g.points[n - 2] ?? 0)) < STEP)
        return;
      // A mouse or a finger reports no real pressure.
      g.points.push(x, y, e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5);
    };
    const paint = (g: Gesture, from: number, whole: boolean) => {
      const s = stroke(g);
      const ctx = layer(s);
      if (ctx) drawStroke(ctx, s, colours.current, from, whole);
    };
    const drop = () => {
      now = null;
      draw.current(props.current.ink.strokes);
    };

    const down = (e: PointerEvent) => {
      lastType = e.pointerType;
      if (e.pointerType === 'pen') props.current.onPen?.();
      if (e.pointerType === 'touch') {
        fingers.set(e.pointerId, e.clientY);
        if (fingers.size > 1) {
          // A second finger: this is a gesture, not writing.
          if (now?.type === 'touch') drop();
          panning = props.current.finger && !now;
          return;
        }
        if (now || !props.current.finger || e.timeStamp - penLeft < PALM_MS) return;
      } else if (now) {
        // The palm came down first.
        drop();
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      // 32: the pen's eraser end; 2: the button on its side.
      const erase =
        props.current.tool === 'eraser' || (e.pointerType === 'pen' && (e.buttons & 34) !== 0);
      now = {
        pointer: e.pointerId,
        type: e.pointerType,
        erase,
        points: [],
        strokes: props.current.ink.strokes,
      };
      // Gone when the pointer already left; the writing then ends with its own event.
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* nothing to hold on to */
      }
      take(now, e);
    };
    const move = (e: PointerEvent) => {
      const was = fingers.get(e.pointerId);
      if (was !== undefined) {
        fingers.set(e.pointerId, e.clientY);
        if (panning && scroller) scroller.scrollTop -= (e.clientY - was) / fingers.size;
      }
      if (now?.pointer !== e.pointerId) return;
      e.preventDefault();
      const from = now.points.length / 3;
      const all = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const one of all.length > 0 ? all : [e]) take(now, one);
      if (!now.erase) paint(now, from, false);
    };
    const lift = (e: PointerEvent) => {
      fingers.delete(e.pointerId);
      if (fingers.size === 0) panning = false;
    };
    const up = (e: PointerEvent) => {
      lift(e);
      if (e.pointerType === 'pen') penLeft = e.timeStamp;
      if (now?.pointer !== e.pointerId) return;
      const g = now;
      now = null;
      const { strokes } = props.current.ink;
      if (g.erase) {
        if (g.strokes !== strokes && !props.current.onStrokes(g.strokes)) draw.current(strokes);
        return;
      }
      paint(g, g.points.length / 3, true);
      const next = [...strokes, stroke(g)];
      shown.current = next;
      if (!props.current.onStrokes(next)) draw.current(strokes);
    };
    const cancel = (e: PointerEvent) => {
      lift(e);
      // The system took the pen away in mid-stroke: what is written stays.
      if (e.pointerType === 'pen') up(e);
      else if (now?.pointer === e.pointerId) drop();
    };
    // `touch-action` cannot tell a pen from a finger, so the pen's scrolling is stopped here.
    const hold = (e: TouchEvent) => {
      if ((now || lastType === 'pen') && e.cancelable) e.preventDefault();
    };
    const menu = (e: Event) => {
      e.preventDefault();
    };

    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('touchstart', hold, { passive: false });
    el.addEventListener('touchmove', hold, { passive: false });
    el.addEventListener('contextmenu', menu);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('touchstart', hold);
      el.removeEventListener('touchmove', hold);
      el.removeEventListener('contextmenu', menu);
    };
  }, []);

  return (
    <div
      ref={box}
      role="img"
      aria-label={label}
      className={`azu-ink-paper is-${ink.paper} is-writing${finger ? ' is-finger' : ''}`}
      style={paperStyle(ink)}
    >
      <canvas ref={marker} className="azu-ink-marker" />
      <canvas ref={pen} />
    </div>
  );
}

/** The paper's shape and the distance of its lines, both relative to its width. */
export const paperStyle = (ink: Ink): CSSProperties =>
  ({
    aspectRatio: `${String(INK.width)} / ${String(ink.height)}`,
    '--line': `${String((INK.line / ink.height) * 100)}%`,
    '--step': `${String((INK.line / INK.width) * 100)}%`,
  }) as CSSProperties;
