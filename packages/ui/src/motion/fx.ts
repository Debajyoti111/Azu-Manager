import { readPaint, type Paint } from './paint.js';
import { drawScrap, PIXEL, snap } from './scrap.js';

// Everything small that flies over the app: sparks, the line that runs from a ticked task to the
// next one, and XP on its way to the level. All of it shares one canvas, which is there only while
// something is in the air. Each style draws its own kind.

export interface Point {
  readonly x: number;
  readonly y: number;
}

interface Item {
  /** Moves on by `dt` seconds; false once it is over. */
  step(dt: number): boolean;
  draw(g: CanvasRenderingContext2D): void;
}

const TAU = Math.PI * 2;
const spread = (n: number): number => (Math.random() - 0.5) * 2 * n;

let items: Item[] = [];
let layer: { canvas: HTMLCanvasElement; g: CanvasRenderingContext2D; scale: number } | null = null;
let paint: Paint | null = null;
let last = 0;

function open(): boolean {
  if (layer) return true;
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d');
  if (!g) return false;
  canvas.className = 'azu-fx';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  // Sharper than this costs a phone frames and shows no difference in motion.
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(innerWidth * scale);
  canvas.height = Math.round(innerHeight * scale);
  layer = { canvas, g, scale };
  paint = readPaint();
  last = performance.now();
  requestAnimationFrame(frame);
  return true;
}

function frame(now: number): void {
  if (!layer) return;
  const { canvas, g, scale } = layer;
  // A dropped frame must not throw things across the screen.
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  items = items.filter((it) => {
    if (!it.step(dt)) return false;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.globalAlpha = 1;
    it.draw(g);
    return true;
  });
  if (items.length > 0) {
    requestAnimationFrame(frame);
    return;
  }
  canvas.remove();
  layer = null;
}

function add(make: (p: Paint) => Item): void {
  if (open() && paint) items.push(make(paint));
}

/** Pieces that fly off in every direction. */
export function sparks(at: Point, count = 22, power = 420): void {
  for (let i = 0; i < count; i++)
    add((p) => {
      const angle = Math.random() * TAU;
      const speed = power * (0.25 + Math.random() * 0.9);
      const size = 2 + Math.random() * 2.6;
      const colour = i % 3 === 0 ? p.now : p.accent;
      const life = 0.4 + Math.random() * 0.5;
      let { x, y } = at;
      let vx = Math.cos(angle) * speed;
      let vy = Math.sin(angle) * speed - power * 0.3;
      let turn = angle;
      let t = 0;
      return {
        step(dt) {
          t += dt;
          vx *= Math.exp(-1.4 * dt);
          vy = vy * Math.exp(-1.4 * dt) + 900 * dt;
          x += vx * dt;
          y += vy * dt;
          turn += dt * 9;
          return t < life;
        },
        draw(g) {
          const left = 1 - t / life;
          g.globalAlpha = Math.min(1, left * 2.2);
          if (p.look === 'neon' || p.look === 'paper') {
            // A spark, or a short stroke of the pen.
            const tail = p.look === 'paper' ? 0.024 : 0.04;
            g.strokeStyle = colour;
            g.lineWidth = p.look === 'paper' ? 2 : size * 0.8;
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(x - vx * tail, y - vy * tail);
            g.stroke();
            return;
          }
          g.fillStyle = colour;
          if (p.look === 'handheld') {
            g.globalAlpha = left < 0.35 && Math.floor(t * 18) % 2 === 1 ? 0 : 1;
            g.translate(snap(x), snap(y));
          } else {
            g.translate(x, y);
            g.rotate(turn);
          }
          drawScrap(g, p, size * (p.look === 'line' ? 1.6 : 1.2));
        },
      };
    });
}

/** How far each style's line strays from the straight way between two points. */
const STRAY = { handheld: 10, line: 0, paper: 9, neon: 16, minimal: 0 } as const;
const TRACE_SECONDS = 0.62;

/**
 * The quest line runs on from what was ticked to what is next: stairs of pixels, a train on its
 * track, a scrawl of the pen, lightning or a plain line. `from` and `to` are asked on every frame,
 * because the list moves underneath. `land` runs when it arrives.
 */
