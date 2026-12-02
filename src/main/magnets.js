'use strict';
// The magnets between Pane windows: the engine. The maths (and how it is meant to feel) is in
// magnet.js; this file moves the windows.
//
// WHERE A DRAGGED WINDOW GOES IS WORKED OUT FROM THE MOUSE ITSELF, never from the rectangle
// Windows proposes while it runs a move. Windows adds each mouse step to wherever the window
// was last put, so a window that is being held back (a magnet's pull) or pulled in (a catch)
// would lose track of the mouse: it sticks, or creeps. Here every step is
//     where the window started + how far the mouse has gone since + what the magnets do,
// in screen pixels (see magnet.js on why pixels).
//
// A DRAG (startDrag, from the overlay's 'window:drag'):
//   - no other Pane window about: Windows' own move, untouched (native-drag.js start()).
//   - the window is free (touches nothing): Windows' own move runs (that is what makes
//     Windows Snap work), and every 'will-move' is answered with our own position
//     ("system" mode); a timer steps as well, for the things that move without the mouse.
//   - the window is stuck to others ("held"): no Windows move yet. A timer follows the mouse
//     and the window comes away along magnet.pull(). Let go early: it springs back. Pull it
//     free: it catches up with the mouse (a short blend), and from then on it is a free window:
//     Windows' own move is started for it, button still down.
// A GROUP DRAG (startGroupDrag, from a seam's handle in the overlay): every window of the
//   group moves as one; a timer does it all (no Windows move: Windows Snap would grab one
//   window out of the group).
// A drag ends when Windows says its move is over ('moved'), or when the mouse button is up.
//
// RESIZING a window that is stuck to others resizes the whole group like one big window
// (onWillResize; magnet.groupScaler). Also from the mouse, for the same reason.
//
// When a window catches: a click and an animation in both overlays ('magnet'), and with
// animation 3 the window that was hit gives way a little and swings back (recoil).
// While a held window is pulled, both sides of the seam show the tension ('magnet-tension').
// Every window is told where its seams are ('magnet-seams'): those are the group's handles.
//
// Probes put a pretend mouse in `test` (cursor(), button()); nothing here needs a real one.

const { screen } = require('electron');
const drag = require('./native-drag');
const magnet = require('./magnet');
const config = require('./config');

const STEP_MS = 5;
const RELEASE_BLEND_MS = 130; // a window that let go catching up with the mouse
const UNSEAT_BLEND_MS = 90; // a light seat letting go
const SPRING_BACK_MS = 190;
const RECOIL = { reach: 7, hz: 6.5, fade: 95, ms: 430 }; // DIPs it gives way, swings a second, ms to die down, total ms

let manager = null;
let session = null; // the drag in progress
let sizing = null; // the group resize in progress
let recoil = null; // the windows giving way after a hit
let springs = new Set(); // spring-back animations still running
let seamTimer = null;
const sentSeams = new WeakMap(); // window -> the seams it was last told (as text)
const test = { cursor: null, button: null };

const cursor = () => (test.cursor ? test.cursor() : drag.cursorPixel());
const buttonDown = () => (test.button ? test.button() : drag.buttonDown());
const enabled = () => !!manager && config.get().windowMagnets !== false && drag.isNative();
const animation = () => Number(config.get().magnetAnimation) || 2;
const scaleOf = (pw) => screen.getDisplayMatching(pw.win.getBounds()).scaleFactor || 1;

/** Every Pane window magnets apply to, with its rectangle in pixels. */
function items() {
  const out = [];
  for (const pw of manager.windows) {
    const win = pw.win;
    if (pw.destroyed || !win.isVisible() || win.isMinimized() || win.isMaximized() || win.isFullScreen()) continue;
    const rect = drag.pixelRect(win);
    if (rect) out.push({ id: win.id, pw, rect });
  }
  return out;
}

const shifted = (r, x, y) => ({ x: r.x + x, y: r.y + y, width: r.width, height: r.height });

