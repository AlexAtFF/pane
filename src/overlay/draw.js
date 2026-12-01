// Drawing on the video in a watch party. The tools are in the party panel (side.html); while
// one is on, the layer over the picture takes the mouse instead of the video (no pause on
// click, no window drag). Points are fractions of the picture (0..1), so a mark lands on the
// same spot of the video in every window whatever its size. What others draw arrives as
// 'party-draw' (see the drawing notes at the top of src/main/party.js).
//
// A stroke: { c: colour '#rrggbb', s: line width as a fraction of the picture's height,
// t: tool (0 pen, 1 highlighter, 2 eraser), f: seconds until it fades (0 = stays), p: [x, y, ...] }.
// The eraser is a stroke too (it wipes pixels), so it travels, undoes and replays like any
// other. A fading stroke disappears f seconds after its last point.

import { $ } from './util.js';

// Quick colours in the colour picker (and what 0.6.1's colour numbers mean).
export const COLORS = ['#ff4d4d', '#ffd43b', '#3fcf8e', '#4dabf7', '#ffffff', '#c77dff', '#ff8fd1', '#111111'];
const OLD_SIZES = [0.0025, 0.005, 0.009, 0.016]; // 0.6.1's four sizes
// The size slider: line width as a fraction of the picture's height, on a log scale from a
// hairline to ten times the old thickest (a huge brush).
export const SIZE_MIN = 0.001;
export const SIZE_MAX = 0.16;

export const TOOLS = ['pen', 'marker', 'eraser'];
const TOOL_WIDTH = [1, 2, 2]; // the highlighter and eraser are wider than the pen at the same size
export const FADES = [1, 2, 3, 5, 10]; // seconds a fading line stays
const FADE_FOR = 700;
const HEX = /^#[0-9a-f]{6}$/i;
const colourOf = (c) => (HEX.test(c) ? c : COLORS[c] || COLORS[0]);
const sizeOf = (s) => (typeof s.s === 'number' ? s.s : OLD_SIZES[s.w] || OLD_SIZES[1]);
const FLUSH_MS = 40; // how often a stroke being drawn is sent on
const SEG_PAIRS = 60; // points per message at most (party.js accepts 64)