export function trace(from: () => Point, to: () => Point, land: () => void): void {
  add((p) => {
    const kinks = Array.from({ length: 13 }, (_, i) => (i % 12 === 0 ? 0 : spread(1)));
    let t = 0;
    let next = 0;
    let landed = false;
    return {
      step(dt) {
        t += dt;
        // Lightning is never the same for long.
        if (p.look === 'neon' && t > next) {
          next = t + 0.06;
          for (let i = 1; i < 12; i++) kinks[i] = spread(1);
        }
        if (!landed && t >= TRACE_SECONDS * 0.6) {
          landed = true;
          land();
        }
        return t < TRACE_SECONDS;
      },
      draw(g) {
        const a = from();
        const b = to();
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        // The front end gets there first, then the back end follows it in.
        const k = t / TRACE_SECONDS;
        const head = Math.min(1, k / 0.6) ** 0.7;
        const tail = Math.max(0, (k - 0.5) / 0.5) ** 2;
        const at = (s: number): Point => {
          const f = s * 12;
          const i = Math.min(11, Math.floor(f));
          const bend = (kinks[i] ?? 0) + ((kinks[i + 1] ?? 0) - (kinks[i] ?? 0)) * (f - i);
          const off = bend * STRAY[p.look] * Math.min(1, len / 90);
          return {
            x: a.x + (b.x - a.x) * s - ((b.y - a.y) / len) * off,
            y: a.y + (b.y - a.y) * s + ((b.x - a.x) / len) * off,
          };
        };
        const tip = at(head);
        if (p.look === 'handheld') {
          const steps = Math.ceil(len / (PIXEL * 2));
          g.fillStyle = p.text;
          for (let i = Math.ceil(tail * steps); i <= head * steps; i++) {
            const { x, y } = at(i / steps);
            g.fillRect(snap(x) - PIXEL, snap(y) - PIXEL, PIXEL * 2, PIXEL * 2);
          }
          g.fillStyle = p.now;
          g.fillRect(snap(tip.x) - PIXEL * 2, snap(tip.y) - PIXEL * 2, PIXEL * 4, PIXEL * 4);
          return;
        }
        g.beginPath();
        const parts = 36;
        for (let i = 0; i <= parts; i++) {
          const { x, y } = at(tail + (head - tail) * (i / parts));
          if (i === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.strokeStyle = p.accent;
        if (p.look === 'neon') {
          g.globalAlpha = 0.3;
          g.lineWidth = 14;
          g.stroke();
          g.globalAlpha = 1;
          g.lineWidth = 3;
          g.stroke();
          g.strokeStyle = p.dark ? '#ffffff' : p.now;
          g.lineWidth = 1.2;
          g.stroke();
          return;
        }
        if (p.look === 'line') {
          // The track is laid, and the train runs on its front end.
          g.lineWidth = 10;
          g.lineCap = 'butt';
          g.stroke();
          const way = Math.atan2(b.y - a.y, b.x - a.x);
          g.translate(tip.x, tip.y);
          g.rotate(way);
          g.fillStyle = p.text;
          g.fillRect(-30, -9, 34, 18);
          g.fillStyle = p.now;
          g.fillRect(-4, -9, 8, 18);
          g.fillStyle = p.bg;
          for (const x of [-26, -18, -10]) g.fillRect(x, -5, 5, 10);
          return;
        }
        g.lineWidth = p.look === 'paper' ? 3.2 : 3;
        g.stroke();
        if (p.look === 'minimal') {
          g.fillStyle = p.accent;
          g.beginPath();
          g.arc(tip.x, tip.y, 6, 0, TAU);
          g.fill();
        }
      },
    };
  });
}

/** XP that swoops to the level; `land` runs when the last of it is home. */
export function orbs(from: Point, to: Point, count: number, land: () => void): void {
  for (let i = 0; i < count; i++)
    add((p) => {
      const side = spread(150);
      const lift = 60 + Math.random() * 130;
      const colour = i % 3 === 0 ? p.now : p.accent;
      let t = -i * 0.05;
      const at = (k: number): Point => {
        const e = k * k * (3 - 2 * k);
        const arc = 4 * e * (1 - e);
        return {
          x: from.x + (to.x - from.x) * e + side * arc,
          y: from.y + (to.y - from.y) * e + lift * arc,
        };
      };
      return {
        step(dt) {
          t += dt * 1.4;
          if (t < 1) return true;
          if (i === count - 1) land();
          return false;
        },
        draw(g) {
          if (t < 0) return;
          const a = at(t);
          const b = at(Math.max(0, t - 0.1));
          if (p.look === 'handheld') {
            g.fillStyle = colour;
            g.fillRect(snap(a.x) - PIXEL, snap(a.y) - PIXEL, PIXEL * 2, PIXEL * 2);
            return;
          }
          g.strokeStyle = colour;
          g.lineWidth = p.look === 'paper' ? 2.5 : 5;
          g.beginPath();
          g.moveTo(b.x, b.y);
          g.lineTo(a.x, a.y);
          g.stroke();
        },
      };
    });
}