/** The part of an edge two rectangles share, as fractions along that edge of `r`: { from, to, at }. */
function shared(r, other, edge) {
  const along = edge === 'left' || edge === 'right';
  const lo = along ? Math.max(r.y, other.y) - r.y : Math.max(r.x, other.x) - r.x;
  const hi = along ? Math.min(r.y + r.height, other.y + other.height) - r.y : Math.min(r.x + r.width, other.x + other.width) - r.x;
  const size = along ? r.height : r.width;
  const from = Math.max(0, lo / size);
  const to = Math.min(1, hi / size);
  return { from, to, at: (from + to) / 2 };
}

// ---- dragging ---------------------------------------------------------------------------------

function init(m) {
  manager = m;
}

/** The overlay says: this window is being dragged by its video. */
function startDrag(pw) {
  endSession(true);
  const win = pw.win;
  if (win.isFullScreen()) return;
  if (!enabled() || win.isMaximized()) return void drag.start(win);
  const all = items();
  const me = all.find((i) => i.pw === pw);
  const at = cursor();
  if (!me || all.length < 2 || !at) return void drag.start(win);
  finishRecoil();
  finishSprings();
  const k = scaleOf(pw);
  // what it is stuck to right now: { o, side } (side: where this window is, seen from o)
  const seats = magnet
    .links(all, k)
    .filter((l) => l.a === me.id || l.b === me.id)
    .map((l) => ({ o: all.find((i) => i.id === (l.a === me.id ? l.b : l.a)), side: l.b === me.id ? l.side : magnet.OPPOSITE[l.side] }));
  session = {
    kind: 'window',
    pw,
    movers: [pw],
    start: new Map([[pw, me.rect]]),
    cursor0: at,
    k,
    phase: seats.length ? 'held' : 'free',
    system: false,
    seats,
    // sliding along a neighbour after letting go keeps the seat it started with (no new click)
    contact: {
      x: seats.filter((s) => s.side === 'right' || s.side === 'left').map((s) => ({ id: s.o.id, side: s.side, mi: 0 }))[0] || null,
      y: seats.filter((s) => s.side === 'below' || s.side === 'above').map((s) => ({ id: s.o.id, side: s.side, mi: 0 }))[0] || null,
    },
    off: { x: 0, y: 0 },
    fix: { x: 0, y: 0 }, // what the magnets added last step (to notice a seat letting go)
    blend: null,
    tension: -1,
    upSince: 0,
    clickAt: 0,
    clicks: 0, // snap sounds this drag (one per landing, not one per neighbour)
    freeSince: 0, // since when it has touched nothing (a new landing after that may click again)
    shown: new Map(), // seam animations shown lately, by 'id:side' -> time
    timer: null,
  };
  if (!seats.length) systemMove(session);
  session.timer = setInterval(step, STEP_MS);
}

/** The overlay says: the group this window belongs to is being dragged by one of its seams. */
function startGroupDrag(pw) {
  endSession(true);
  if (!enabled() || pw.win.isFullScreen() || pw.win.isMaximized()) return;
  const all = items();
  const at = cursor();
  const k = scaleOf(pw);
  const ids = all.some((i) => i.pw === pw) ? magnet.group(pw.win.id, all, k) : [];
  if (ids.length < 2 || !at) return void startDrag(pw);
  finishRecoil();
  finishSprings();
  const members = ids.map((id) => all.find((i) => i.id === id));
  session = {
    kind: 'group',
    pw,
    movers: members.map((i) => i.pw),
    start: new Map(members.map((i) => [i.pw, i.rect])),
    cursor0: at,
    k,
    phase: 'free',
    system: false,
    seats: [],
    contact: { x: null, y: null },
    off: { x: 0, y: 0 },
    fix: { x: 0, y: 0 },
    blend: null,
    tension: -1,
    upSince: 0,
    clickAt: 0,
    clicks: 0, // snap sounds this drag (one per landing, not one per neighbour)
    freeSince: 0, // since when it has touched nothing (a new landing after that may click again)
    shown: new Map(), // seam animations shown lately, by 'id:side' -> time
    timer: null,
  };
  for (const m of session.movers) if (m !== pw) m.win.moveTop(); // the whole group comes to the front
  session.timer = setInterval(step, STEP_MS);
}

