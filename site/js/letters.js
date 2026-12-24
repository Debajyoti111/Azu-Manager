// Headings whose letters are loose: they fly in, dodge the cursor and spring back.

const spread = (n) => (Math.random() - 0.5) * 2 * n;

/** Splits a heading into words and letters. Screen readers get the whole text once. */
function split(el) {
  const text = el.textContent.trim().replace(/\s+/g, ' ');
  const shown = document.createElement('span');
  shown.setAttribute('aria-hidden', 'true');
  const said = document.createElement('span');
  said.className = 'sr';
  said.textContent = text;
  const letters = [];
  text.split(' ').forEach((word, i) => {
    if (i) shown.append(' ');
    const w = document.createElement('span');
    w.className = 'word';
    for (const c of word) {
      const l = document.createElement('span');
      l.className = 'ltr';
      l.textContent = c;
      w.append(l);
      letters.push({ el: l, x: 0, y: 0, r: 0, s: 1, vx: 0, vy: 0, vr: 0, vs: 0, hx: 0, hy: 0 });
    }
    shown.append(w);
  });
  el.replaceChildren(said, shown);
  return letters;
}

export function createLetters(el) {
  const letters = split(el);
  let seen = false;
  let near = false;
  let awake = false;
  let wait = 0;

  const watch = new IntersectionObserver(
    ([e]) => {
      near = e.isIntersecting;
      if (near) measure();
    },
    { rootMargin: '10% 0px' },
  );
  watch.observe(el);

  function measure() {
    const box = el.getBoundingClientRect();
    for (const l of letters) {
      let x = l.el.offsetWidth / 2;
      let y = l.el.offsetHeight / 2;
      for (let n = l.el; n && n !== el; n = n.offsetParent) {
        x += n.offsetLeft;
        y += n.offsetTop;
        if (n.offsetParent && !el.contains(n.offsetParent)) {
          // offsetLeft is from a parent outside the heading.
          const p = n.offsetParent.getBoundingClientRect();
          x += p.left - box.left;
          y += p.top - box.top;
          break;
        }
      }
      l.hx = x;
      l.hy = y;
    }
  }
  addEventListener('resize', () => near && measure());

  return {
    el,
    /** Every letter starts far off, some of them right in front of the reader. */
    scatter(power = 1) {
      letters.forEach((l, i) => {
        l.x = spread(innerWidth * 0.55) * power;
        l.y = spread(innerHeight * 0.6) * power;
        l.r = spread(260) * power;
        l.s = Math.random() < 0.4 ? 5 : 0.05;
        l.vx = l.vy = l.vr = l.vs = 0;
        l.hold = 0.05 + i * 0.028;
        l.el.style.opacity = '0';
      });
      awake = true;
      seen = true;
      wait = 0;
    },
    kick(x, y, power) {
      const box = el.getBoundingClientRect();
      for (const l of letters) {
        const dx = box.left + l.hx - x;
        const dy = box.top + l.hy - y;
        const d = Math.hypot(dx, dy) + 30;
        const f = (power * 26000) / (d + 120);
        l.vx += (dx / d) * f;
        l.vy += (dy / d) * f;
        l.vr += spread(f * 0.9);
      }
      awake = true;
    },
    reset() {
      for (const l of letters) {
        Object.assign(l, { x: 0, y: 0, r: 0, s: 1, vx: 0, vy: 0, vr: 0, vs: 0, hold: 0 });
        l.el.style.transform = '';
        l.el.style.opacity = '';
      }
      awake = false;
      seen = true;
    },
    frame(dt, pointer) {
      if (!near) return;
      if (!seen) {
        const top = el.getBoundingClientRect().top;
        if (top > innerHeight * 0.86) return;
        this.scatter(0.8);
      }
      let box = null;
      const hot = pointer.fine && pointer.moved;
      if (hot) {
        box = el.getBoundingClientRect();
        const px = pointer.x;
        const py = pointer.y;
        if (
          px > box.left - 130 &&
          px < box.right + 130 &&
          py > box.top - 130 &&
          py < box.bottom + 130
        )
          awake = true;
        else box = null;
      }
      if (!awake) return;
      wait += dt;
      let moving = false;
      for (const l of letters) {
        if (l.hold > wait) {
          moving = true;
          continue;
        }
        if (l.hold) {
          l.hold = 0;
          l.el.style.opacity = '';
        }
        if (box) {
          const dx = box.left + l.hx + l.x - pointer.x;
          const dy = box.top + l.hy + l.y - pointer.y;
          const d = Math.hypot(dx, dy);
          if (d < 130) {
            const f = (1 - d / 130) * 5200;
            l.vx += (dx / (d + 8)) * f * dt;
            l.vy += (dy / (d + 8)) * f * dt;
            l.vr += (dx / (d + 8)) * f * 0.35 * dt;
          }
        }
        l.vx += (-l.x * 120 - l.vx * 13) * dt;
        l.vy += (-l.y * 120 - l.vy * 13) * dt;
        l.vr += (-l.r * 110 - l.vr * 12) * dt;
        l.vs += ((1 - l.s) * 120 - l.vs * 14) * dt;
        l.x += l.vx * dt;
        l.y += l.vy * dt;
        l.r += l.vr * dt;
        l.s += l.vs * dt;
        const rest =
          Math.abs(l.x) + Math.abs(l.y) + Math.abs(l.r) < 0.3 &&
          Math.abs(l.vx) + Math.abs(l.vy) + Math.abs(l.vr) < 4 &&
          Math.abs(1 - l.s) < 0.004;
        if (rest) {
          l.el.style.transform = '';
        } else {
          moving = true;
          l.el.style.transform = `translate(${l.x.toFixed(1)}px,${l.y.toFixed(1)}px) rotate(${l.r.toFixed(1)}deg) scale(${Math.max(0, l.s).toFixed(3)})`;
        }
      }
      awake = moving;
    },
  };
}
