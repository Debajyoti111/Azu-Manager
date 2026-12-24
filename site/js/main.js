// Ties the page together: one frame loop, the XP the visitor earns, and the scenes. Everything
// here is an extra. Without it the page is plain text, pictures and working download links.
import { createFx, INK } from './fx.js';
import { createLetters } from './letters.js';
import { createWorld } from './world.js';
import { hero, day, habits, board, logs, devices, gates } from './scenes.js';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

/** How far the flight goes, in the world's own units. */
const FLIGHT = 600;
const STORE = 'questline.motion';

// ---- motion: the system setting, unless the visitor chose here ----
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let saved = null;
try {
  saved = localStorage.getItem(STORE);
} catch {
  // Storage can be off; the choice then lasts for this visit.
}
const motion = { on: saved ? saved === 'on' : !calm.matches };
if (!motion.on || location.hash || scrollY > 0) root.classList.add('no-opening');

const fx = createFx($('fx'));
const pointer = { x: -1e4, y: -1e4, nx: 0, ny: 0, fine: false, moved: false, inside: false };
const view = { d: 0, speed: 0, warp: 0, sun: 0.2, sunX: 0, dim: 1, px: 0, py: 0, lift: 0 };

let world = null;
try {
  world = createWorld($('world'));
} catch (e) {
  // A driver that refuses a shader: the painted sky stays.
  console.warn('Landscape is off:', e);
}
// A lost context would leave a frozen or black picture.
$('world').addEventListener('webglcontextlost', () => {
  world = null;
  $('world').hidden = true;
});

// ---- XP, by the app's own rule: level = floor(sqrt(xp / 100)) + 1 ----
const earned = new Set();
let xp = 0;
let shownXp = 0;
const levelOf = (n) => Math.floor(Math.sqrt(n / 100)) + 1;
const hud = $('hud');
const hudAt = () => {
  const b = hud.getBoundingClientRect();
  return { x: b.left + 24, y: b.top + 24 };
};

function showXp() {
  const before = levelOf(shownXp);
  shownXp = xp;
  const level = levelOf(xp);
  const base = (level - 1) ** 2 * 100;
  $('level').textContent = String(level);
  $('xp').textContent = String(xp);
  hud.querySelector('.hud-fill').style.strokeDasharray =
    `${String((xp - base) / (level ** 2 * 100 - base))} 1`;
  if (xp)
    $('run').textContent =
      `You earned ${String(xp)} XP on the way here. Pick your device and earn the real thing.`;
  if (motion.on)
    hud.animate([{ scale: 1 }, { scale: 1.35 }, { scale: 1 }], {
      duration: 320,
      easing: 'ease-out',
    });
  if (level > before)
    celebrate(String(level), `Level ${String(level)}`, 'You level up the same way in the app.');
}

/** Each key pays once, so nothing here can be farmed. */
function award(key, amount, x, y) {
  if (earned.has(key)) return;
  earned.add(key);
  xp += amount;
  if (!motion.on) {
    showXp();
    return;
  }
  fx.label(x, y, `+${String(amount)} XP`);
  fx.orbs(x, y, hudAt, Math.min(9, 3 + Math.round(amount / 8)), showXp);
}

let rewardTimer = 0;
function celebrate(badge, title, text) {
  const box = document.createElement('div');
  box.className = 'reward-in';
  for (const [cls, t] of [
    ['reward-badge', badge],
    ['reward-title', title],
    ['reward-text', text],
  ]) {
    const p = document.createElement('p');
    p.className = cls;
    p.textContent = t;
    if (cls === 'reward-badge') p.setAttribute('aria-hidden', 'true');
    box.append(p);
  }
  $('reward').replaceChildren(box);
  clearTimeout(rewardTimer);
  rewardTimer = setTimeout(() => $('reward').replaceChildren(), 2600);
  if (!motion.on) return;
  view.warp = 1;
  fx.party();
  world?.shock(0, -0.3, clock, 1.6);
  const [b, t, s] = box.children;
  const pop = 'cubic-bezier(0.2, 1.6, 0.4, 1)';
  b.animate(
    [
      { transform: 'scale(9) rotate(-200deg)', opacity: 0 },
      { transform: 'none', opacity: 1 },
    ],
    {
      duration: 520,
      easing: 'cubic-bezier(0.3, 0, 0.2, 1)',
      fill: 'backwards',
    },
  );
  [t, s].forEach((el, i) =>
    el.animate(
      [
        { transform: 'translateY(70px) scale(0.4)', opacity: 0 },
        { transform: 'none', opacity: 1 },
      ],
      {
        duration: 460,
        delay: 420 + i * 110,
        easing: pop,
        fill: 'backwards',
      },
    ),
  );
  box.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(1.5)' }], {
    duration: 380,
    delay: 2200,
    easing: 'ease-in',
    fill: 'forwards',
  });
  // The slam: a short shake when the badge lands.
  $('top').animate(
    [0, 14, -11, 8, -5, 3, 0].map((n, i) => ({
      translate: `${String(n * (i % 2 ? 0.6 : -1))}px ${String(n)}px`,
    })),
    { duration: 420, delay: 430 },
  );
}

