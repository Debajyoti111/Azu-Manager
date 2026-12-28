import { useEffect, useRef, type RefObject } from 'react';
import { motionAllowed } from '../effects.js';
import { readPaint } from '../motion/paint.js';
import { drawScrap, snap } from '../motion/scrap.js';

interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  turn: number;
  spin: number;
  size: number;
  colour: string;
  life: number;
}

const GRAVITY = 900;

/**
 * Confetti over the whole screen, on one canvas so that hundreds of pieces cost one layer. Each
 * style throws its own: pixels, tickets, torn paper, cut corners or dots.
 * `gatherMs` first draws light in towards the middle, then lets it go. Nothing moves, and nothing
 * is drawn, under prefers-reduced-motion.
 */
export function Burst({
  pieces = 140,
  gatherMs = 0,
  rounds = 1,
  aim,
}: {
  readonly pieces?: number;
  readonly gatherMs?: number;
  /** Further bursts follow from the sides, half a second apart. */
  readonly rounds?: number;
  /** What it bursts out of; without it a little above the middle. */
  readonly aim?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const g = motionAllowed() ? canvas?.getContext('2d') : null;
    if (!canvas || !g) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    // Sharper than this costs a phone frames and shows no difference in motion.
    const scale = Math.min(devicePixelRatio, 1.5);
    canvas.width = w * scale;
    canvas.height = h * scale;
    g.scale(scale, scale);
    const paint = readPaint();
    const colours = [paint.accent, paint.now, paint.text];
    const box = aim?.current?.getBoundingClientRect();
    const cx = box ? box.left + box.width / 2 : w / 2;
    const cy = box ? box.top + box.height / 2 : h * 0.4;
    const reach = Math.hypot(w, h);
    const pick = () => colours[Math.floor(Math.random() * colours.length)] ?? '#fff';
    const fly = (x: number, y: number, count: number, aim: number, spread: number): Bit[] =>
      Array.from({ length: count }, () => {
        const angle = aim + (Math.random() - 0.5) * spread;
        const speed = reach * (0.35 + Math.random() * 0.85);
        return {
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          turn: Math.random() * 6,
          spin: (Math.random() - 0.5) * 14,
          size: 5 + Math.random() * 7,
          colour: pick(),
          life: 1.6 + Math.random() * 1.4,
        };
      });
    const motes = Array.from({ length: gatherMs > 0 ? 70 : 0 }, () => ({
      angle: Math.random() * 2 * Math.PI,
      from: reach * (0.3 + Math.random() * 0.3),
      delay: Math.random() * 0.5,
      colour: pick(),
    }));
    let bits: Bit[] = [];
    let fired = 0;
    let frame = 0;
    const start = performance.now();
    let last = start;
    const draw = (now: number) => {
      const t = now - start;
      // A dropped frame must not throw pieces across the screen.
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      g.clearRect(0, 0, w, h);
      if (t < gatherMs)
        for (const m of motes) {
          const p = (t / gatherMs - m.delay) / (1 - m.delay);
          if (p <= 0) continue;
          const d = m.from * (1 - p * p);
          g.fillStyle = m.colour;
          g.globalAlpha = p;
          g.save();
          g.translate(cx + Math.cos(m.angle) * d, cy + Math.sin(m.angle) * d);
          drawScrap(g, paint, 3);
          g.restore();
        }
      while (fired < rounds && t >= gatherMs + fired * 500) {
        if (fired === 0) bits.push(...fly(cx, cy, pieces, -Math.PI / 2, 2 * Math.PI));
        else {
          const side = fired % 2 === 1;
          bits.push(...fly(side ? 0 : w, h * 0.75, pieces / 3, side ? -1 : Math.PI + 1, 0.9));
        }
        fired++;
      }
      bits = bits.filter((b) => (b.life -= dt) > 0 && b.y < h + 20);
      for (const b of bits) {
        // Air slows a piece down, then it flutters to the ground.
        b.vx *= 1 - 2.2 * dt;
        b.vy = b.vy * (1 - 2.2 * dt) + GRAVITY * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.turn += b.spin * dt;
        g.save();
        g.globalAlpha = Math.min(1, b.life * 2);
        g.fillStyle = b.colour;
        if (paint.look === 'handheld') {
          // Whole pixels: they sit on the grid, never turn, and blink out instead of fading.
          g.globalAlpha = b.life < 0.5 && Math.floor(b.life * 16) % 2 === 1 ? 0 : 1;
          g.translate(snap(b.x), snap(b.y));
        } else {
          g.translate(b.x, b.y);
          g.rotate(b.turn);
          g.scale(1, Math.cos(b.turn * 2));
        }
        drawScrap(g, paint, b.size * 0.8);
        g.restore();
      }
      g.globalAlpha = 1;
      if (bits.length > 0 || fired < rounds) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [pieces, gatherMs, rounds, aim]);
  return <canvas ref={ref} className="azu-burst" aria-hidden="true" />;
}
