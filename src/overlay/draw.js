// Drawing on the video in a watch party. The tools are in the party panel (side.html); while
// one is on, the layer over the picture takes the mouse instead of the video (no pause on
// click, no window drag) and the hover controls stay hidden. Points are fractions of the
// picture (0..1), so a mark lands on the same spot of the video in every window whatever its
// size. What others draw arrives as 'party-draw' (see the drawing notes at the top of
// src/main/party.js).
//
// A stroke: { c: colour '#rrggbb', s: size (fraction of the picture's height), t: tool,
// f: seconds until it fades (0 = stays), p: [x, y, ...] }. Tools (t):
//   0 pen, 1 highlighter, 2 eraser, 7 laser: freehand; p grows as it is drawn
//   3 line, 4 arrow, 5 box, 6 circle: shapes; p is [x0, y0, x1, y1], replaced while dragged (r)
//   8 liquify: not drawn; p is the path of the brush, which pushes the drawing it passes over
//     along with it (like Photoshop's Liquify "forward warp"). Only the drawing moves, never
//     the video. Every window applies the same pushes in the same order, so everyone ends up
//     with the same warped drawing; undoing a liquify rebuilds the drawing without it.
// Each stroke is turned into a dense outline (q) that is what gets drawn and what liquify
// bends; the eraser is a stroke too (it wipes pixels), so it travels, undoes and replays like
// any other. A fading stroke (and the laser, always) disappears f seconds after its last point.

import { $ } from './util.js';

// Quick colours in the colour picker (and what 0.6.1's colour numbers mean).
export const COLORS = ['#ff4d4d', '#ffd43b', '#3fcf8e', '#4dabf7', '#ffffff', '#c77dff', '#ff8fd1', '#111111'];
const OLD_SIZES = [0.0025, 0.005, 0.009, 0.016]; // 0.6.1's four sizes
// The size slider: line width as a fraction of the picture's height, on a log scale from a
// hairline to ten times the old thickest (a huge brush).
export const SIZE_MIN = 0.001;
export const SIZE_MAX = 0.16;

export const TOOLS = ['pen', 'marker', 'eraser', 'line', 'arrow', 'box', 'circle', 'laser', 'liquify'];
export const TOOL_NAMES = { pen: 'Pen', marker: 'Highlighter', eraser: 'Eraser', line: 'Line', arrow: 'Arrow', box: 'Box', circle: 'Circle', laser: 'Laser pointer', liquify: 'Liquify' };
const SHAPES = new Set([3, 4, 5, 6]);
const LASER = 7;
const LIQUIFY = 8;
const LASER_FADE = 0.8; // seconds
const LIQUIFY_REACH = 5; // the liquify brush's radius is this many times the size
// width on screen at the same size: the highlighter and eraser are wider than the pen
const TOOL_WIDTH = [1, 2, 2, 1, 1, 1, 1, 1.4, LIQUIFY_REACH * 2];
export const FADES = [1, 2, 3, 5, 10]; // seconds a fading line stays
const FADE_FOR = 700;
const STEP = 0.004; // outline points at most this far apart (fraction of the height), so liquify bends smoothly
const HEX = /^#[0-9a-f]{6}$/i;
const colourOf = (c) => (HEX.test(c) ? c : COLORS[c] || COLORS[0]);
const sizeOf = (s) => (typeof s.s === 'number' ? s.s : OLD_SIZES[s.w] || OLD_SIZES[1]);
const FLUSH_MS = 40; // how often a stroke being drawn is sent on
const SEG_PAIRS = 60; // points per message at most (party.js accepts 64)