/** Hand the window to Windows' own move (button still down): Windows Snap works from here. */
function systemMove(s) {
  s.system = true;
  if (!test.cursor) drag.start(s.pw.win);
}

function step() {
  const s = session;
  if (!s) return;
  if (s.movers.some((pw) => pw.destroyed)) return void endSession(true);
  const at = cursor();
  if (!at) return;
  const now = Date.now();
  const down = buttonDown();
  if (s.system && s.movers.length === 1) {
    // Windows changes a window's size as its own move begins when it was snapped to a side of
    // the screen (it goes back to the size it had, under the mouse): carry on from there.
    const cur = drag.pixelRect(s.pw.win);
    const was = s.start.get(s.pw);
    if (cur && (cur.width !== was.width || cur.height !== was.height)) {
      s.start.set(s.pw, cur);
      s.cursor0 = at;
      s.off = { x: 0, y: 0 };
      s.fix = { x: 0, y: 0 };
      s.blend = null;
    }
  }
  const ox = at.x - s.cursor0.x;
  const oy = at.y - s.cursor0.y;
  let x = 0;
  let y = 0;
  let seated = [];
  let others = null;
  let released = false;

  if (s.phase === 'held') {
    const o = Math.hypot(ox, oy);
    const p = magnet.pull(o, s.k);
    if (p.released) {
      // it lets go: from where it is now it catches up with the mouse
      s.phase = 'release';
      released = true;
      tension(s, 0, true);
    } else {
      x = o ? (ox / o) * p.d : 0;
      y = o ? (oy / o) * p.d : 0;
      tension(s, p.u, false);
    }
  }
  if (s.phase !== 'held') {
    const movers = s.movers.map((pw) => shifted(s.start.get(pw), ox, oy));
    others = items().filter((i) => !s.movers.includes(i.pw));
    if (!s.contact.x && !s.contact.y) s.freeSince = s.freeSince || now;
    else s.freeSince = 0;
    const r = magnet.settle(movers, others, s.contact, s.k);
    seated = r.seated;
    x = ox + r.dx;
    y = oy + r.dy;
    // from where it is now it catches up with the mouse; and a seat that lets go is a jump:
    // either is spread over a moment
    if (released) s.blend = { x: s.off.x - x, y: s.off.y - y, at: now, ms: RELEASE_BLEND_MS };
    else if (!s.blend && !seated.length && Math.hypot(r.dx - s.fix.x, r.dy - s.fix.y) > 5 * s.k) s.blend = { x: s.fix.x - r.dx, y: s.fix.y - r.dy, at: now, ms: UNSEAT_BLEND_MS };
    s.fix = { x: r.dx, y: r.dy };
    s.target = { x, y };
    if (s.blend) {
      const t = (now - s.blend.at) / s.blend.ms;
      if (t >= 1 || seated.length) s.blend = null;
      else {
        const e = (1 - t) ** 3;
        x += s.blend.x * e;
        y += s.blend.y * e;
      }
    }
    if (s.phase === 'release' && !s.blend) {
      s.phase = 'free';
      if (s.kind === 'window' && down) systemMove(s);
    }
  }
  place(s, x, y);
  for (const seat of seated) caught(s, seat, others);

  // the end of the drag
  if (down) s.upSince = 0;
  else {
    s.upSince = s.upSince || now;
    if (!s.system) endSession();
    else if (now - s.upSince > 160) {
      // Windows' move should have ended by now ('moved'); make sure it has
      drag.cancelSystemMove(s.pw.win);
      endSession();
    }
  }
}

/** Put the dragged windows `x`, `y` pixels from where they started. */
function place(s, x, y) {
  const X = Math.round(x);
  const Y = Math.round(y);
  if (X === s.off.x && Y === s.off.y) return;
  s.off = { x: X, y: Y };
  if (s.movers.length === 1) {
    const r = s.start.get(s.pw);
    drag.setPixelPosition(s.pw.win, r.x + X, r.y + Y);
  } else drag.setPixelBoundsMany(s.movers.map((pw) => ({ win: pw.win, x: s.start.get(pw).x + X, y: s.start.get(pw).y + Y })));
}

