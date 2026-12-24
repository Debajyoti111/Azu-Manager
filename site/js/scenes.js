// The playable parts, one function per section. Each returns { frame?, motion? }: `frame` runs
// while animations are on, `motion` when the visitor switches them.

const mix = (a, b, t) => a + (b - a) * t;
const middle = (el) => {
  const b = el.getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
};
const visible = (el, margin = 0) => {
  const b = el.getBoundingClientRect();
  return b.bottom > -margin && b.top < innerHeight + margin;
};
/** Screen position to the world's -1..1. */
const toWorld = (x, y) => [(x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2];

// ---------------------------------------------------------------- the phone in the hero
export function hero({ $, fx, motion, pointer, award, world, now }) {
  const phone = $('phone');
  const rows = [...$('quests').children];
  const buttons = rows.map((li) => li.querySelector('button'));
  const spin = { x: 0, y: 0, vx: 0, vy: 0, z: 1 };

  function paint() {
    const done = buttons.filter((b) => b.getAttribute('aria-pressed') === 'true').length;
    const next = buttons.findIndex((b) => b.getAttribute('aria-pressed') !== 'true');
    rows.forEach((li, i) => {
      li.classList.toggle('lit', buttons[i].getAttribute('aria-pressed') === 'true');
      li.classList.toggle('next', i === next);
    });
    $('dial').style.setProperty('--done', `${String(done * 90)}deg`);
    $('dial-n').textContent = `${String(done)}/4`;
    const goal = $('goal');
    const em = document.createElement('em');
    em.textContent = done === 4 ? 'Daily sweep!' : 'daily sweep';
    if (done === 4) goal.replaceChildren(em, ' Everything is done.');
    else goal.replaceChildren(`${String(4 - done)} to go for a `, em);
    $('hint').textContent = [
      'Go on, tick one',
      'Feels good, right?',
      'Halfway',
      'One more',
      'Now scroll',
    ][done];
    return done;
  }

  buttons.forEach((b, i) => {
    b.addEventListener('click', (e) => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      const done = paint();
      if (!on) return;
      const box = b.getBoundingClientRect();
      const x = box.left + 16;
      const y = box.top + box.height / 2;
      if (motion.on) {
        fx.burst(x, y, { n: 34, power: 620 });
        world()?.shock(...toWorld(x, innerHeight * 0.8), now(), 0.7);
        // The phone takes the hit where it was tapped.
        const p = phone.getBoundingClientRect();
        const cx = e.clientX || x;
        spin.vy += ((cx - p.left) / p.width - 0.5) * 260;
        spin.vx -= ((y - p.top) / p.height - 0.5) * 260;
        spin.z = 0.93;
      }
      award(`quest${String(i)}`, 20, x, y);
      if (done === 4) {
        const c = middle($('dial'));
        award('sweep', 30, c.x, c.y);
        if (motion.on) fx.burst(c.x, c.y, { n: 60, power: 900 });
      }
    });
  });
  paint();

  let entered = 0;
  return {
    motion(on) {
      if (!on) phone.style.transform = '';
    },
    frame(dt, t) {
      if (!visible(phone, 200)) return;
      entered = Math.min(1, entered + dt / 1.1);
      const far = (1 - entered) ** 3;
      const tx = pointer.inside ? pointer.ny * 9 : Math.sin(t * 0.9) * 3;
      const ty = (pointer.inside ? pointer.nx * 16 : Math.sin(t * 0.7) * 6) - 12;
      spin.vx += ((tx - spin.x) * 60 - spin.vx * 8) * dt;
      spin.vy += ((ty - spin.y) * 60 - spin.vy * 8) * dt;
      spin.x += spin.vx * dt;
      spin.y += spin.vy * dt;
      spin.z += (1 - spin.z) * Math.min(1, dt * 9);
      const drop = Math.sin(t * 1.1) * 8;
      phone.style.transform = `translate3d(${String(far * 500)}px,${String(drop - far * 200)}px,${String(-far * 2600)}px) rotateX(${String(spin.x + far * 200)}deg) rotateY(${String(spin.y - far * 420)}deg) scale(${String(spin.z)})`;
    },
  };
}

