// What the magnets between Pane windows look and sound like in a window (the engine is
// src/main/magnets.js). Three things arrive from the main process:
//   'magnet'          a window has just caught on one of this window's edges: the snap sound
//                     (in the window that was dragged) and the animation the owner picked
//                     (settings: magnetAnimation 1 = soft glow, 2 = a line closing along the
//                     seam, 3 = impact: flare, shockwave, sparks, a light running round the
//                     window; magnetVolume).
//   'magnet-tension'  a stuck window is being pulled: how hard (0..1), shown as a line on the
//                     seam that grows until it lets go.
//   'magnet-seams'    where this window touches others: each seam gets a handle that drags the
//                     whole group ('group:drag').
// An edge is 'left' | 'right' | 'top' | 'bottom'; from / to / at are fractions along it.

import { $, el } from './util.js';

const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const easeOutQuart = (t) => 1 - (1 - t) ** 4;
const easeInOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const clamp01 = (t) => Math.min(1, Math.max(0, t));

export function createMagnetFx({ pane, ctx }) {
  const settings = () => (ctx.cfg && ctx.cfg.magnets) || { animation: 2, volume: 0.9 };

  // ---- the sound ---------------------------------------------------------------------------

  // A short ceramic "snap" (sounds/magnet-snap.wav). Loaded once, played from the start each time.
  const snapSound = new Audio('sounds/magnet-snap.wav');
  snapSound.preload = 'auto';
  function click() {
    try {
      const volume = settings().volume;
      if (!(volume > 0)) return;
      snapSound.volume = Math.min(1, volume);
      snapSound.currentTime = 0;
      snapSound.play().catch(() => {});
    } catch {}
  }

  // ---- animations 1 and 2 (CSS) ----------------------------------------------------------------

  function replay(node, edge) {
    node.dataset.edge = edge;
    node.classList.remove('show');
    void node.offsetWidth; // restart the animation
    node.classList.add('show');
  }

  // ---- animation 3: impact (canvas) --------------------------------------------------------------

  let fx = null; // { canvas, g, hits: [...], frame }

  function impact(hit) {
    if (!fx) {
      const canvas = el('canvas');
      canvas.id = 'snap-fx';
      document.body.append(canvas);
      fx = { canvas, g: canvas.getContext('2d'), hits: [], frame: 0 };
    }
    const W = window.innerWidth;
    const H = window.innerHeight;
    const vertical = hit.edge === 'left' || hit.edge === 'right';
    const len = vertical ? H : W; // along the seam
    const across = vertical ? W : H; // into the window
    const a = hit.from * len;
    const b = hit.to * len;
    const c = clamp01(hit.at) * len;
    // local (u along the seam, v into the window) -> the window's x, y
    const map =
      hit.edge === 'left' ? (u, v) => [v, u] : hit.edge === 'right' ? (u, v) => [W - v, u] : hit.edge === 'top' ? (u, v) => [u, v] : (u, v) => [u, H - v];
    const sparks = [];
    const rnd = (lo, hi) => lo + Math.random() * (hi - lo);
    const palette = [[255, 255, 255], [255, 222, 160], [150, 196, 255], [255, 255, 255]];
    const count = Math.round(Math.min(90, 36 + (b - a) / 10));
    for (let i = 0; i < count; i++) {
      // more of them near the middle of the seam
      const spread = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
      const u = Math.min(b, Math.max(a, c + spread * (b - a) * 0.5));
      const speed = 240 + Math.random() ** 2 * 980;
      const [x, y] = map(u, 1);
      const [x1, y1] = map(u + rnd(-0.6, 0.6) * speed, 1 + speed); // one second of travel, inwards with some spray
      sparks.push({ x, y, vx: x1 - x, vy: y1 - y, born: rnd(0, 70), life: rnd(360, 860), size: rnd(1.1, 2.3), rgb: palette[i % palette.length] });
    }
    fx.hits.push({ ...hit, W, H, len, across, a, b, c, map, sparks, at0: performance.now(), last: performance.now() });
    if (!fx.frame) fx.frame = requestAnimationFrame(draw);
  }

  function draw(now) {
    fx.frame = 0;
    const { canvas, g } = fx;
    const r = window.devicePixelRatio || 1;
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (canvas.width !== Math.round(W * r) || canvas.height !== Math.round(H * r)) {
      canvas.width = Math.round(W * r);
      canvas.height = Math.round(H * r);
    }
    g.setTransform(r, 0, 0, r, 0, 0);
    g.clearRect(0, 0, W, H);
    g.globalCompositeOperation = 'lighter';
    fx.hits = fx.hits.filter((h) => now - h.at0 < 980);
    for (const h of fx.hits) drawHit(g, h, now);
    if (fx.hits.length) fx.frame = requestAnimationFrame(draw);
    else {
      canvas.remove();
      fx = null;
    }
  }

  function drawHit(g, h, now) {
    const t = now - h.at0;
    const dt = Math.min(0.05, (now - h.last) / 1000);
    h.last = now;
    const { map, a, b, c, len, across } = h;
    const [cx, cy] = map(c, 0);

    // 1. a wash of light running into the window from the seam
    if (t < 400) {
      const k = t / 400;
      const d = easeOutCubic(k) * across * 0.46;
      const band = across * 0.2;
      const [x0, y0] = map(0, Math.max(0, d - band));
      const [x1, y1] = map(0, d + band * 0.25);
      const grad = g.createLinearGradient(x0, y0, x1, y1);
      const alpha = 0.2 * (1 - k) ** 1.5;
      grad.addColorStop(0, 'rgba(120, 170, 255, 0)');
      grad.addColorStop(0.75, `rgba(170, 205, 255, ${alpha})`);
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, h.W, h.H);
    }

    // 2. the flare where they met
    if (t < 300) {
      const k = t / 300;
      const radius = 50 + easeOutCubic(k) * 130;
      const grad = g.createRadialGradient(cx, cy, 0, cx, cy, radius);
      grad.addColorStop(0, `rgba(255, 255, 255, ${0.85 * (1 - k) ** 2})`);
      grad.addColorStop(0.35, `rgba(170, 205, 255, ${0.4 * (1 - k) ** 2})`);
      grad.addColorStop(1, 'rgba(120, 170, 255, 0)');
      g.fillStyle = grad;
      g.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    }

    // 3. two shockwaves from that point (the window on the other side draws the other halves)
    const reach = Math.max(len, across) * 0.62;
    for (const [delay, life, rgb, width] of [[0, 720, '255, 255, 255', 3.8], [110, 780, '125, 176, 255', 2.8], [230, 760, '255, 255, 255', 1.4]]) {
      const k = (t - delay) / life;
      if (k <= 0 || k >= 1) continue;
      g.beginPath();
      g.arc(cx, cy, 6 + easeOutQuart(k) * reach, 0, Math.PI * 2);
      g.strokeStyle = `rgba(${rgb}, ${0.9 * (1 - k) ** 1.5})`;
      g.lineWidth = 0.6 + width * (1 - k);
      g.stroke();
    }

    // 4. the seam itself: white-hot from the middle out to both ends, then cooling
    if (t < 560) {
      const p = easeOutCubic(clamp01(t / 130));
      const alpha = t < 170 ? 1 : 1 - (t - 170) / 390;
      const [sx, sy] = map(c - (c - a) * p, 1.25);
      const [ex, ey] = map(c + (b - c) * p, 1.25);
      g.lineCap = 'round';
      for (const [width, style] of [[16, `rgba(125, 176, 255, ${0.3 * alpha})`], [7, `rgba(190, 220, 255, ${0.6 * alpha})`], [3, `rgba(255, 255, 255, ${alpha})`]]) {
        g.beginPath();
        g.moveTo(sx, sy);
        g.lineTo(ex, ey);
        g.strokeStyle = style;
        g.lineWidth = width;
        g.stroke();
      }
    }

    // 5. a light running round the rest of the window from both ends of that edge, meeting
    //    in the middle of the far side: with the other window's, the outline of the two as one
    if (t > 70 && t < 760) {
      const q = easeInOut(clamp01((t - 70) / 600));
      const total = across + len / 2;
      const head = q * total;
      const tail = Math.max(0, head - total * (0.34 - 0.2 * q));
      const fade = t > 640 ? 1 - (t - 640) / 120 : 1;
      for (const from of [0, len]) {
        // the path: along the side from the seam's corner to the far side, then towards its middle
        const at = (d) => (d <= across ? map(from, d) : map(from + Math.sign(len / 2 - from) * (d - across), across));
        const inset = (pt) => [Math.min(h.W - 1.25, Math.max(1.25, pt[0])), Math.min(h.H - 1.25, Math.max(1.25, pt[1]))];
        const steps = 18;
        for (let i = 0; i < steps; i++) {
          const d0 = tail + ((head - tail) * i) / steps;
          const d1 = tail + ((head - tail) * (i + 1)) / steps;
          const [x0, y0] = inset(at(d0));
          const [x1, y1] = inset(at(d1));
          g.beginPath();
          g.moveTo(x0, y0);
          g.lineTo(x1, y1);
          const glow = fade * ((i + 1) / steps) ** 1.6;
          g.strokeStyle = `rgba(125, 176, 255, ${glow * 0.3})`;
          g.lineWidth = 8;
          g.stroke();
          g.strokeStyle = `rgba(${i > steps - 5 ? '255, 255, 255' : '150, 196, 255'}, ${glow})`;
          g.lineWidth = 3;
          g.stroke();
        }
      }
      if (q >= 1) {
        // where the two lights meet
        const [mx, my] = map(len / 2, across - 1.25);
        const grad = g.createRadialGradient(mx, my, 0, mx, my, 46);
        grad.addColorStop(0, `rgba(255, 255, 255, ${0.8 * fade})`);
        grad.addColorStop(1, 'rgba(125, 176, 255, 0)');
        g.fillStyle = grad;
        g.fillRect(mx - 46, my - 46, 92, 92);
      }
    }

    // 6. sparks thrown off the seam
    if (t < 960) {
      g.lineCap = 'round';
      for (const s of h.sparks) {
        const age = t - s.born;
        if (age < 0 || age > s.life) continue;
        const drag = Math.exp(-2.6 * dt);
        s.vx *= drag;
        s.vy = s.vy * drag + 1150 * dt; // they fall
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        const alpha = (1 - age / s.life) ** 1.3;
        g.beginPath();
        g.moveTo(s.x, s.y);
        g.lineTo(s.x - s.vx * 0.03, s.y - s.vy * 0.03);
        g.strokeStyle = `rgba(${s.rgb[0]}, ${s.rgb[1]}, ${s.rgb[2]}, ${alpha})`;
        g.lineWidth = s.size;
        g.stroke();
      }
    }
  }

  // ---- 'magnet': a window caught on this one ---------------------------------------------------

  function snap(hit) {
    if (hit && hit.only === 'sound') return void click(); // the look is the party panel's (its edge)
    if (!hit || !hit.edge) return;
    const h = { from: 0, to: 1, at: 0.5, ...hit };
    const kind = settings().animation;
    if (kind === 1) replay($('#snap-glow'), h.edge);
    else if (kind === 2) replay($('#snap-seam'), h.edge);
    else impact(h);
    if (h.sound) click();
  }

  // ---- 'magnet-tension': a stuck window is being pulled -------------------------------------------

  const tensionBox = $('#snap-tension');
  const lines = new Map(); // edge -> element

  function tension({ edge, from = 0, to = 1, t = 0, pop }) {
    let line = lines.get(edge);
    if (!(t > 0) && !pop) {
      if (line) line.remove();
      lines.delete(edge);
      return;
    }
    if (!line) {
      line = el('i', 'tension');
      line.dataset.edge = edge;
      tensionBox.append(line);
      lines.set(edge, line);
    }
    line.style.setProperty('--from', `${from * 100}%`);
    line.style.setProperty('--size', `${(to - from) * 100}%`);
    if (pop) {
      // it let go: the line snaps apart and is gone
      lines.delete(edge);
      line.classList.add('pop');
      setTimeout(() => line.remove(), 260);
      return;
    }
    line.style.setProperty('--t', String(clamp01(t)));
  }

  // ---- 'magnet-seams': the handles a group is dragged by --------------------------------------------

  const handleBox = $('#seam-handles');
  let seamList = [];

  function handle(seam) {
    const zone = el('div', 'seam-handle');
    zone.dataset.edge = seam.edge;
    zone.dataset.tip = 'Drag to pull this window off';
    zone.append(el('i'));
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (seam.edge === 'left' || seam.edge === 'right') {
      // the stretch of the seam between the top buttons and the bottom bar
      const top = Math.max(seam.from * H, Math.min(64, H * 0.2));
      const bottom = Math.min(seam.to * H, H - Math.min(104, H * 0.3));
      if (bottom - top < 36) return null;
      zone.style.top = `${top}px`;
      zone.style.height = `${bottom - top}px`;
    } else {
      // a tab in the middle of the seam (the middle of the top and bottom bars is empty)
      const a = seam.from * W;
      const b = seam.to * W;
      const width = Math.min(84, (b - a) * 0.5); // just the grip: the bars have buttons either side
      if (width < 48) return null;
      zone.style.left = `${(a + b) / 2 - width / 2}px`;
      zone.style.width = `${width}px`;
    }
    let press = null;
    zone.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        zone.setPointerCapture(e.pointerId);
      } catch {}
      press = { x: e.screenX, y: e.screenY, dragging: false };
    });
    zone.addEventListener('pointermove', (e) => {
      if (!press || press.dragging || !(e.buttons & 1)) return;
      if (Math.hypot(e.screenX - press.x, e.screenY - press.y) > 3) {
        press.dragging = true;
        zone.classList.add('dragging');
        pane.send('group:drag');
      }
    });
    const up = () => {
      if (press && press.dragging) pane.send('window:drag-end');
      press = null;
      zone.classList.remove('dragging');
    };
    zone.addEventListener('pointerup', up);
    zone.addEventListener('pointercancel', up);
    for (const type of ['click', 'dblclick']) zone.addEventListener(type, (e) => e.stopPropagation());
    return zone;
  }

  function layoutSeams() {
    handleBox.replaceChildren(...seamList.map(handle).filter(Boolean));
    document.body.classList.toggle('has-seams', handleBox.childElementCount > 0);
  }

  function seams(list) {
    seamList = Array.isArray(list) ? list.filter((s) => s && typeof s.edge === 'string') : [];
    layoutSeams();
  }
  window.addEventListener('resize', layoutSeams);

  return { snap, tension, seams };
}