/** A dragged window has just seated against another: the click, the animation, the recoil. */
function caught(s, seat, others) {
  const mover = s.movers[seat.mi];
  const other = others.find((o) => o.id === seat.id);
  if (!mover || !other) return;
  const now = Date.now();
  // the line along the seam: once per seam, not again while it flickers on and off
  const key = `${seat.id}:${seat.side}`;
  const fresh = now - (s.shown.get(key) || 0) > 700;
  s.shown.set(key, now);
  // the click: once per landing. Sliding into a slot with three neighbours, or a seat that
  // lets go and comes back, is one landing; it may click again only after touching nothing for a moment.
  const sound = s.clicks === 0 || (s.freeSince > 0 && now - s.freeSince > 400 && now - s.clickAt > 1200);
  if (sound) {
    s.clicks += 1;
    s.clickAt = now;
    s.freeSince = 0;
  }
  if (!fresh && !sound) return;
  const mine = shifted(s.start.get(mover), s.off.x, s.off.y);
  const myEdge = magnet.EDGE_FACING[seat.side];
  const theirEdge = magnet.EDGE_FACING[magnet.OPPOSITE[seat.side]];
  mover.toOverlay('magnet', { edge: myEdge, ...shared(mine, other.rect, myEdge), sound });
  other.pw.toOverlay('magnet', { edge: theirEdge, ...shared(other.rect, mine, theirEdge), sound: false });
  if (animation() === 3) startRecoil(s, other, seat.side);
}

/** Windows' move asks where the window may go. */
function onWillMove(pw, event) {
  const s = session;
  if (!s || s.pw !== pw || !s.system) return;
  event.preventDefault(); // we place it ourselves, from the mouse
  step();
}

/** Windows' move is over. */
function onMoved(pw) {
  if (session && session.pw === pw && session.system) endSession();
  else refreshSoon();
}

/** The overlay saw the mouse button come up (drags that Windows isn't running). */
function pointerUp(pw) {
  if (!session || session.pw !== pw || session.system || test.button) return;
  step();
  if (session && session.pw === pw) endSession();
}

/** `aborted`: just stop (a window went away, another drag starts); otherwise finish properly. */
function endSession(aborted) {
  const s = session;
  if (!s) return;
  session = null;
  clearInterval(s.timer);
  tension(s, 0, false);
  if (aborted) return void refreshSoon();
  if (s.phase === 'held') return void springBack(s);
  if (s.blend && s.target) place(s, s.target.x, s.target.y); // let go while still catching up: finish the move
  finishRecoil();
  if (s.kind === 'window') {
    // dropped against another window: it takes that window's size
    const seat = s.contact.x || s.contact.y;
    const other = seat && [...manager.windows].find((o) => !o.destroyed && o.win.id === seat.id);
    if (other && !s.pw.destroyed) {
      // taking the neighbour's size must not grow it over some other window
      const rest = items().filter((i) => i.pw !== s.pw);
      const free = (r) => !rest.some((i) => Math.min(r.x + r.width, i.rect.x + i.rect.width) - Math.max(r.x, i.rect.x) > 2 && Math.min(r.y + r.height, i.rect.y + i.rect.height) - Math.max(r.y, i.rect.y) > 2);
      s.pw.matchNeighbour(other, seat.side, refreshSoon, free);
    }
  }
  refreshSoon();
}

/** Let go before it came free: back to where it was stuck. */
function springBack(s) {
  const from = { ...s.off };
  if (!from.x && !from.y) return void refreshSoon();
  const started = Date.now();
  const anim = { timer: null, finish: null };
  const frame = (t) => {
    const e = (1 - t) ** 3;
    place(s, from.x * e, from.y * e);
  };
  anim.finish = () => {
    clearInterval(anim.timer);
    springs.delete(anim);
    if (!s.pw.destroyed) frame(1);
    refreshSoon();
  };
  anim.timer = setInterval(() => {
    if (s.pw.destroyed) return void anim.finish();
    const t = Math.min(1, (Date.now() - started) / SPRING_BACK_MS);
    frame(t);
    if (t >= 1) anim.finish();
  }, STEP_MS);
  springs.add(anim);
}