// ---------------------------------------------------------------- flying through a day
export function day({ $, fx, motion, view, award, clamp }) {
  const section = $('day');
  const cards = [...$('flight').children];
  const copy = section.querySelector('.day-copy');
  const clock = $('clock');
  const minutes = cards.map((c) => {
    const [h, m] = c.querySelector('time').textContent.split(':').map(Number);
    return h * 60 + m;
  });
  const first = 0.17;
  const gap = 0.145;
  let text = '';

  return {
    motion(on) {
      if (on) return;
      for (const el of [copy, clock, ...cards]) el.removeAttribute('style');
      for (const c of cards) c.classList.remove('lit');
      view.lift = 0;
    },
    frame() {
      const b = section.getBoundingClientRect();
      const p = clamp(-b.top / (b.height - innerHeight));
      const inside = b.top < innerHeight && b.bottom > 0;
      // The sun climbs and sets with the clock.
      const arc = Math.sin(Math.PI * clamp((p - 0.1) / 0.9)) * 0.75;
      view.lift += ((inside && p > 0 && p < 1 ? arc - 0.18 : 0) - view.lift) * 0.08;
      if (!inside) return;

      const out = clamp((p - 0.05) / 0.09);
      copy.style.opacity = String(1 - out);
      copy.style.transform = `translateZ(${String(out * 700)}px)`;
      copy.style.visibility = out === 1 ? 'hidden' : '';

      const at = clamp((p - first) / gap, 0, cards.length - 1);
      const i = Math.min(Math.floor(at), cards.length - 2);
      const m = Math.round(mix(minutes[i], minutes[i + 1], clamp(at - i)));
      const now = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      if (now !== text) {
        text = now;
        clock.textContent = now;
      }
      const show = clamp((p - 0.09) / 0.06) * clamp((1 - p) / 0.04);
      clock.style.opacity = String(show);
      clock.style.transform = `scale(${String(0.7 + show * 0.3 + p * 0.12)})`;

      const narrow = innerWidth < 700;
      cards.forEach((c, k) => {
        const q = (p - first - gap * k) / gap;
        if (q < -2.6 || q > 0.75) {
          c.style.visibility = 'hidden';
          return;
        }
        c.style.visibility = '';
        const side = k % 2 ? 1 : -1;
        const z = q < 0 ? q * 1500 : q * q * 1500;
        const x = side * (narrow ? 22 : 250) * (1 + Math.max(0, q) * 1.2);
        const y = (narrow ? 90 : 110) + Math.max(0, q) * 90;
        const turn = side * (q < 0 ? q * 16 : q * 40);
        c.style.transform = `translate3d(${String(x)}px,${String(y)}px,${String(z)}px) rotateY(${String(-turn)}deg) rotateZ(${String(turn * 0.25)}deg)`;
        c.style.opacity = String(clamp((q + 2.6) / 1.1) * clamp((0.75 - q) / 0.3));
        c.style.zIndex = String(20 - k);
        const lit = q > -0.12;
        if (lit !== c.classList.contains('lit')) {
          c.classList.toggle('lit', lit);
          if (lit && motion.on) {
            const s = c.getBoundingClientRect();
            fx.burst(s.left + s.width / 2, s.top + s.height / 2, { n: 30, power: 800 });
            award(`day${String(k)}`, 10, s.left + s.width / 2, s.top);
          }
        }
      });
    },
  };
}

