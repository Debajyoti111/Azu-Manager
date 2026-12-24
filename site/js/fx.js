// One canvas over the page for everything that flies: sparks, confetti, XP, lightning and the
// comet behind the cursor. It draws only while something is in the air.

const TAU = Math.PI * 2;
export const INK = { cyan: '#5ef2ff', pink: '#ff5fd2', gold: '#ffc46b', white: '#eef2ff' };
const PARTY = [INK.cyan, INK.pink, INK.gold, INK.white];
const MAX = 1400;
const pick = (list) => list[(Math.random() * list.length) | 0];
const spread = (n) => (Math.random() - 0.5) * 2 * n;

export function createFx(canvas) {
  const ctx = canvas.getContext('2d');
  let items = [];
  let trail = [];
  let dirty = false;
  let w = 0;
  let h = 0;
  let dpr = 1;

  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  resize();
  addEventListener('resize', resize);

  const add = (item) => {
    if (items.length < MAX) items.push(item);
  };

  /** A piece with weight: a spark (streak) or a cut-corner shard. */
  function piece(x, y, vx, vy, o = {}) {
    const p = {
      ...{ x, y, vx, vy, life: 0, max: 0.9, size: 3, color: INK.cyan, g: 900, drag: 1.2 },
      ...{ turn: Math.random() * TAU, spin: spread(9), flat: false },
      ...o,
    };
    add({
      step(dt) {
        p.life += dt;
        if (p.life < 0) return true;
        const k = Math.exp(-p.drag * dt);
        p.vx *= k;
        p.vy = p.vy * k + p.g * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.turn += p.spin * dt;
        return p.life < p.max && p.y < h + 60;
      },
      draw() {
        if (p.life < 0) return;
        ctx.globalAlpha = Math.min(1, (1 - p.life / p.max) * 2.2);
        if (p.flat) {
          const s = p.size;
          ctx.fillStyle = p.color;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.turn);
          ctx.scale(1, Math.cos(p.turn * 2.1));
          ctx.beginPath();
          ctx.moveTo(-s * 0.4, -s);
          ctx.lineTo(s, -s);
          ctx.lineTo(s, s * 0.4);
          ctx.lineTo(s * 0.4, s);
          ctx.lineTo(-s, s);
          ctx.lineTo(-s, -s * 0.4);
          ctx.fill();
          ctx.restore();
        } else {
          ctx.strokeStyle = p.color;
          ctx.lineWidth = p.size;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
          ctx.stroke();
        }
      },
    });
  }

  const fx = {
    /** Sparks in every direction. */
    burst(x, y, { n = 26, power = 520, color, size = 3 } = {}) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * TAU;
        const v = power * (0.25 + Math.random() * 0.9);
        piece(x, y, Math.cos(a) * v, Math.sin(a) * v - power * 0.25, {
          color: color ?? pick(PARTY),
          size: size * (0.6 + Math.random() * 0.8),
          max: 0.5 + Math.random() * 0.6,
        });
      }
    },
    /** A box that breaks into shards, thrown on with the speed it had. */
    shatter(box, color, vx = 0, vy = 0) {
      const step = Math.max(14, Math.sqrt((box.width * box.height) / 90));
      for (let y = box.top + step / 2; y < box.bottom; y += step)
        for (let x = box.left + step / 2; x < box.right; x += step) {
          const dx = x - (box.left + box.width / 2);
          const dy = y - (box.top + box.height / 2);
          piece(x, y, vx * 0.35 + dx * 3 + spread(160), vy * 0.35 + dy * 5 - 260 + spread(160), {
            flat: true,
            size: step * 0.46,
            color: Math.random() < 0.25 ? pick(PARTY) : color,
            max: 0.9 + Math.random() * 0.7,
            drag: 0.8,
          });
        }
    },
    /** Paper from both lower corners and the middle, for the big moments. */
    party() {
      const s = Math.min(w, 1300);
      for (let i = 0; i < 230; i++) {
        const side = i % 3;
        const x = side === 0 ? 0 : side === 1 ? w : w / 2;
        const y = side === 2 ? h * 0.45 : h;
        const a =
          side === 2
            ? Math.random() * TAU
            : side === 0
              ? -0.5 - Math.random() * 0.9
              : -2.64 + Math.random() * 0.9;
        const v = (side === 2 ? s * 0.65 : s * 1.25) * (0.35 + Math.random() * 0.9);
        piece(x, y, Math.cos(a) * v, Math.sin(a) * v, {
          flat: true,
          size: 5 + Math.random() * 8,
          color: pick(PARTY),
          max: 1.6 + Math.random() * 1.6,
          g: 620,
          drag: 1.5,
          life: -Math.random() * 0.25,
        });
      }
    },
    /** A label that rises from a tick, as in the app. */
    label(x, y, text, color = INK.pink) {
      let life = 0;
      add({
        step: (dt) => (life += dt) < 1.1,
        draw() {
          const k = Math.min(1, life / 0.18);
          ctx.globalAlpha = Math.min(1, (1.1 - life) * 3);
          ctx.fillStyle = color;
          ctx.font = `900 ${String(Math.round(26 * (0.5 + k * 0.5)))}px Orbitron, sans-serif`;
          ctx.textAlign = 'center';
          ctx.lineWidth = 6;
          ctx.strokeStyle = '#07060f';
          ctx.strokeText(text, x, y - 18 - life * 46);
          ctx.fillText(text, x, y - 18 - life * 46);
        },
      });
    },
    /** XP that swoops to the level ring; `land` runs when the last one is home. */
    orbs(x, y, target, n, land) {
      for (let i = 0; i < n; i++) {
        let t = -i * 0.045;
        const side = spread(260);
        const lift = 120 + Math.random() * 220;
        const color = i % 3 ? INK.pink : INK.gold;
        const at = (k) => {
          const e = k * k * (3 - 2 * k);
          const to = target();
          const m = 4 * e * (1 - e);
          return [x + (to.x - x) * e + side * m, y + (to.y - y) * e + lift * m * 0.6];
        };
        add({
          step(dt) {
            t += dt * 1.35;
            if (t < 1) return true;
            if (i === n - 1) land();
            return false;
          },
          draw() {
            if (t < 0) return;
            const a = at(t);
            const b = at(Math.max(0, t - 0.09));
            ctx.globalAlpha = 1;
            ctx.strokeStyle = color;
            ctx.lineWidth = 6;
            ctx.beginPath();
            ctx.moveTo(b[0], b[1]);
            ctx.lineTo(a[0], a[1]);
            ctx.stroke();
          },
        });
      }
    },
    /** One flash of lightning between two points. `get` returns them each frame. */
    bolt(get, { life = 0.28, color = INK.cyan, wild = 18, width = 3 } = {}) {
      let t = 0;
      let kinks = [];
      let next = 0;
      add({
        step: (dt) => (t += dt) < life,
        draw() {
          const [x1, y1, x2, y2] = get();
          if (t >= next) {
            next = t + 0.07;
            const n = Math.max(4, Math.round(Math.hypot(x2 - x1, y2 - y1) / 16));
            kinks = Array.from({ length: n - 1 }, (_, i) => [(i + 1) / n, spread(wild)]);
          }
          const len = Math.hypot(x2 - x1, y2 - y1) || 1;
          const nx = -(y2 - y1) / len;
          const ny = (x2 - x1) / len;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          for (const [k, o] of kinks)
            ctx.lineTo(x1 + (x2 - x1) * k + nx * o, y1 + (y2 - y1) * k + ny * o);
          ctx.lineTo(x2, y2);
          const fade = 1 - t / life;
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.28 * fade;
          ctx.lineWidth = width * 5;
          ctx.stroke();
          ctx.globalAlpha = fade;
          ctx.lineWidth = width;
          ctx.stroke();
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = width * 0.4;
          ctx.stroke();
        },
      });
    },
    piece,
    /** The comet behind the cursor. */
    follow(x, y) {
      trail.push({ x, y, t: 0 });
      if (trail.length > 40) trail.shift();
    },
    clear() {
      items = [];
      trail = [];
    },
    frame(dt) {
      if (!items.length && !trail.length && !dirty) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, w, h);
      dirty = items.length > 0 || trail.length > 0;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const p of trail) p.t += dt;
      trail = trail.filter((p) => p.t < 0.38);
      for (let i = 1; i < trail.length; i++) {
        const k = (i / trail.length) * (1 - trail[i].t / 0.38);
        ctx.globalAlpha = k * 0.8;
        ctx.strokeStyle = k > 0.55 ? INK.cyan : INK.pink;
        ctx.lineWidth = 1 + k * 5;
        ctx.beginPath();
        ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
        ctx.lineTo(trail[i].x, trail[i].y);
        ctx.stroke();
      }
      items = items.filter((it) => {
        const alive = it.step(dt);
        if (alive) it.draw();
        return alive;
      });
    },
  };
  return fx;
}