// ---- the flight ----
const stops = [...document.querySelectorAll('[data-stop]')].map((el) => ({
  el,
  dim: Number(el.dataset.dim),
  sunX: Number(el.dataset.sun),
  at: 0,
  end: 0,
}));
let tops = [];
let goalY = 1;
let clock = 0;

function measure() {
  const vh = innerHeight;
  tops = stops.map(({ el }) => {
    const b = el.getBoundingClientRect();
    return [b.top + scrollY, b.bottom + scrollY];
  });
  goalY = Math.max(1, tops.at(-1)[0] - vh * 0.1);
  stops.forEach((s, i) => {
    s.at = tops[i][0];
    s.end = tops[i][1];
  });
  world?.setStops([
    ...stops.slice(1).map((s) => [clamp((s.at - vh * 0.45) / goalY) * FLIGHT + 15, 1]),
    [FLIGHT + 14, 2],
  ]);
}

/** The scene values where the reader is, blended over half a screen at each border. */
function wanted() {
  const mid = scrollY + innerHeight / 2;
  let i = stops.findIndex((s) => mid < s.end);
  if (i < 0) i = stops.length - 1;
  const s = stops[i];
  const n = stops[Math.min(i + 1, stops.length - 1)];
  const k = clamp((mid - s.end) / (innerHeight * 0.5) + 1);
  const run = clamp(scrollY / goalY);
  return {
    d: run * FLIGHT,
    dim: s.dim + (n.dim - s.dim) * k,
    sunX: s.sunX + (n.sunX - s.sunX) * k,
    sun: 0.2 + 0.8 * run ** 4,
  };
}

const app = {
  $,
  fx,
  INK,
  motion,
  pointer,
  view,
  award,
  celebrate,
  clamp,
  world: () => world,
  now: () => clock,
};
const letters = [...document.querySelectorAll('[data-letters]')].map(createLetters);
app.letters = letters;
const scenes = [hero, day, habits, board, logs, devices, gates].map((s) => s(app)).filter(Boolean);

let last = 0;
let running = false;
let slow = 0;
let quality = 1;

function draw() {
  world?.render({
    ...{ d: view.d, time: clock, px: view.px, py: view.py, warp: view.warp ** 1.5 },
    ...{ speed: view.speed, sun: view.sun, sunX: view.sunX, dim: view.dim, lift: view.lift },
    ...{ shift: 0, hover: pointer.inside && pointer.fine },
  });
}

function frame(now) {
  if (!running) return;
  requestAnimationFrame(frame);
  const real = (now - last) / 1000;
  last = now;
  const dt = Math.min(real, 0.034);
  clock += dt;

  const to = wanted();
  const ease = 1 - Math.exp(-dt * 7);
  const step = (to.d - view.d) * ease;
  view.d += step;
  view.speed += (Math.abs(step / Math.max(dt, 0.001)) / 260 - view.speed) * Math.min(1, dt * 9);
  for (const k of ['dim', 'sunX', 'sun']) view[k] += (to[k] - view[k]) * ease;
  view.px += ((pointer.inside ? pointer.nx : 0) - view.px) * Math.min(1, dt * 5);
  view.py += ((pointer.inside ? pointer.ny : 0) - view.py) * Math.min(1, dt * 5);
  view.warp = Math.max(0, view.warp - dt * 0.55);

  for (const l of letters) l.frame(dt, pointer);
  for (const s of scenes) s.frame?.(dt, clock);
  pointer.moved = false;
  // Past the flight the ground covers the landscape.
  if (scrollY < tops.at(-1)[1]) draw();
  fx.frame(dt);

  // A slow phone gets fewer pixels before it gets fewer frames.
  slow = slow * 0.96 + (real > 0.024 && real < 0.2 ? 0.04 : 0);
  if (slow > 0.6 && quality > 0.45) {
    quality *= 0.75;
    slow = 0;
    world?.setQuality(quality);
  }
}