// ---------------------------------------------------------------- the week and half a year
export function habits({ $, fx, INK, motion, award, world, now, clamp }) {
  const week = $('week');
  const days = [...week.querySelectorAll('button')];
  const nodes = [...week.children];
  const heat = $('heat');
  const ctx = heat.getContext('2d');
  const isOn = (b) => b.getAttribute('aria-pressed') === 'true';
  let full = false;
  let rise = 0;
  let wave = 99;
  let hot = null;
  let tick = 0;

  function charge(b) {
    if (isOn(b)) return;
    b.setAttribute('aria-pressed', 'true');
    const at = middle(b);
    if (motion.on) {
      fx.burst(at.x, at.y, { n: 20, power: 520, color: INK.cyan });
      b.animate([{ scale: 1 }, { scale: 1.35, rotate: '14deg' }, { scale: 1 }], {
        duration: 380,
        easing: 'cubic-bezier(0.2, 1.6, 0.4, 1)',
      });
      const i = nodes.indexOf(b);
      for (const j of [i - 1, i + 1])
        if (nodes[j]) link(nodes[Math.min(i, j)], nodes[Math.max(i, j)], 0.4, 5);
    }
    award(`habit${String(days.indexOf(b))}`, 15, at.x, at.y);
    if (days.every(isOn) && !full) complete();
  }
  const link = (a, b, life, width) =>
    fx.bolt(
      () => {
        const p = middle(a);
        const q = middle(b);
        return [p.x, p.y, q.x, q.y];
      },
      { life, width, wild: 22, color: Math.random() < 0.3 ? INK.pink : INK.cyan },
    );

  function complete() {
    full = true;
    wave = 0;
    $('heat-note').textContent = 'A full week. Keep that up and half a year looks like this.';
    if (!motion.on) {
      rise = 1;
      paint(0);
      return;
    }
    const c = middle(week);
    for (let i = 0; i < 7; i++) link(nodes[0], nodes[6], 0.35 + i * 0.09, 6);
    fx.burst(c.x, c.y, { n: 110, power: 1300 });
    world()?.shock(0, -0.4, now(), 1.7);
    award('week', 30, c.x, c.y);
  }

  days.forEach((b) => {
    b.addEventListener('click', (e) => {
      // A drag has already charged it; a click from the keyboard or a tap may also undo.
      if (b.dataset.fresh) {
        delete b.dataset.fresh;
        return;
      }
      if (e.detail === 0 && isOn(b)) b.setAttribute('aria-pressed', 'false');
      else charge(b);
    });
  });
  const sweep = (e) => {
    if (e.pointerType === 'mouse' && e.buttons === 0) return;
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('#week button');
    if (!el || isOn(el)) return;
    if (e.type === 'pointerdown') el.dataset.fresh = '1';
    charge(el);
  };
  week.addEventListener('pointerdown', (e) => {
    // Touch holds the pointer on the first day; the drag needs to reach the others.
    if (e.target.hasPointerCapture?.(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
    sweep(e);
  });
  week.addEventListener('pointermove', sweep);

  // The blocks: weeks run right, days run down, drawn from the back.
  const value = (c, r) => {
    const n = Math.sin(c * 12.9898 + r * 78.233) * 43758.5453;
    const v = n - Math.floor(n);
    return v < 0.1 ? 0 : 0.25 + v * 0.75;
  };
  const shade = (v, k) => {
    // From the line's violet to cyan, darker on the two sides.
    const c = [mix(46, 94, v), mix(40, 242, v), mix(104, 255, v)].map((n) => Math.round(n * k));
    return `rgb(${c.join(',')})`;
  };
  function size() {
    const d = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(heat.clientWidth * d);
    const h = Math.round(heat.clientHeight * d);
    if (heat.width !== w || heat.height !== h) {
      heat.width = w;
      heat.height = h;
    }
    return d;
  }
  function paint(t) {
    const d = size();
    const w = heat.clientWidth;
    const h = heat.clientHeight;
    const cols = w < 600 ? 14 : 26;
    const u = w / (cols + 7 * 0.62 + 0.5);
    const v = u * 0.4;
    const base = h - 7 * v - 14;
    const tall = Math.min(base - 10, u * 5.2);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (let r = 0; r < 7; r++)
      for (let c = 0; c < cols; c++) {
        const x = c * u + (6 - r) * u * 0.62 + 2;
        const y = base + r * v;
        const far = Math.hypot(c - cols / 2, r - 3);
        const val = value(c, r);
        const swell = 0.5 + 0.5 * Math.sin(c * 0.55 - t * 2.1 + r * 0.5);
        const front = Math.exp(-(((far - wave * 17) / 2.2) ** 2)) * Math.exp(-wave * 1.1);
        const lift = hot
          ? Math.exp(-((x + u / 2 - hot.x) ** 2 + (y - hot.y) ** 2) / (u * u * 5))
          : 0;
        const high =
          4 +
          tall *
            clamp(
              val * (0.1 + rise * 0.42 + swell * (0.05 + rise * 0.13)) + front * 0.6 + lift * 0.45,
            );
        const lum = clamp(val * (0.35 + rise * 0.6) + front + lift * 0.7);
        const a = u * 0.86;
        const s = u * 0.62 * 0.86;
        const e = v * 0.86;
        // Right side, front, top.
        ctx.fillStyle = shade(lum, 0.42);
        ctx.beginPath();
        ctx.moveTo(x + a, y);
        ctx.lineTo(x + a + s, y - e);
        ctx.lineTo(x + a + s, y - e - high);
        ctx.lineTo(x + a, y - high);
        ctx.fill();
        ctx.fillStyle = shade(lum, 0.66);
        ctx.fillRect(x, y - high, a, high);
        ctx.fillStyle = shade(lum, 1);
        ctx.beginPath();
        ctx.moveTo(x, y - high);
        ctx.lineTo(x + s, y - e - high);
        ctx.lineTo(x + a + s, y - e - high);
        ctx.lineTo(x + a, y - high);
        ctx.fill();
      }
  }
  const point = (e) => {
    const b = heat.getBoundingClientRect();
    hot = { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  heat.addEventListener('pointermove', point, { passive: true });
  heat.addEventListener('pointerdown', (e) => {
    point(e);
    wave = 0;
  });
  heat.addEventListener('pointerleave', () => {
    hot = null;
  });
  new ResizeObserver(() => paint(0)).observe(heat);

  return {
    motion(on) {
      if (on) return;
      hot = null;
      wave = 99;
      rise = 1;
      paint(0);
    },
    frame(dt, t) {
      if (!visible(week, 600) && !visible(heat)) return;
      wave += dt;
      rise += ((full ? 1 : 0.12) - rise) * Math.min(1, dt * 2.2);
      if (visible(heat)) paint(t);
      // Charged neighbours keep arcing, a few times a second at most.
      tick -= dt;
      if (tick > 0 || !visible(week)) return;
      tick = 0.16 + Math.random() * 0.3;
      const pairs = [];
      for (let i = 0; i < 6; i++) {
        const on = (n) => n.tagName === 'I' || isOn(n);
        if (on(nodes[i]) && on(nodes[i + 1])) pairs.push(i);
      }
      if (!pairs.length) return;
      const i = pairs[(Math.random() * pairs.length) | 0];
      link(nodes[i], nodes[i + 1], 0.22, 2.5);
    },
  };
}

// ---------------------------------------------------------------- the board
export function board({ $, fx, INK, motion, award, world, now }) {
  const el = $('board');
  const cols = [...el.querySelectorAll('.col')];
  const names = ['To do', 'Doing', 'Done'];
  const cards = [...el.querySelectorAll('.card')];
  /** Cards in the air: they carry a speed until a column catches them. */
  const flying = new Set();
  let held = null;

  function road() {
    const done = cols[2].querySelectorAll('.card').length;
    $('road-lit').style.strokeDasharray = `${String(Math.max(0.02, done / cards.length))} 1`;
    return done;
  }

  /** Moves a card into a column from wherever it is on screen. */
  function drop(card, to, vx = 0, vy = 0) {
    const from = card.getBoundingClientRect();
    const was = cols.indexOf(card.parentElement);
    card.style.transform = '';
    card.classList.remove('held');
    const others = cards.filter((c) => c !== card).map((c) => [c, c.getBoundingClientRect()]);
    if (was !== to) {
      cols[to].append(card);
      $('board-say').textContent = `${card.firstChild.textContent.trim()} is in ${names[to]}.`;
    }
    if (motion.on) {
      const settle = (c, a, ms) => {
        const b = c.getBoundingClientRect();
        if (a.left === b.left && a.top === b.top) return;
        c.animate(
          [
            { transform: `translate(${String(a.left - b.left)}px,${String(a.top - b.top)}px)` },
            { transform: 'none' },
          ],
          { duration: ms, easing: 'cubic-bezier(0.2, 1.35, 0.4, 1)' },
        );
      };
      for (const [c, a] of others) settle(c, a, 360);
      if (to === 2 && was !== 2) {
        fx.shatter(from, INK.cyan, vx, vy);
        const hit = middle(card);
        world()?.shock(...toWorld(hit.x, innerHeight * 0.75), now(), 1.2);
        card.animate(
          [
            { transform: 'scale(0)', opacity: 0 },
            { transform: 'none', opacity: 1 },
          ],
          {
            duration: 460,
            delay: 160,
            fill: 'backwards',
            easing: 'cubic-bezier(0.2, 1.7, 0.4, 1)',
          },
        );
      } else settle(card, from, 420);
    }
    if (!held && !flying.size) el.classList.remove('moving');
    if (road() === cards.length) {
      const c = middle(cols[2]);
      award('milestone', 50, c.x, c.y);
    }
    if (to === 2) {
      const c = middle(card);
      award(`card${String(cards.indexOf(card))}`, 20, c.x, c.y);
    }
  }

  const under = (x, y) => {
    let best = 0;
    let far = Infinity;
    cols.forEach((c, i) => {
      const b = c.getBoundingClientRect();
      const d = Math.hypot(
        Math.max(b.left - x, 0, x - b.right),
        Math.max(b.top - y, 0, y - b.bottom),
      );
      if (d < far) {
        far = d;
        best = i;
      }
    });
    return best;
  };
  const place = (f) => {
    f.card.style.transform = `translate(${f.x.toFixed(1)}px,${f.y.toFixed(1)}px) rotate(${f.r.toFixed(1)}deg)`;
  };
  const lightUp = (i) => cols.forEach((c, k) => c.classList.toggle('over', k === i));

  cards.forEach((card) => {
    card.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || held) return;
      for (const f of flying) if (f.card === card) return;
      card.setPointerCapture(e.pointerId);
      held = {
        card,
        id: e.pointerId,
        sx: e.clientX,
        sy: e.clientY,
        x: 0,
        y: 0,
        r: 0,
        vx: 0,
        vy: 0,
        t: e.timeStamp,
        moved: false,
      };
    });
    card.addEventListener('pointermove', (e) => {
      if (held?.id !== e.pointerId || held.card !== card) return;
      const x = e.clientX - held.sx;
      const y = e.clientY - held.sy;
      if (!held.moved && Math.hypot(x, y) < 6) return;
      if (!held.moved) {
        held.moved = true;
        card.classList.add('held');
        el.classList.add('moving');
      }
      const dt = Math.max(1, e.timeStamp - held.t) / 1000;
      held.vx = mix(held.vx, (x - held.x) / dt, 0.45);
      held.vy = mix(held.vy, (y - held.y) / dt, 0.45);
      Object.assign(held, {
        x,
        y,
        t: e.timeStamp,
        r: motion.on ? Math.max(-22, Math.min(22, held.vx * 0.012)) : 0,
      });
      place(held);
      lightUp(under(e.clientX, e.clientY));
    });
    const release = (e) => {
      if (held?.id !== e.pointerId || held.card !== card) return;
      const f = held;
      held = null;
      lightUp(-1);
      if (!f.moved) return;
      card.dataset.dragged = '1';
      setTimeout(() => delete card.dataset.dragged);
      if (e.timeStamp - f.t > 90) f.vx = f.vy = 0;
      if (e.type === 'pointercancel') {
        drop(card, cols.indexOf(card.parentElement));
      } else if (motion.on && Math.hypot(f.vx, f.vy) > 260) {
        f.vx = Math.max(-2600, Math.min(2600, f.vx));
        f.vy = Math.max(-2600, Math.min(2600, f.vy));
        f.age = 0;
        flying.add(f);
      } else {
        const c = middle(card);
        drop(card, under(c.x, c.y));
      }
    };
    card.addEventListener('pointerup', release);
    card.addEventListener('pointercancel', release);
    // A tap or a key moves the card one column on, so dragging is never needed.
    card.addEventListener('click', () => {
      if (card.dataset.dragged) return;
      const at = cols.indexOf(card.parentElement);
      drop(card, (at + 1) % 3);
      card.focus({ preventScroll: true });
    });
  });

  return {
    motion(on) {
      if (on) return;
      for (const f of flying) drop(f.card, cols.indexOf(f.card.parentElement));
      flying.clear();
      el.classList.remove('moving');
    },
    frame(dt) {
      if (!flying.size) return;
      const area = el.getBoundingClientRect();
      for (const f of flying) {
        f.age += dt;
        const k = Math.exp(-1.5 * dt);
        f.vx *= k;
        f.vy *= k;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.r += f.vx * 0.22 * dt;
        place(f);
        const c = middle(f.card);
        const half = { x: f.card.offsetWidth / 2, y: f.card.offsetHeight / 2 };
        const bounce = (axis, lo, hi) => {
          const v = axis === 'x' ? 'vx' : 'vy';
          const over = c[axis] < lo ? lo - c[axis] : c[axis] > hi ? hi - c[axis] : 0;
          if (!over || Math.sign(f[v]) === Math.sign(over)) return;
          f[axis] += over;
          f[v] *= -0.72;
          fx.burst(
            axis === 'x' ? c.x - Math.sign(over) * half.x : c.x,
            axis === 'y' ? c.y - Math.sign(over) * half.y : c.y,
            { n: 14, power: 420 },
          );
        };
        bounce('x', area.left + half.x, area.right - half.x);
        bounce('y', area.top + half.y, area.bottom - half.y);
        const at = under(c.x, c.y);
        lightUp(at);
        const speed = Math.hypot(f.vx, f.vy);
        // Done pulls a card in while it still has speed; the others wait until it slows down.
        if (speed < 170 || f.age > 2.4 || (at === 2 && f.age > 0.12 && speed < 1500)) {
          flying.delete(f);
          lightUp(-1);
          drop(f.card, at, f.vx, f.vy);
        }
      }
    },
  };
}

// ---------------------------------------------------------------- the diary and the ink
const HELLO =
  'M10 90C30 80 45 20 35 12C25 8 22 50 22 92C24 66 44 52 46 70C47 82 44 92 54 90C66 86 84 66 74 58C62 54 58 90 76 92C92 90 108 30 100 14C92 8 88 60 94 84C97 94 106 90 112 82C122 66 132 26 124 14C116 8 112 60 118 84C121 94 130 90 138 82C140 60 164 54 166 74C166 94 140 98 140 80C142 62 160 60 184 66';

export function logs({ $, fx, INK, motion, award }) {
  // ---- diary ----
  const book = $('book');
  const leaves = [...book.querySelectorAll('.leaf')];
  const turn = leaves.map(() => ({ at: 0, to: 0, v: 0 }));
  let open = 0;
  let opened = false;
  const back = $('page-back');
  const next = $('page-next');

  function show(i) {
    leaves[i].style.setProperty('--turn', turn[i].at.toFixed(4));
    leaves[i].style.zIndex = String(turn[i].at > 0.5 ? 1 + i : 9 - i);
  }
  function go(n) {
    // The closed back cover shows nothing, so the last leaf stays put.
    open = Math.max(0, Math.min(leaves.length - 1, n));
    opened = true;
    turn.forEach((l, i) => {
      l.to = i < open ? 1 : 0;
      if (!motion.on) {
        l.at = l.to;
        l.v = 0;
        show(i);
      }
    });
    back.disabled = open === 0;
    next.disabled = open === leaves.length - 1;
    leaves.forEach((l, i) => {
      l.querySelector('.front').inert = i !== open;
      l.querySelector('.back').inert = i !== open - 1;
    });
  }
  back.addEventListener('click', () => go(open - 1));
  next.addEventListener('click', () => {
    go(open + 1);
    const c = middle(book);
    award('page', 10, c.x, c.y);
  });
  let grab = null;
  book.addEventListener('pointerdown', (e) => {
    grab = { x: e.clientX, id: e.pointerId };
    book.setPointerCapture(e.pointerId);
  });
  book.addEventListener('pointermove', (e) => {
    if (grab?.id !== e.pointerId || !motion.on) return;
    const w = leaves[0].offsetWidth;
    const k = (grab.x - e.clientX) / (w * 1.4);
    const i = k > 0 ? open : open - 1;
    if (i < 0 || i >= leaves.length - 1) return;
    turn.forEach((l, j) => (l.to = j < open ? 1 : 0));
    turn[i].to = k > 0 ? Math.min(1, k) : Math.max(0, 1 + k);
  });
  const letGo = (e) => {
    if (grab?.id !== e.pointerId) return;
    const dx = grab.x - e.clientX;
    grab = null;
    if (e.type === 'pointerup' && Math.abs(dx) > 40) go(open + Math.sign(dx));
    else if (e.type === 'pointerup' && Math.abs(dx) < 6 && open < leaves.length - 1) go(open + 1);
    else go(open);
  };
  book.addEventListener('pointerup', letGo);
  book.addEventListener('pointercancel', letGo);
  leaves.forEach((_, i) => show(i));
  go(0);
  opened = false;

  // ---- ink ----
  const canvas = $('ink');
  const ctx = canvas.getContext('2d');
  const pens = [...document.querySelectorAll('.pen')];
  const colors = [INK.cyan, INK.pink, INK.gold];
  let color = colors[0];
  /** Strokes as [{ color, points: [x, y, width][] }], in CSS pixels, so a resize can redraw. */
  let strokes = [];
  let stroke = null;
  let demo = null;
  let touched = false;

  function segment(s, i) {
    const p = s.points;
    if (!p[i]) return;
    const [x, y, w] = p[i];
    const [px, py] = p[i - 1] ?? [x - 0.1, y];
    const [qx, qy] = p[i - 2] ?? [px, py];
    ctx.beginPath();
    ctx.moveTo((qx + px) / 2, (qy + py) / 2);
    ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
    ctx.strokeStyle = s.color;
    ctx.globalAlpha = 0.16;
    ctx.lineWidth = w * 3.4;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = w;
    ctx.stroke();
  }
  function redraw() {
    const d = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * d);
    canvas.height = Math.round(canvas.clientHeight * d);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.lineCap = 'round';
    for (const s of strokes) s.points.forEach((_, i) => segment(s, i));
  }
  new ResizeObserver(redraw).observe(canvas);

  const add = (e) => {
    const b = canvas.getBoundingClientRect();
    const all = e.getCoalescedEvents?.() ?? [];
    for (const c of all.length ? all : [e]) {
      const x = c.clientX - b.left;
      const y = c.clientY - b.top;
      const [px, py, pw] = stroke.points.at(-1) ?? [x, y, 6];
      const speed = Math.hypot(x - px, y - py);
      if (stroke.points.length && speed < 1.2) continue;
      const w = c.pointerType === 'pen' ? 2 + c.pressure * 11 : Math.max(3, 10 - speed * 0.28);
      stroke.points.push([x, y, mix(pw, w, 0.3)]);
      segment(stroke, stroke.points.length - 1);
      if (motion.on && Math.random() < 0.5)
        fx.piece(c.clientX, c.clientY, (Math.random() - 0.5) * 240, -Math.random() * 200, {
          color: stroke.color,
          size: 2.5,
          max: 0.5,
        });
    }
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    demo = null;
    touched = true;
    $('ink-hint').hidden = true;
    stroke = { color, points: [], id: e.pointerId };
    strokes.push(stroke);
    add(e);
  });
  canvas.addEventListener('pointermove', (e) => stroke?.id === e.pointerId && add(e));
  const lift = (e) => {
    if (stroke?.id !== e.pointerId) return;
    if (stroke.points.length > 8) award('ink', 15, e.clientX, e.clientY);
    stroke = null;
  };
  canvas.addEventListener('pointerup', lift);
  canvas.addEventListener('pointercancel', lift);

  pens.forEach((p, i) =>
    p.addEventListener('click', () => {
      color = colors[i];
      pens.forEach((q) => q.setAttribute('aria-pressed', String(q === p)));
    }),
  );
  $('ink-clear').addEventListener('click', () => {
    demo = null;
    touched = true;
    if (motion.on) {
      const b = canvas.getBoundingClientRect();
      const total = strokes.reduce((n, s) => n + s.points.length, 0);
      const every = Math.max(1, Math.ceil(total / 700));
      let n = 0;
      for (const s of strokes)
        for (const [x, y, w] of s.points)
          if (n++ % every === 0)
            fx.piece(
              b.left + x,
              b.top + y,
              260 + Math.random() * 900,
              (Math.random() - 0.6) * 620,
              {
                color: s.color,
                size: w * 0.7,
                g: -120,
                drag: 0.9,
                max: 1 + Math.random() * 0.9,
                flat: Math.random() < 0.4,
                life: (-x / Math.max(1, b.width)) * 0.35,
              },
            );
    }
    strokes = [];
    redraw();
    $('ink-hint').hidden = false;
  });

  function write() {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', HELLO);
    const length = path.getTotalLength();
    const k = (canvas.clientWidth * 0.76) / 184;
    const ox = canvas.clientWidth * 0.1;
    const oy = canvas.clientHeight / 2 - 56 * k;
    const points = Array.from({ length: 150 }, (_, i) => {
      const p = path.getPointAtLength((length * i) / 149);
      return [ox + p.x * k, oy + p.y * k, 5 + 3.5 * Math.sin(i * 0.5)];
    });
    const s = { color: INK.pink, points: [] };
    strokes.push(s);
    demo = { s, points, t: 0 };
    if (!motion.on) {
      s.points = points;
      demo = null;
      redraw();
    }
  }

  return {
    motion(on) {
      if (on) return;
      go(Math.max(1, open));
      if (demo) {
        demo.s.points = demo.points;
        demo = null;
        redraw();
      } else if (!touched && !strokes.length) write();
    },
    frame(dt) {
      if (!visible(book) && !visible(canvas)) return;
      const b = book.getBoundingClientRect();
      if (!opened && b.top < innerHeight * 0.55 && b.bottom > 0) go(1);
      turn.forEach((l, i) => {
        if (l.at === l.to && l.v === 0) return;
        l.v += ((l.to - l.at) * 70 - l.v * 12) * dt;
        l.at += l.v * dt;
        if (Math.abs(l.to - l.at) < 0.0005 && Math.abs(l.v) < 0.005) {
          l.at = l.to;
          l.v = 0;
        }
        show(i);
      });
      const c = canvas.getBoundingClientRect();
      if (!touched && !demo && !strokes.length && c.top < innerHeight * 0.65 && c.bottom > 0)
        write();
      if (demo) {
        demo.t += dt * 75;
        while (demo && demo.s.points.length < demo.t) {
          const p = demo.points[demo.s.points.length];
          if (!p) {
            demo = null;
            break;
          }
          demo.s.points.push(p);
          segment(demo.s, demo.s.points.length - 1);
          if (Math.random() < 0.6)
            fx.piece(
              c.left + p[0],
              c.top + p[1],
              (Math.random() - 0.5) * 260,
              -Math.random() * 220,
              {
                color: INK.pink,
                size: 2.5,
                max: 0.5,
              },
            );
        }
      }
    },
  };
}

