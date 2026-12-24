import { INK, type Ink, type InkStroke, putInk } from '@azu/core';
import type { PickedFile } from '../api.js';
import { thumbOf } from '../files.js';

/** The colours of the four ink roles, in their order. */
export type InkColours = readonly [string, string, string, string];

/** How strongly the marker covers what is under it. */
const MARKER = 0.38;

export function themeColours(el: Element): InkColours {
  const style = getComputedStyle(el);
  const of = (name: string) => style.getPropertyValue(name).trim() || '#888';
  return [of('--azu-text'), of('--azu-accent'), of('--azu-accent-2'), of('--azu-gold')];
}

/**
 * Draws a stroke from its point `from` on, so a stroke being written only adds its newest part
 * and still ends up exactly like one drawn at once. `whole` adds the last bit up to the end.
 */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  s: InkStroke,
  colours: InkColours,
  from = 0,
  whole = true,
): void {
  const { points: p } = s;
  const n = p.length / 3;
  const x = (i: number) => p[i * 3] ?? 0;
  const y = (i: number) => p[i * 3 + 1] ?? 0;
  const thick = (i: number) =>
    s.tool === 'marker' ? s.width : s.width * (0.35 + 0.65 * (p[i * 3 + 2] ?? 0));
  ctx.strokeStyle = colours[s.colour];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = Math.max(1, from); i < n; i++) {
    const mx = (x(i - 1) + x(i)) / 2;
    const my = (y(i - 1) + y(i)) / 2;
    ctx.lineWidth = thick(i);
    ctx.beginPath();
    if (i === 1) {
      ctx.moveTo(x(0), y(0));
      ctx.lineTo(mx, my);
    } else {
      ctx.moveTo((x(i - 2) + x(i - 1)) / 2, (y(i - 2) + y(i - 1)) / 2);
      ctx.quadraticCurveTo(x(i - 1), y(i - 1), mx, my);
    }
    ctx.stroke();
  }
  if (!whole || n === 0) return;
  const last = n - 1;
  const before = Math.max(0, last - 1);
  ctx.lineWidth = thick(last);
  ctx.beginPath();
  ctx.moveTo((x(before) + x(last)) / 2, (y(before) + y(last)) / 2);
  ctx.lineTo(x(last), y(last));
  ctx.stroke();
}

function sheet(width: number, height: number, scale: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.scale(scale, scale);
  return { canvas, ctx };
}

/** The strokes on a see-through ground: the marker under the pen, whatever came first. */
export function drawInk(ink: Ink, colours: InkColours, scale: number): HTMLCanvasElement {
  const { canvas, ctx } = sheet(INK.width, ink.height, scale);
  const markers = ink.strokes.filter((s) => s.tool === 'marker');
  if (markers.length > 0) {
    const under = sheet(INK.width, ink.height, scale);
    for (const s of markers) drawStroke(under.ctx, s, colours);
    ctx.globalAlpha = MARKER;
    ctx.drawImage(under.canvas, 0, 0, INK.width, ink.height);
    ctx.globalAlpha = 1;
  }
  for (const s of ink.strokes) if (s.tool === 'pen') drawStroke(ctx, s, colours);
  return canvas;
}

/**
 * What the stored picture looks like: fixed colours, as it is seen outside this app and in
 * versions that do not know handwriting. Inside the app a sheet is drawn from its strokes.
 */
const PRINT = {
  paper: '#fbfaff',
  rule: '#d9d5ee',
  ink: ['#14122b', '#006a80', '#a80a72', '#855400'],
} as const;
const PRINT_SCALE = 1.4;

function drawPaper(ctx: CanvasRenderingContext2D, ink: Ink): void {
  ctx.fillStyle = PRINT.paper;
  ctx.fillRect(0, 0, INK.width, ink.height);
  ctx.fillStyle = PRINT.rule;
  if (ink.paper === 'plain') return;
  for (let y = INK.line; y < ink.height; y += INK.line)
    if (ink.paper === 'lines') ctx.fillRect(0, y, INK.width, 1.5);
    else for (let x = INK.line / 2; x < INK.width; x += INK.line) ctx.fillRect(x, y, 3, 3);
}

/** The sheet as a picture file with its strokes inside. */
export async function inkFile(ink: Ink): Promise<PickedFile> {
  const { canvas, ctx } = sheet(INK.width, ink.height, PRINT_SCALE);
  drawPaper(ctx, ink);
  ctx.drawImage(drawInk(ink, PRINT.ink, PRINT_SCALE), 0, 0, INK.width, ink.height);
  const blob = await new Promise<Blob | null>((done) => {
    canvas.toBlob(done, 'image/png');
  });
  const bytes = blob && putInk(new Uint8Array(await blob.arrayBuffer()), ink);
  if (!bytes) throw new Error('The handwriting could not be stored.');
  return {
    name: `handwriting${INK.suffix}`,
    mime: 'image/png',
    bytes,
    width: canvas.width,
    height: canvas.height,
    thumb: thumbOf(canvas),
  };
}
