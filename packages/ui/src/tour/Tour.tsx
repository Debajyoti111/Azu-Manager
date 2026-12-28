import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { placeBeside, type Box } from './place.js';

interface Stop {
  /** The `data-tour` mark on the part of the screen this is about. */
  readonly target: string;
  readonly title: string;
  readonly text: string;
}

const STOPS: readonly Stop[] = [
  {
    target: 'task',
    title: 'Your quest for today',
    text: 'Tap the box on the left when it is done. You earn XP and level up.',
  },
  {
    target: 'days',
    title: 'Look at any day',
    text: 'Tap a day to see its plan. Tap the date above for the whole calendar.',
  },
  {
    target: 'add',
    title: 'Add something new',
    text: 'A name is enough. On another page, this button adds what belongs there.',
  },
  {
    target: 'habits',
    title: 'Habits',
    text: 'Things you repeat, and how well each one is going.',
  },
  {
    target: 'projects',
    title: 'Projects',
    text: 'Bigger goals, with their tasks, milestones and files together.',
  },
  {
    target: 'logs',
    title: 'Logs',
    text: 'Your notes and diaries. Write, draw or add pictures.',
  },
  {
    target: 'me',
    title: 'You',
    text: 'Your level, rewards and avatar. Settings, backup and sync are here too.',
  },
];

/** Today has loaded once this one is on the screen. */
const READY = 'days';
const LOOK_EVERY_MS = 100;
const GIVE_UP_MS = 5000;
/** Light around the target, so the ring does not touch it. */
const PAD = 6;

/** The phone and the wide layout each have their own profile button: the one on show counts. */
function find(target: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`)].find(
    (el) => el.getClientRects().length > 0,
  );
}

function boxOf(el: HTMLElement): Box {
  const r = el.getBoundingClientRect();
  return {
    left: r.left - PAD,
    top: r.top - PAD,
    width: r.width + PAD * 2,
    height: r.height + PAD * 2,
  };
}

const same = (a: Box | null, b: Box) =>
  a?.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

/**
 * The first-time tour: one popup at a time, its arrow on the real part of Today it is about.
 * It is an overlay, so the screen under it takes no input and back or Escape ends it. A part
 * that is not on the screen (no task yet) is left out.
 */
export function Tour({ onClose }: { readonly onClose: () => void }) {
  const [stops, setStops] = useState<readonly Stop[] | null>(null);
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const stop = stops?.[index];
  const target = stop?.target;

  useEffect(() => {
    if (stops) return;
    const started = performance.now();
    const timer = setInterval(() => {
      if (find(READY)) setStops(STOPS.filter((s) => find(s.target)));
      else if (performance.now() - started > GIVE_UP_MS) {
        clearInterval(timer);
        onClose();
      }
    }, LOOK_EVERY_MS);
    return () => {
      clearInterval(timer);
    };
  }, [stops, onClose]);

  useLayoutEffect(() => {
    if (!target) return;
    find(target)?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    // Looked at again and again: the tab may still slide in, data may arrive above the target,
    // and the window may turn. Nothing tells about all of these.
    const look = () => {
      const el = find(target);
      if (!el) return;
      const now = boxOf(el);
      setBox((was) => (same(was, now) ? was : now));
    };
    look();
    const timer = setInterval(look, LOOK_EVERY_MS);
    return () => {
      clearInterval(timer);
    };
  }, [target]);

  const shown = stop !== undefined && box !== null;
  useLayoutEffect(() => {
    const el = popup.current;
    if (!shown || !target || !el) return;
    const at = placeBeside(
      box,
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    // Small screen or large text: make room under the target. It is measured again after this.
    if (!at.fits) find(target)?.scrollIntoView({ block: 'start', behavior: 'instant' });
    el.dataset['side'] = at.side;
    el.style.left = `${String(at.left)}px`;
    el.style.top = `${String(at.top)}px`;
    el.style.setProperty('--azu-tour-arrow', `${String(at.arrow)}px`);
  }, [shown, box, target]);
  useEffect(() => {
    if (shown) main.current?.focus({ preventScroll: true });
  }, [shown, target]);

  if (!stops || !stop || !box) return null;
  const last = index + 1 >= stops.length;
  const next = () => {
    if (last) onClose();
    else setIndex(index + 1);
  };
  return (
    <div className="azu-tour">
      {/* Pressing the lit part itself also goes on; the button does the same for everyone. */}
      <div className="azu-tour-light" aria-hidden="true" style={{ ...box }} onClick={next} />
      <div
        key={stop.target}
        ref={popup}
        className="azu-tour-pop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="azu-tour-title"
        aria-describedby="azu-tour-text"
      >
        <span className="azu-tour-arrow" aria-hidden="true" />
        <div className="azu-tour-card">
          <h2 id="azu-tour-title">{stop.title}</h2>
          <p id="azu-tour-text">{stop.text}</p>
          <div className="azu-tour-foot">
            <span
              className="azu-tour-count"
              role="img"
              aria-label={`${String(index + 1)} of ${String(stops.length)}`}
            >
              {index + 1}/{stops.length}
            </span>
            {!last && (
              <button type="button" className="azu-text-button" onClick={onClose}>
                Skip
              </button>
            )}
            <button ref={main} type="button" className="azu-button" onClick={next}>
              {last ? 'Start' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