// ---------------------------------------------------------------- the three screens
export function devices({ $, motion, pointer, clamp, award, fx }) {
  const run = document.querySelector('.dev-scroll');
  const all = [...document.querySelectorAll('.dev')];
  const slide = $('wipe-in');
  const wipe = $('wipe');
  const from = [
    { x: 0, y: -90, z: -2600, rx: 75, ry: 200, rz: 30 },
    { x: -150, y: 60, z: 1000, rx: -40, ry: -320, rz: -70 },
    { x: 170, y: 90, z: 1000, rx: 60, ry: 380, rz: 80 },
  ];
  const depth = [0, 70, 120];
  let locked = false;
  const tilt = { x: 0, y: 0 };
  const paint = () => wipe.style.setProperty('--wipe', `${String(100 - Number(slide.value))}%`);
  slide.addEventListener('input', () => {
    paint();
    const c = middle(slide);
    award('theme', 5, c.x, c.y);
  });
  paint();
  return {
    motion(on) {
      if (!on) for (const d of all) d.style.transform = '';
    },
    frame(dt) {
      const b = run.getBoundingClientRect();
      if (b.top > innerHeight || b.bottom < 0) return;
      const p = clamp((innerHeight * 0.55 - b.top) / (innerHeight * 1.5));
      tilt.x += ((pointer.inside ? pointer.ny * 5 : 0) - tilt.x) * Math.min(1, dt * 5);
      tilt.y += ((pointer.inside ? pointer.nx * 8 : 0) - tilt.y) * Math.min(1, dt * 5);
      all.forEach((d, i) => {
        const k = clamp((p - i * 0.16) / 0.62);
        const e = (1 - k) ** 3;
        const f = from[i];
        d.style.transform = `translate3d(${String(f.x * e)}%,${String(f.y * e)}%,${String(f.z * e + depth[i] * (1 - e))}px) rotateX(${String(f.rx * e + tilt.x)}deg) rotateY(${String(f.ry * e + tilt.y)}deg) rotateZ(${String(f.rz * e)}deg)`;
      });
      const home = p > 0.93;
      if (home && !locked && motion.on)
        for (const d of all) {
          const c = middle(d);
          fx.burst(c.x, c.y + d.offsetHeight / 2, { n: 24, power: 620 });
        }
      locked = home;
    },
  };
}