function run(on) {
  if (on === running) return;
  running = on;
  last = performance.now();
  if (on) requestAnimationFrame(frame);
}

/** One still picture for each place on the page, with nothing moving by itself. */
function still() {
  if (motion.on) return;
  const to = wanted();
  Object.assign(view, {
    d: 12,
    dim: to.dim * 0.85,
    sun: 0.25,
    sunX: 0.3,
    warp: 0,
    speed: 0,
    lift: 0,
  });
  draw();
}

const button = $('motion');
function apply() {
  root.classList.toggle('live', motion.on);
  button.setAttribute('aria-pressed', String(motion.on));
  button.querySelector('.chip-text').textContent = motion.on ? 'Animations on' : 'Animations off';
  for (const s of scenes) s.motion?.(motion.on);
  measure();
  if (!motion.on) {
    for (const l of letters) l.reset();
    fx.clear();
    fx.frame(0);
    still();
  }
  run(motion.on && !document.hidden);
}

button.hidden = false;
hud.hidden = false;
button.addEventListener('click', () => {
  // The page changes height with its scenes, so stay at the same section.
  const mid = scrollY + innerHeight / 2;
  const here = stops.findIndex((s) => mid < s.end);
  motion.on = !motion.on;
  try {
    localStorage.setItem(STORE, motion.on ? 'on' : 'off');
  } catch {
    // See above.
  }
  apply();
  if (here > 0) scrollTo({ top: stops[here].at, behavior: 'instant' });
});
calm.addEventListener('change', () => {
  if (saved) return;
  motion.on = !calm.matches;
  apply();
});
document.addEventListener('visibilitychange', () => run(motion.on && !document.hidden));
addEventListener('scroll', still, { passive: true });
new ResizeObserver(() => {
  measure();
  still();
}).observe(document.body);

addEventListener(
  'pointermove',
  (e) => {
    pointer.fine = e.pointerType === 'mouse' || e.pointerType === 'pen';
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.nx = (e.clientX / innerWidth) * 2 - 1;
    pointer.ny = 1 - (e.clientY / innerHeight) * 2;
    pointer.moved = true;
    pointer.inside = pointer.fine;
    if (motion.on && e.pointerType === 'mouse') fx.follow(e.clientX, e.clientY);
  },
  { passive: true },
);
root.addEventListener('pointerleave', () => {
  pointer.inside = false;
});

// A click on open land sends a wave through it and through the letters nearby.
addEventListener('click', (e) => {
  if (!motion.on || e.target.closest('a,button,input,summary,canvas,label,.phone')) return;
  if (e.detail === 0 || e.target.closest('.ground')) return;
  const nx = (e.clientX / innerWidth) * 2 - 1;
  const ny = 1 - (e.clientY / innerHeight) * 2;
  world?.shock(nx, ny, clock, 1);
  fx.burst(e.clientX, e.clientY, { n: 22, power: 460 });
  for (const l of letters) l.kick(e.clientX, e.clientY, 1.1);
});

// ---- what the newest release is: a nicety, never needed for the links ----
async function release() {
  try {
    const r = await fetch('https://api.github.com/repos/Debajyoti111/Azu-Manager/releases/latest', {
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return;
    const { tag_name: tag, assets } = await r.json();
    const v = /^v?(\d+\.\d+\.\d+)(?:-beta\.(\d+))?$/.exec(String(tag));
    if (!v || !Array.isArray(assets)) return;
    const name = v[2] ? `Beta ${v[2]}` : `Version ${v[1]}`;
    for (const el of document.querySelectorAll('[data-size]')) {
      const a = assets.find((x) => x.name === el.dataset.size);
      if (a) el.textContent = `${name}, ${(Number(a.size) / 1e6).toFixed(a.size > 1e7 ? 0 : 1)} MB`;
    }
  } catch {
    // Offline or over GitHub's limit: the line stays empty and the links still work.
  }
}

apply();
showXp();
Object.assign(view, wanted());
void release();
