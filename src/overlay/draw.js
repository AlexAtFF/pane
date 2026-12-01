// Drawing on the video in a watch party. The pen is switched on from the party panel
// (side.html); while it is on, the layer over the picture takes the mouse instead of the
// video (no pause on click, no window drag). Points are fractions of the picture (0..1), so a
// mark lands on the same spot of the video in every window whatever its size. What others draw
// arrives as 'party-draw' (see the drawing notes at the top of src/main/party.js).

import { $ } from './util.js';

export const COLORS = ['#ff4d4d', '#ffd43b', '#3fcf8e', '#4dabf7', '#ffffff', '#c77dff'];
const SIZES = [0.003, 0.006, 0.012]; // line width as a fraction of the picture's height
const FLUSH_MS = 40; // how often a stroke being drawn is sent on
const SEG_PAIRS = 60; // points per message at most (party.js accepts 64)

export function createDraw({ pane }) {
  const canvas = $('#draw');
  const g = canvas.getContext('2d');
  const strokes = new Map(); // id -> { c, w, p: [x, y, ...] }
  const mine = []; // ids of my own strokes, newest last (for undo)
  let tool = { on: false, color: 0 };
  let current = null; // the stroke being drawn: { id, c, w, buf, timer, last }

  function resize() {
    const r = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(window.innerWidth * r));
    const h = Math.max(1, Math.round(window.innerHeight * r));
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    redraw();
  }

  /** Draw a stroke, or only its newest part (from pair `fromPair` on). */
  function paint(s, fromPair = 0) {
    const W = canvas.width;
    const H = canvas.height;
    const n = s.p.length / 2;
    if (!n) return;
    g.strokeStyle = COLORS[s.c] || COLORS[0];
    g.lineWidth = Math.max(2, (SIZES[s.w] || SIZES[1]) * H);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    const start = Math.max(0, fromPair - 1);
    g.moveTo(s.p[start * 2] * W, s.p[start * 2 + 1] * H);
    if (n === 1) g.lineTo(s.p[0] * W + 0.1, s.p[1] * H); // a dot
    for (let i = start + 1; i < n; i++) g.lineTo(s.p[i * 2] * W, s.p[i * 2 + 1] * H);
    g.stroke();
  }

  function redraw() {
    g.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of strokes.values()) paint(s);
  }

  function add(id, seg) {
    let s = strokes.get(id);
    if (!s) {
      s = { c: seg.c, w: seg.w, p: [] };
      strokes.set(id, s);
    }
    const from = s.p.length / 2;
    s.p.push(...seg.p);
    paint(s, from);
  }

  function clear() {
    strokes.clear();
    mine.length = 0;
    redraw();
  }

  // ---- my own drawing ------------------------------------------------------------------

  function flush() {
    if (!current || !current.buf.length) return;
    pane.send('draw', { op: 'seg', id: current.id, c: current.c, w: current.w, p: current.buf });
    current.buf = [];
  }

  function point(e) {
    const x = e.clientX / window.innerWidth;
    const y = e.clientY / window.innerHeight;
    const last = current.last;
    if (last && Math.hypot(x - last[0], (y - last[1]) * (window.innerHeight / window.innerWidth)) < 0.0015) return;
    current.last = [x, y];
    const p = [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
    add(current.id, { c: current.c, w: current.w, p });
    current.buf.push(...p);
    if (current.buf.length >= SEG_PAIRS * 2) flush();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!tool.on || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {}
    current = { id: Math.random().toString(36).slice(2, 10), c: tool.color, w: 1, buf: [], last: null };
    mine.push(current.id);
    point(e);
    flush();
    current.timer = setInterval(flush, FLUSH_MS);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!current) return;
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const ev of events.length ? events : [e]) point(ev);
  });
  const end = () => {
    if (!current) return;
    clearInterval(current.timer);
    flush();
    current = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('dblclick', (e) => e.stopPropagation());

  function undo() {
    const id = mine.pop();
    if (!id) return;
    strokes.delete(id);
    redraw();
    pane.send('draw', { op: 'del', id });
  }

  // Esc puts the pen down; Ctrl+Z takes back my last stroke. Caught before shortcuts.js.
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
    tool = { on: !!(next && next.on), color: (next && next.color) || 0 };
    if (!tool.on) end();
    document.body.classList.toggle('drawing', tool.on);
    document.body.style.setProperty('--pen', COLORS[tool.color] || COLORS[0]);
  }

  /** Someone else's drawing (or the host's whole set when joining). */
  function onRemote(d) {
    if (!d) return;
    if (d.op === 'all') {
      strokes.clear();
      for (const s of d.strokes || []) strokes.set(s.id, { c: s.c, w: s.w, p: [...s.p] });
      redraw();
    } else if (d.op === 'seg') add(d.id, d);
    else if (d.op === 'del') {
      strokes.delete(d.id);
      redraw();
    } else if (d.op === 'clear') clear();
  }

  return { setTool, onRemote, clear, undo, isOn: () => tool.on };
}