// ---------------------------------------------------------------- the two gates
export function gates({ $, fx, INK, motion, world, now, view }) {
  const ua = navigator.userAgent;
  const os = /Android/i.test(ua) ? 'android' : /Windows/i.test(ua) ? 'windows' : null;
  if (os)
    for (const el of document.querySelectorAll(`[data-os='${os}'],[data-steps='${os}']`))
      el.classList.add('first');

  const list = [...$('gates').children];
  for (const g of list) {
    g.addEventListener('pointermove', (e) => {
      if (!motion.on || e.pointerType !== 'mouse') return;
      const b = g.getBoundingClientRect();
      const x = (e.clientX - b.left) / b.width;
      const y = (e.clientY - b.top) / b.height;
      g.style.setProperty('--mx', `${String(x * 100)}%`);
      g.style.setProperty('--my', `${String(y * 100)}%`);
      g.style.transform = `rotateY(${String((x - 0.5) * 18)}deg) rotateX(${String((0.5 - y) * 14)}deg) translateZ(30px)`;
      g.style.transition = 'transform 0.08s linear';
    });
    g.addEventListener('pointerleave', () => {
      g.style.transform = '';
      g.style.transition = 'transform 0.6s cubic-bezier(0.2, 1.6, 0.4, 1)';
    });
  }
  // The link does the work; this only cheers.
  for (const a of document.querySelectorAll('a[data-os]'))
    a.addEventListener('click', () => {
      const c = middle(a);
      if (motion.on) {
        fx.party();
        fx.burst(c.x, c.y, {
          n: 80,
          power: 1100,
          color: a.dataset.os === 'android' ? INK.pink : INK.cyan,
        });
        world()?.shock(0, -0.4, now(), 1.7);
        view.warp = 1;
      }
      $('run').textContent = 'Your download is starting. The steps to install it are just below.';
    });
  return {
    motion(on) {
      if (!on) for (const g of list) g.removeAttribute('style');
    },
  };
}
