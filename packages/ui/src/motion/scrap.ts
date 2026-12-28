import type { Paint } from './paint.js';

/** Handheld moves and draws in steps of this many CSS pixels. */
export const PIXEL = 4;
export const snap = (v: number): number => Math.round(v / PIXEL) * PIXEL;

const TAU = Math.PI * 2;

/** One thrown piece in the style on screen, round the canvas's own middle, in its fill colour. */
export function drawScrap(g: CanvasRenderingContext2D, paint: Paint, size: number): void {
  const s = size;
  g.beginPath();
  switch (paint.look) {
    case 'handheld': {
      const side = Math.max(PIXEL, snap(s * 1.4));
      g.rect(0, 0, side, side);
      break;
    }
    // A ticket with a bite out of each end.
    case 'line':
      g.rect(-s, -s * 0.6, s * 2, s * 1.2);
      g.moveTo(-s + s * 0.3, 0);
      g.arc(-s, 0, s * 0.3, 0, TAU);
      g.moveTo(s + s * 0.3, 0);
      g.arc(s, 0, s * 0.3, 0, TAU);
      break;
    // A torn piece of squared paper.
    case 'paper':
      g.moveTo(-s, -s * 0.8);
      g.lineTo(s * 0.7, -s);
      g.lineTo(s, s * 0.6);
      g.lineTo(s * 0.2, s * 0.8);
      g.lineTo(-s * 0.9, s);
      g.fill();
      g.strokeStyle = paint.bg;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(-s, 0);
      g.lineTo(s, 0);
      g.moveTo(0, -s);
      g.lineTo(0, s);
      g.stroke();
      return;
    // The cut corners of the Neon signs.
    case 'neon':
      g.moveTo(-s * 0.4, -s);
      g.lineTo(s, -s);
      g.lineTo(s, s * 0.4);
      g.lineTo(s * 0.4, s);
      g.lineTo(-s, s);
      g.lineTo(-s, -s * 0.4);
      break;
    case 'minimal':
      g.arc(0, 0, s * 0.8, 0, TAU);
      break;
  }
  g.fill('evenodd');
}