function finishSprings() {
  for (const a of [...springs]) a.finish();
  springs = new Set();
}

// ---- tension, recoil --------------------------------------------------------------------------------

/** Show how hard a held window is being pulled (0..1) on both sides of each of its seams. */
function tension(s, u, pop) {
  if (!s.seats.length) return;
  const t = Math.round(u * 50) / 50;
  if (t === s.tension && !pop) return;
  s.tension = t;
  const mine = s.start.get(s.pw);
  for (const seat of s.seats) {
    const myEdge = magnet.EDGE_FACING[seat.side];
    const theirEdge = magnet.EDGE_FACING[magnet.OPPOSITE[seat.side]];
    if (!s.pw.destroyed) s.pw.toOverlay('magnet-tension', { edge: myEdge, ...shared(mine, seat.o.rect, myEdge), t, pop: !!pop });
    if (!seat.o.pw.destroyed) seat.o.pw.toOverlay('magnet-tension', { edge: theirEdge, ...shared(seat.o.rect, mine, theirEdge), t, pop: !!pop });
  }
}

/**
 * The window that was hit (and whatever is stuck to it) gives way in the direction of the hit
 * and swings back. The dragged window is seated against it, so it follows.
 */
function startRecoil(s, other, side) {
  finishRecoil();
  const rest = items().filter((i) => !s.movers.includes(i.pw));
  const ids = magnet.group(other.id, rest, s.k);
  const members = ids.map((id) => rest.find((i) => i.id === id)).filter(Boolean);
  // the dragged window is on `side` of it: it is pushed the other way
  const dir = { right: [-1, 0], left: [1, 0], below: [0, -1], above: [0, 1] }[side];
  const started = Date.now();
  const r = { timer: null, members, finish: null };
  const put = (d) => drag.setPixelBoundsMany(members.filter((m) => !m.pw.destroyed).map((m) => ({ win: m.pw.win, x: m.rect.x + Math.round(dir[0] * d), y: m.rect.y + Math.round(dir[1] * d) })));
  r.finish = () => {
    clearInterval(r.timer);
    if (recoil === r) recoil = null;
    put(0);
  };
  r.timer = setInterval(() => {
    const t = Date.now() - started;
    if (t >= RECOIL.ms) return void r.finish();
    put(RECOIL.reach * s.k * Math.exp(-t / RECOIL.fade) * Math.sin((2 * Math.PI * RECOIL.hz * t) / 1000) * 1.6);
  }, STEP_MS);
  recoil = r;
}

function finishRecoil() {
  if (recoil) recoil.finish();
}

// ---- resizing a group -------------------------------------------------------------------------------

/**
 * A window is being resized by `edge`. If it is stuck to others the whole group is resized
 * like one big window and this returns true (the event is taken care of).
 */
function onWillResize(pw, event, edge) {
  if (!enabled()) return false;
  const now = Date.now();
  if (!sizing || sizing.pw !== pw || sizing.edge !== edge || now - sizing.at > 1500) {
    sizing = null;
    const all = items();
    const at = cursor();
    if (!at || !all.some((i) => i.pw === pw)) return false;
    const k = scaleOf(pw);
    const ids = magnet.group(pw.win.id, all, k);
    if (ids.length < 2) return false;
    finishRecoil();
    finishSprings();
    const members = ids.map((id) => {
      const it = all.find((i) => i.id === id);
      const f = it.pw.frame();
      const fixedW = Math.round(f.w * k) + Math.round(it.pw.chatW() * k);
      return { id, pw: it.pw, rect: it.rect, vw: Math.max(1, it.rect.width - fixedW), fixedW, fixedH: Math.round(f.h * k), ratio: it.pw.ratio, minVw: Math.round(it.pw.minVideoWidth * k) };
    });
    sizing = { pw, edge, at: now, cursor0: at, members, scaler: magnet.groupScaler(members, edge, k) };
  }
  sizing.at = now;
  event.preventDefault();
  const at = cursor();
  if (!at) return true;
  const across = edge.includes('left') || edge.includes('right');
  const moved = across ? at.x - sizing.cursor0.x : at.y - sizing.cursor0.y;
  const rects = sizing.scaler.layout(sizing.scaler.solve(sizing.scaler.start + moved));
  const list = [];
  for (const m of sizing.members) {
    const r = rects.get(m.id);
    if (r && !m.pw.destroyed) list.push({ win: m.pw.win, ...r });
  }
  drag.setPixelBoundsMany(list);
  return true;
}