export function createDraw({ pane }) {
  const canvas = $('#draw');
  const ring = $('#draw-cursor');
  const g = canvas.getContext('2d');
  const strokes = new Map(); // id -> { c, s, t, f, by, p: raw points, q: outline as drawn, at }
  const mine = []; // ids of my own strokes, newest last (for undo)
  let tool = { on: false, color: COLORS[0], size: 0.005, kind: 'pen', fade: 0 };
  let current = null; // the stroke being drawn
  let frame = 0;
  let hidden = new Set(); // ids of people whose drawings this window doesn't show (party panel)

  const toolIndex = (kind) => Math.max(0, TOOLS.indexOf(kind));
  const widthOf = (s, H) => Math.max(1.5, sizeOf(s) * (TOOL_WIDTH[s.t] || 1) * H);
  const aspect = () => canvas.width / Math.max(1, canvas.height);
  const shown = (s) => !(s.by && hidden.has(s.by));

  // ---- outlines --------------------------------------------------------------------------

  /** Points along a polyline, at most STEP apart (distances in picture heights). */
  function densify(pts, out = []) {
    const a = aspect();
    for (let i = 0; i < pts.length; i += 2) {
      const x = pts[i];
      const y = pts[i + 1];
      if (out.length) {
        const px = out[out.length - 2];
        const py = out[out.length - 1];
        const steps = Math.floor(Math.hypot((x - px) * a, y - py) / STEP);
        for (let k = 1; k < steps; k++) out.push(px + ((x - px) * k) / steps, py + ((y - py) * k) / steps);
      }
      out.push(x, y);
    }
    return out;
  }

  /** The outline a stroke is drawn with (before any liquify). */
  function baseOutline(s) {
    const p = s.p;
    if (!SHAPES.has(s.t)) return densify(p);
    const [x0, y0, x1, y1] = p.length >= 4 ? p : [p[0], p[1], p[0], p[1]];
    if (s.t === 3 || s.t === 4) return densify([x0, y0, x1, y1]);
    if (s.t === 5) return densify([x0, y0, x1, y0, x1, y1, x0, y1, x0, y0]);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rx = Math.abs(x1 - x0) / 2;
    const ry = Math.abs(y1 - y0) / 2;
    const pts = [];
    for (let k = 0; k <= 96; k++) {
      const a = (k / 96) * Math.PI * 2;
      pts.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
    }
    return densify(pts);
  }

  /** One push of the liquify brush, from (x0, y0) to (x1, y1), on everything drawn before `upTo`. */
  function push(upTo, x0, y0, x1, y1, radius) {
    const a = aspect();
    const dx = x1 - x0;
    const dy = y1 - y0;
    const r2 = radius * radius;
    for (const [id, s] of strokes) {
      if (id === upTo) break;
      if (s.t === LIQUIFY || !shown(s) || !s.q) continue;
      const q = s.q;
      for (let i = 0; i < q.length; i += 2) {
        const ex = (q[i] - x0) * a;
        const ey = q[i + 1] - y0;
        const d2 = ex * ex + ey * ey;
        if (d2 >= r2) continue;
        const k = 1 - d2 / r2;
        const w = k * k; // strongest in the middle of the brush, nothing at its edge
        q[i] += dx * w;
        q[i + 1] += dy * w;
      }
    }
  }

  /** Apply a liquify stroke's path from pair `from` on (from 0: all of it). */
  function liquify(id, s, from) {
    const radius = sizeOf(s) * LIQUIFY_REACH;
    for (let i = Math.max(1, from); i < s.p.length / 2; i++) push(id, s.p[i * 2 - 2], s.p[i * 2 - 1], s.p[i * 2], s.p[i * 2 + 1], radius);
  }

  /** Every outline from scratch, then every liquify in order (after an undo, a hide, a join). */
  function rebuild() {
    for (const [id, s] of strokes) {
      if (s.t === LIQUIFY) {
        if (shown(s)) liquify(id, s, 0);
      } else s.q = baseOutline(s);
    }
    schedule();
  }

  // ---- painting -------------------------------------------------------------------------

  function resize() {
    const r = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(window.innerWidth * r));
    const h = Math.max(1, Math.round(window.innerHeight * r));
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    redraw();
  }

  function path(q, W, H) {
    const n = q.length / 2;
    g.beginPath();
    g.moveTo(q[0] * W, q[1] * H);
    if (n === 1) g.lineTo(q[0] * W + 0.1, q[1] * H); // a dot
    for (let i = 1; i < n; i++) g.lineTo(q[i * 2] * W, q[i * 2 + 1] * H);
  }

  /** The arrow's head, pointing along the end of its (possibly bent) line. */
  function arrowHead(q, W, H, width) {
    const n = q.length / 2;
    if (n < 2) return;
    const ex = q[n * 2 - 2] * W;
    const ey = q[n * 2 - 1] * H;
    const len = Math.max(12, width * 4.5);
    let bx = ex;
    let by = ey;
    for (let i = n - 2; i >= 0; i--) {
      bx = q[i * 2] * W;
      by = q[i * 2 + 1] * H;
      if (Math.hypot(ex - bx, ey - by) >= len * 0.8) break;
    }
    const ang = Math.atan2(ey - by, ex - bx);
    if (!Number.isFinite(ang) || (bx === ex && by === ey)) return;
    g.beginPath();
    g.moveTo(ex + Math.cos(ang) * width * 0.6, ey + Math.sin(ang) * width * 0.6);
    g.lineTo(ex - Math.cos(ang - 0.45) * len, ey - Math.sin(ang - 0.45) * len);
    g.lineTo(ex - Math.cos(ang + 0.45) * len, ey - Math.sin(ang + 0.45) * len);
    g.closePath();
    g.fill();
  }

  /** Repaint everything, in order (an eraser only wipes what was drawn before it). */
  function redraw() {
    frame = 0;
    const W = canvas.width;
    const H = canvas.height;
    const t = performance.now();
    let fading = false;
    g.clearRect(0, 0, W, H);
    for (const [id, s] of strokes) {
      if (s.t === LIQUIFY || !shown(s) || !s.q || !s.q.length) continue;
      let alpha = 1;
      if (s.f && !(current && current.id === id)) {
        const age = t - s.at;
        const after = s.f * 1000;
        if (age >= after + FADE_FOR) {
          strokes.delete(id);
          const i = mine.indexOf(id);
          if (i >= 0) mine.splice(i, 1);
          continue;
        }
        fading = true;
        if (age > after) alpha = 1 - (age - after) / FADE_FOR;
      } else if (s.f) fading = true;
      const colour = colourOf(s.c);
      const width = widthOf(s, H);
      g.save();
      g.globalCompositeOperation = s.t === 2 ? 'destination-out' : 'source-over';
      g.globalAlpha = (s.t === 1 ? 0.38 : 1) * alpha;
      g.strokeStyle = s.t === 2 ? '#000' : colour;
      g.fillStyle = colour;
      g.lineWidth = width;
      g.lineCap = s.t === 1 ? 'butt' : 'round';
      g.lineJoin = 'round';
      if (s.t === LASER) {
        // a glowing trail with a bright core
        g.shadowColor = colour;
        g.shadowBlur = width * 3;
        path(s.q, W, H);
        g.stroke();
        g.shadowBlur = 0;
        g.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        g.lineWidth = Math.max(1, width * 0.35);
        path(s.q, W, H);
        g.stroke();
      } else {
        path(s.q, W, H);
        g.stroke();
        if (s.t === 4) arrowHead(s.q, W, H, width);
      }
      g.restore();
    }
    if (fading) schedule();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(redraw);
  }

  /** A piece of a stroke (mine or someone else's). seg.r: the shape's points, replacing the old ones. */
  function add(id, seg) {
    let s = strokes.get(id);
    if (!s) {
      s = { c: seg.c, s: seg.s, w: seg.w, t: seg.t || 0, f: Number(seg.f) || 0, by: seg.by || null, p: [], q: [] };
      if (s.t === 2 || s.t === LIQUIFY) s.f = 0; // an eraser or a push never comes back by itself
      strokes.set(id, s);
    }
    if (seg.r) {
      s.p = [...seg.p];
      s.q = baseOutline(s);
    } else {
      const from = s.p.length / 2;
      s.p.push(...seg.p);
      if (s.t === LIQUIFY) {
        if (shown(s)) liquify(id, s, from);
      } else {
        // carry on the outline from where it stopped
        const start = from ? [s.q[s.q.length - 2], s.q[s.q.length - 1]] : [];
        const more = densify([...start, ...seg.p]);
        s.q.push(...(from ? more.slice(2) : more));
      }
    }
    s.at = performance.now();
    schedule();
  }

  function clear() {
    strokes.clear();
    mine.length = 0;
    schedule();
  }

  // ---- my own drawing ------------------------------------------------------------------

  const round4 = (v) => Math.round(v * 10000) / 10000;

  function flush() {
    if (!current) return;
    const base = { op: 'seg', id: current.id, c: current.c, s: current.s, t: current.t, f: current.f };
    if (current.shape) {
      if (!current.dirty) return;
      current.dirty = false;
      pane.send('draw', { ...base, r: 1, p: current.p });
      return;
    }
    if (!current.buf.length) return;
    pane.send('draw', { ...base, p: current.buf });
    current.buf = [];
  }

  function point(e) {
    const x = e.clientX / window.innerWidth;
    const y = e.clientY / window.innerHeight;
    if (current.shape) {
      current.p = [current.p[0], current.p[1], round4(x), round4(y)];
      current.dirty = true;
      add(current.id, { c: current.c, s: current.s, t: current.t, f: current.f, r: 1, p: current.p });
      return;
    }
    const last = current.last;
    if (last && Math.hypot(x - last[0], (y - last[1]) * (window.innerHeight / window.innerWidth)) < 0.0015) return;
    current.last = [x, y];
    const p = [round4(x), round4(y)];
    add(current.id, { c: current.c, s: current.s, t: current.t, f: current.f, p });
    current.buf.push(...p);
    if (current.buf.length >= SEG_PAIRS * 2) flush();
  }

  // While drawing: the wheel sizes the brush (one size for every tool), a right-click switches
  // to the eraser (and back again), a middle-click puts the tool down.
  let beforeEraser = 'pen';
  const SIZE_STEP = 1.15;
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!tool.on) return;
      e.preventDefault();
      e.stopPropagation();
      const size = Math.min(SIZE_MAX, Math.max(SIZE_MIN, tool.size * (e.deltaY < 0 ? SIZE_STEP : 1 / SIZE_STEP)));
      tool = { ...tool, size: Math.round(size * 100000) / 100000 };
      moveRing(e);
      pane.send('draw:tool', tool);
    },
    { passive: false },
  );
  canvas.addEventListener('contextmenu', (e) => {
    if (!tool.on) return;
    e.preventDefault();
    e.stopPropagation(); // no right-click menu while drawing
    end();
    if (tool.kind === 'eraser') tool = { ...tool, kind: beforeEraser };
    else {
      beforeEraser = tool.kind;
      tool = { ...tool, kind: 'eraser' };
    }
    pane.send('draw:tool', tool);
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (tool.on && e.button === 1) {
      e.preventDefault();
      pane.send('draw:tool', { ...tool, on: false });
      return;
    }
    if (!tool.on || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
    const t = toolIndex(tool.kind);
    const f = t === LASER ? LASER_FADE : t === 2 || t === LIQUIFY ? 0 : Number(tool.fade) || 0;
    current = { id: Math.random().toString(36).slice(2, 10), c: colourOf(tool.color), s: tool.size, t, f, buf: [], last: null, shape: SHAPES.has(t) };
    if (current.shape) {
      const x = round4(e.clientX / window.innerWidth);
      const y = round4(e.clientY / window.innerHeight);
      current.p = [x, y, x, y];
    }
    if (!current.f) mine.push(current.id); // a fading line goes by itself; undo is for the others
    point(e);
    flush();
    current.timer = setInterval(flush, FLUSH_MS);
  });
  canvas.addEventListener('pointermove', (e) => {
    moveRing(e);
    if (!current) return;
    if (current.shape) return point(e);
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [e]) point(ev);
    return undefined;
  });
  canvas.addEventListener('pointerleave', () => ring.classList.remove('show'));
  const end = () => {
    if (!current) return;
    clearInterval(current.timer);
    flush();
    const s = strokes.get(current.id);
    if (s) s.at = performance.now(); // a fading line starts its count when the drawing stops
    current = null;
    schedule();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', (e) => e.stopPropagation());

  /** The ring under the mouse shows the size (for liquify: how far the push reaches). */
  function moveRing(e) {
    if (!tool.on) return;
    const d = widthOf({ s: tool.size, t: toolIndex(tool.kind) }, window.innerHeight);
    ring.style.width = `${d}px`;
    ring.style.height = `${d}px`;
    ring.style.transform = `translate(${e.clientX - d / 2}px, ${e.clientY - d / 2}px)`;
    ring.classList.add('show');
  }

  function undo() {
    const id = mine.pop();
    if (!id) return;
    const was = strokes.get(id);
    strokes.delete(id);
    if (was && was.t === LIQUIFY) rebuild();
    else schedule();
    pane.send('draw', { op: 'del', id });
  }

  // Esc puts the tool down; Ctrl+Z takes back my last stroke. Caught before shortcuts.js.
  window.addEventListener(
    'keydown',
    (e) => {
      if (!tool.on) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        pane.send('draw:tool', { on: false });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.stopImmediatePropagation();
        undo();
      }
    },
    true,
  );

  window.addEventListener('resize', resize);
  resize();

  function setTool(next) {
    tool = { on: false, color: COLORS[0], size: 0.005, kind: 'pen', fade: 0, ...(next || {}) };
    tool.on = !!tool.on;
    if (!TOOLS.includes(tool.kind)) tool.kind = 'pen';
    if (!tool.on) {
      end();
      ring.classList.remove('show');
    }
    document.body.classList.toggle('drawing', tool.on);
    document.body.classList.toggle('erasing', tool.on && tool.kind === 'eraser');
    document.body.classList.toggle('liquifying', tool.on && tool.kind === 'liquify');
    if (tool.on && ring.classList.contains('show')) {
      const d = widthOf({ s: tool.size, t: toolIndex(tool.kind) }, window.innerHeight);
      ring.style.width = `${d}px`;
      ring.style.height = `${d}px`;
    }
    document.body.style.setProperty('--pen', colourOf(tool.color));
    const name = TOOL_NAMES[tool.kind] || 'Pen';
    const fades = tool.fade && !['eraser', 'liquify', 'laser'].includes(tool.kind) ? ` (fades after ${tool.fade} s)` : '';
    $('#draw-hint').textContent =
      tool.kind === 'eraser'
        ? 'Eraser · wheel = size · right-click = back · Esc to stop'
        : tool.kind === 'liquify'
          ? 'Liquify: drag to push the drawing around · wheel = brush size · Esc to stop'
          : `${name}${fades} · wheel = size · right-click = eraser · Esc or middle-click to stop`;
  }

  /** Someone else's drawing (or the host's whole set when joining). */
  function onRemote(d) {
    if (!d) return;
    if (d.op === 'all') {
      strokes.clear();
      for (const s of d.strokes || []) strokes.set(s.id, { c: s.c, s: s.s, w: s.w, t: s.t || 0, f: 0, by: s.by || null, p: [...s.p], q: [], at: performance.now() });
      rebuild();
    } else if (d.op === 'seg') add(d.id, d);
    else if (d.op === 'del') {
      const was = strokes.get(d.id);
      strokes.delete(d.id);
      if (was && was.t === LIQUIFY) rebuild();
      else schedule();
    } else if (d.op === 'clear') clear();
  }

  /** Whose drawings to leave out ({ id: { drawings } } from the party panel). */
  function setPrefs(prefs) {
    hidden = new Set(Object.entries(prefs || {}).filter(([, p]) => p && p.drawings === false).map(([id]) => id));
    rebuild(); // their liquify pushes go too
  }

  return { setTool, onRemote, clear, undo, setPrefs, isOn: () => tool.on };
}
