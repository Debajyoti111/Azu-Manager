import { useEffect, useRef } from 'react';
import { motionAllowed } from '../effects.js';
import { readPaint } from './paint.js';
import { createWorld, type View, type World } from './world.js';

/** Notes that 3D is about to be tried, and that it worked. */
export interface WorldGuard {
  /** False where it brought the app down before. */
  allowed(): boolean;
  trying(): void;
  worked(): void;
}

let guard: WorldGuard = {
  allowed: () => true,
  trying: () => undefined,
  worked: () => undefined,
};

/**
 * A broken graphics driver takes the whole app with it, and the opening flies at every start. The
 * app keeps the note, because this package has no storage of its own.
 */
export function guardWorld(g: WorldGuard): void {
  guard = g;
}

export type FlightKind = 'opening' | 'level' | 'unlock';

/** Rises from 0 to 1 between two times, softly at both ends. */
const ease = (t: number, from: number, to: number): number => {
  const k = Math.min(1, Math.max(0, (t - from) / (to - from)));
  return k * k * (3 - 2 * k);
};

interface Route {
  readonly seconds: number;
  /** When a ring runs out over the land. */
  readonly shocks: readonly number[];
  readonly view: (t: number) => Omit<View, 'time'>;
}

const ROUTES: Record<FlightKind, Route> = {
  // Fast at first, then it settles behind the runner while the name comes up.
  opening: {
    seconds: 2.7,
    shocks: [1.1],
    view: (t) => ({
      d: 18 + 95 * ease(t, -0.6, 2.1) + t * 5,
      warp: 0.9 * (1 - ease(t, 0, 1.2)),
      goal: 0.35 * ease(t, 0.4, 2.2),
      fade: 0,
      low: -0.35,
    }),
  },
  // Three seconds behind a level-up: a rush to the next stop, which the ring runs out from.
  level: {
    seconds: 3,
    shocks: [0.55, 0.85],
    view: (t) => ({
      d: 40 + 80 * ease(t, -0.3, 1.2) + t * 6,
      warp: 0.8 * (1 - ease(t, 0.1, 0.9)),
      goal: 0.7 * ease(t, 0.2, 1),
      fade: 0.2 + 0.25 * ease(t, 0.4, 1),
      low: -0.45,
    }),
  },
  // Light gathers for 1.1 s, as in UnlockScreen. Then the lock breaks and the land rings.
  unlock: {
    seconds: 9,
    shocks: [1.1, 1.4, 1.8],
    view: (t) => ({
      d: 20 + 130 * ease(t, 0.1, 1.5) + 40 * ease(t, 1, 9),
      warp: ease(t, 0, 1) * (1 - ease(t, 1.1, 1.7)),
      goal: ease(t, 0.9, 1.6),
      fade: 0.55 * ease(t, 1.2, 2.2),
      low: -0.5,
    }),
  },
};

/** Slower than this for a while, and the picture gets coarser. */
const SLOW_MS = 24;

/**
 * The 3D world behind a big moment. It draws only while it flies, then keeps its last picture.
 * Without motion or a graphics chip nothing is drawn, and azu.css shows a flat ground instead.
 */
export function Flight({ kind }: { readonly kind: FlightKind }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host || !motionAllowed() || !guard.allowed()) return;
    const route = ROUTES[kind];
    // Made here, not in the markup: a canvas whose context was given back can't be used again.
    const canvas = document.createElement('canvas');
    host.append(canvas);
    let world: World | null = null;
    let frame = 0;
    let watch: ResizeObserver | null = null;
    const stop = () => {
      canvas.removeEventListener('webglcontextlost', stop);
      document.removeEventListener('visibilitychange', leave);
      cancelAnimationFrame(frame);
      watch?.disconnect();
      world?.dispose();
      world = null;
      canvas.remove();
      delete host.dataset['on'];
    };
    // The graphics memory goes back before Android can take the page away.
    const leave = () => {
      if (document.visibilityState !== 'hidden') return;
      guard.worked();
      stop();
    };
    canvas.addEventListener('webglcontextlost', stop);
    document.addEventListener('visibilitychange', leave);
    guard.trying();
    try {
      world = createWorld(canvas, readPaint());
    } catch (e) {
      console.error('the 3D world could not be built', e);
    }
    if (!world) {
      guard.worked();
      stop();
      return;
    }
    host.dataset['on'] = '';
    let start = 0;
    let last = 0;
    let pace = 16;
    let quality = 1;
    let frames = 0;
    let rung = 0;
    let time = 0;
    const draw = (now: number) => {
      // The clock starts with the first picture, however long that took to build.
      if (frames === 0) start = last = now;
      time = (now - start) / 1000;
      pace += (Math.min(100, now - last) - pace) * 0.15;
      last = now;
      if (pace > SLOW_MS && quality > 0.4 && frames > 6) {
        quality *= 0.75;
        pace = 16;
        world?.setQuality(quality);
      }
      const due = route.shocks[rung];
      if (due !== undefined && time >= due) {
        world?.shock(time);
        rung++;
      }
      world?.render({ ...route.view(time), time });
      // By now the driver has drawn, not only taken the orders.
      if (++frames === 5) guard.worked();
      if (time < route.seconds) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    // A turned phone or a dragged window needs the last picture in its new shape.
    if (typeof ResizeObserver === 'function') {
      watch = new ResizeObserver(() => {
        if (time >= route.seconds) world?.render({ ...route.view(time), time });
      });
      watch.observe(canvas);
    }
    return () => {
      guard.worked();
      stop();
    };
  }, [kind]);
  return <span ref={ref} className={`azu-flight is-${kind}`} aria-hidden="true" />;
}