export function createDraw({ pane }) {
  const canvas = $('#draw');
  const ring = $('#draw-cursor');
  const g = canvas.getContext('2d');
  const strokes = new Map(); // id -> { c, w, t, f, p: [x, y, ...], at }
  const mine = []; // ids of my own strokes, newest last (for undo)
  let tool = { on: false, color: COLORS[0], size: 0.005, kind: 'pen', fade: 0 };
  let current = null; // the stroke being drawn: { id, c, s, t, f, buf, timer, last }
  let frame = 0;
  let hidden = new Set(); // ids of people whose drawings this window doesn't show (party panel)

  const widthOf = (s, H) => Math.max(1.5, sizeOf(s) * (TOOL_WIDTH[s.t] || 1) * H);

  function resize() {
    const r = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(window.innerWidth * r));
    const h = Math.max(1, Math.round(window.innerHeight * r));
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    redraw();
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
      const n = s.p.length / 2;
      if (!n || (s.by && hidden.has(s.by))) continue;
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
      g.save();
      g.globalCompositeOperation = s.t === 2 ? 'destination-out' : 'source-over';
      g.globalAlpha = (s.t === 1 ? 0.38 : 1) * alpha;
      g.strokeStyle = s.t === 2 ? '#000' : colourOf(s.c);
      g.lineWidth = widthOf(s, H);
      g.lineCap = s.t === 1 ? 'butt' : 'round';
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(s.p[0] * W, s.p[1] * H);
      if (n === 1) g.lineTo(s.p[0] * W + 0.1, s.p[1] * H); // a dot
      for (let i = 1; i < n; i++) g.lineTo(s.p[i * 2] * W, s.p[i * 2 + 1] * H);
      g.stroke();
      g.restore();
    }
    if (fading) schedule();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(redraw);
  }

  function add(id, seg) {
    let s = strokes.get(id);
    if (!s) {
      s = { c: seg.c, s: seg.s, w: seg.w, t: seg.t || 0, f: Number(seg.f) || 0, by: seg.by || null, p: [] };
      if (s.t === 2) s.f = 0; // an eraser never comes back
      strokes.set(id, s);
    }
    s.p.push(...seg.p);
    s.at = performance.now();
    schedule();
  }

  function clear() {
    strokes.clear();
    mine.length = 0;
    schedule();
  }

  // ---- my own drawing ------------------------------------------------------------------

  function flush() {
    if (!current || !current.buf.length) return;
    pane.send('draw', { op: 'seg', id: current.id, c: current.c, s: current.s, t: current.t, f: current.f, p: current.buf });
    current.buf = [];
  }

  function point(e) {
    const x = e.clientX / window.innerWidth;
    const y = e.clientY / window.innerHeight;
    const last = current.last;
    if (last && Math.hypot(x - last[0], (y - last[1]) * (window.innerHeight / window.innerWidth)) < 0.0015) return;
    current.last = [x, y];
    const p = [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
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
    const t = Math.max(0, TOOLS.indexOf(tool.kind));
    current = { id: Math.random().toString(36).slice(2, 10), c: colourOf(tool.color), s: tool.size, t, f: t !== 2 ? Number(tool.fade) || 0 : 0, buf: [], last: null };
    if (!current.f) mine.push(current.id); // a fading line goes by itself; undo is for the others
    point(e);
    flush();
    current.timer = setInterval(flush, FLUSH_MS);
  });
  canvas.addEventListener('pointermove', (e) => {
    moveRing(e);
    if (!current) return;
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [e]) point(ev);
  });
  canvas.addEventListener('pointerleave', () => ring.classList.remove('show'));
  const end = () => {
    if (!current) return;
    clearInterval(current.timer);
    flush();
    const s = strokes.get(current.id);
    if (s) s.at = performance.now(); // a fading line starts its 3 s when the drawing stops
    current = null;
    schedule();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', (e) => e.stopPropagation());

  /** The ring under the mouse shows the size (and, for the eraser, what it will wipe). */
  function moveRing(e) {
    if (!tool.on) return;
    const d = widthOf({ s: tool.size, t: Math.max(0, TOOLS.indexOf(tool.kind)) }, window.innerHeight);
    ring.style.width = `${d}px`;
    ring.style.height = `${d}px`;
    ring.style.transform = `translate(${e.clientX - d / 2}px, ${e.clientY - d / 2}px)`;
    ring.classList.add('show');
  }

  function undo() {
    const id = mine.pop();
    if (!id) return;
    strokes.delete(id);
    schedule();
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
    if (!tool.on) {
      end();
      ring.classList.remove('show');
    }
    document.body.classList.toggle('drawing', tool.on);
    document.body.classList.toggle('erasing', tool.on && tool.kind === 'eraser');
    document.body.style.setProperty('--ring', `${widthOf({ s: tool.size, t: Math.max(0, TOOLS.indexOf(tool.kind)) }, window.innerHeight)}px`);
    if (tool.on && ring.classList.contains('show')) {
      const d = widthOf({ s: tool.size, t: Math.max(0, TOOLS.indexOf(tool.kind)) }, window.innerHeight);
      ring.style.width = `${d}px`;
      ring.style.height = `${d}px`;
    }
    document.body.style.setProperty('--pen', colourOf(tool.color));
    $('#draw-hint').textContent = tool.kind === 'eraser' ? 'Erasing · wheel = size · right-click = back to drawing · Esc to stop' : `Drawing${tool.fade ? ` (fades after ${tool.fade} s)` : ''} · wheel = size · right-click = eraser · Esc or middle-click to stop`;
  }

  /** Someone else's drawing (or the host's whole set when joining). */
  function onRemote(d) {
    if (!d) return;
    if (d.op === 'all') {
      strokes.clear();
      for (const s of d.strokes || []) strokes.set(s.id, { c: s.c, s: s.s, w: s.w, t: s.t || 0, f: 0, by: s.by || null, p: [...s.p], at: performance.now() });
      schedule();
    } else if (d.op === 'seg') add(d.id, d);
    else if (d.op === 'del') {
      strokes.delete(d.id);
      schedule();
    } else if (d.op === 'clear') clear();
  }

  /** Whose drawings to leave out ({ id: { drawings } } from the party panel). */
  function setPrefs(prefs) {
    hidden = new Set(Object.entries(prefs || {}).filter(([, p]) => p && p.drawings === false).map(([id]) => id));
    schedule();
  }

  return { setTool, onRemote, clear, undo, setPrefs, isOn: () => tool.on };
}