/** A resize has ended. True if it was a group's. */
function onResized(pw) {
  if (!sizing || sizing.pw !== pw) {
    refreshSoon();
    return false;
  }
  const members = sizing.members;
  sizing = null;
  for (const m of members) if (!m.pw.destroyed) m.pw.layout();
  refreshSoon();
  return true;
}

// ---- seams (the handles of a group), and coming to the front together ---------------------------------

/** Tell every window where it touches others (only the parts its own UI covers). */
function refreshSeams() {
  seamTimer = null;
  if (!manager) return;
  if (session || sizing) return void refreshSoon();
  const all = enabled() ? items() : [];
  for (const pw of manager.windows) {
    if (pw.destroyed) continue;
    const me = all.find((i) => i.pw === pw);
    let list = [];
    if (me) {
      const k = scaleOf(pw);
      const panels = Math.round(pw.shownPx * k); // the party panel / live chat: not the overlay's
      const video = Math.max(1, me.rect.width - panels);
      for (const sm of magnet.seams(me.id, all, k)) {
        if (sm.edge === 'right' && panels) continue;
        if (sm.edge === 'top' || sm.edge === 'bottom') {
          // along the width: keep the part over the video, as fractions of the video's width
          const from = Math.min(1, (sm.from * me.rect.width) / video);
          const to = Math.min(1, (sm.to * me.rect.width) / video);
          if (to - from > 0.02) list.push({ edge: sm.edge, from, to });
        } else list.push({ edge: sm.edge, from: sm.from, to: sm.to });
      }
    }
    const text = JSON.stringify(list);
    if (sentSeams.get(pw) === text) continue;
    sentSeams.set(pw, text);
    pw.toOverlay('magnet-seams', list);
  }
}

function refreshSoon() {
  if (seamTimer) clearTimeout(seamTimer);
  seamTimer = setTimeout(refreshSeams, 140);
}

/** What a window's overlay asks for when it starts. */
function seamsFor(pw) {
  try {
    return JSON.parse(sentSeams.get(pw) || '[]');
  } catch {
    return [];
  }
}

/** One window of a group was brought to the front: the others come too (without the focus). */
function onFocus(pw) {
  if (!enabled() || session || sizing) return;
  const all = items();
  if (!all.some((i) => i.pw === pw)) return;
  const ids = magnet.group(pw.win.id, all, scaleOf(pw));
  for (const id of ids) {
    const it = all.find((i) => i.id === id);
    if (it && it.pw !== pw) it.pw.win.moveTop();
  }
}

/** The windows of `pw`'s group that lie to its right: [{ pw, rect }] (they move when it grows a side panel). */
function rightOf(pw) {
  if (!enabled() || session || sizing) return [];
  const all = items();
  const me = all.find((i) => i.pw === pw);
  if (!me) return [];
  const ids = magnet.group(me.id, all, scaleOf(pw));
  return all.filter((i) => i.pw !== pw && ids.includes(i.id) && i.rect.x >= me.rect.x + me.rect.width - 2).map((i) => ({ pw: i.pw, rect: i.rect }));
}

/** A window is going away. */
function forget(pw) {
  if (session && session.movers.includes(pw)) endSession(true);
  if (sizing && sizing.members.some((m) => m.pw === pw)) sizing = null;
  if (recoil && recoil.members.some((m) => m.pw === pw)) finishRecoil();
  refreshSoon();
}

/** For probes: what is going on. */
function state() {
  return session ? { kind: session.kind, phase: session.phase, system: session.system, off: { ...session.off }, contact: { ...session.contact } } : null;
}

module.exports = { init, startDrag, startGroupDrag, pointerUp, onWillMove, onMoved, onWillResize, onResized, onFocus, forget, rightOf, refreshSoon, refreshSeams, seamsFor, state, test, items };
