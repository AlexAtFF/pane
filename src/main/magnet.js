'use strict';
// The magnets between Pane windows: the maths only (no windows, no timers; src/main/magnets.js
// is the engine that uses it, and `node probe/magnet-math.js` checks it).
//
// Rectangles are { x, y, width, height } in SCREEN PIXELS (what is really on screen: at 175%
// display scaling Electron's scaled units round differently from window to window). Distances
// below are written in scaled units (DIPs) and multiplied by `k`, the display's pixels per DIP.
//
// How it is meant to feel:
//   - CATCHING. A window dragged close to another one feels its pull before it touches: inside
//     CATCH the gap closes faster than the mouse moves, faster the closer it gets, and inside
//     SEAT_IN it is seated: flush, with a click. A freshly seated window is held lightly: move
//     the mouse more than SEAT_OUT from the seat and it lets go again.
//   - SETTLED. Once the mouse button has been let go the magnets have settled. Dragging a
//     settled window means pulling it off (pull()): it barely moves at first, comes away more
//     and more easily, and at RELEASE of the way to PULL it lets go and catches up with the
//     mouse. Let go of the button before that and it springs back to its seat.
//   - LINING UP. A seated window lines its top (or bottom) up with its neighbour's when they are
//     within ALIGN of each other (lefts / rights for windows stacked one above the other).
//   - ONE WINDOW PER SPOT. Windows can be dragged over each other freely; nothing pushes them
//     apart. But a seat is only made where the window would not lie on top of another one
//     (settle() skips those), so a drop never snaps a window into a taken spot.
//   - GROUPS. Windows that touch are one group (group()). Their seams are the handles a whole
//     group is dragged by (seams()), and resizing one resizes all of them like one big window
//     (groupScaler()).

const DIP = {
  CATCH: 36, // a free window starts to be pulled in from this far
  SEAT_IN: 12, // closer than this: seated
  SEAT_OUT: 22, // a light (same-drag) seat lets go beyond this
  ALIGN: 16, // seated windows line up within this
  ALIGN_FLAT: 9, // ...and are held exactly in line within this
  PULL: 420, // mouse travel that would pull a settled window all the way off (140, 210, 315, then 420 with STIFF: the owner kept asking for stiffer)
  MIN_OVERLAP: 24, // windows must share at least this much edge to hold on to each other
};
const RELEASE = 0.86; // how far along PULL a settled window lets go
// How little a held window gives before it lets go. At 1 it came away with the mouse (up to three
// quarters of the mouse's travel) and felt loose; the owner asked for "10 times stiffer": it now
// gives a tenth of that (about 27 DIPs at most), then breaks free and jumps to the mouse.
const STIFF = 10;
const CATCH_CURVE = 0.65; // < 1: the gap closes faster and faster as it gets smaller

const right = (r) => r.x + r.width;
const bottom = (r) => r.y + r.height;
const overlapY = (a, b) => Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
const overlapX = (a, b) => Math.min(right(a), right(b)) - Math.max(a.x, b.x);

/**
 * Is `b` touching `r`, and on which side of it? 'right' = b is to the right of r, 'left',
 * 'below', 'above'; null if they don't touch. `slack`: pixels apart that still count;
 * `shared`: how much edge they must share.
 */
function touching(b, r, slack = 2, shared = 1) {
  if (Math.abs(b.x - right(r)) <= slack && overlapY(b, r) >= shared) return 'right';
  if (Math.abs(right(b) - r.x) <= slack && overlapY(b, r) >= shared) return 'left';
  if (Math.abs(b.y - bottom(r)) <= slack && overlapX(b, r) >= shared) return 'below';
  if (Math.abs(bottom(b) - r.y) <= slack && overlapX(b, r) >= shared) return 'above';
  return null;
}

// ---- pulling a settled window off -----------------------------------------------------------

/**
 * The mouse has moved `o` pixels from where it grabbed a settled window. How far has the window
 * come away (d), how close to letting go is it (u, 0..1, for the tension line), and has it let go?
 */
function pull(o, k) {
  const range = DIP.PULL * k;
  const v = Math.max(0, o) / range;
  if (v >= RELEASE) return { d: o, u: 1, released: true };
  return { d: (o * v * v) / STIFF, u: v / RELEASE, released: false };
}

// ---- catching ---------------------------------------------------------------------------------

/**
 * The gap the mouse asks for (g, pixels; negative = pushed into the other window) and whether
 * this pair is seated already -> the gap the window really gets, and whether it is seated now.
 */
function catchGap(g, seated, k) {
  const a = Math.abs(g);
  if (a <= (seated ? DIP.SEAT_OUT : DIP.SEAT_IN) * k) return { gap: 0, seated: true };
  const reach = DIP.CATCH * k;
  if (a >= reach) return { gap: g, seated: false };
  const v = (a - DIP.SEAT_IN * k) / (reach - DIP.SEAT_IN * k);
  return { gap: Math.sign(g) * reach * v ** CATCH_CURVE, seated: false };
}

/** Lining up: the offset the mouse asks for -> the offset the window gets (0 = in line). */
function detent(delta, k) {
  const a = Math.abs(delta);
  const flat = DIP.ALIGN_FLAT * k;
  const reach = DIP.ALIGN * k;
  if (a <= flat) return 0;
  if (a >= reach) return delta;
  return (Math.sign(delta) * (a - flat) * reach) / (reach - flat);
}

/**
 * Where a dragged window (or a group dragged as one: several `movers`) settles among the
 * `others` ([{ id, rect }]).
 * `movers` are where the mouse alone would put them. `state` is kept between calls by the
 * caller: { x, y }, each null or { id, side, mi } = seated against that window on that axis
 * (mi: which mover). Returns the correction { dx, dy } for all movers, and `seated`: the seats
 * made in this very step ([{ axis, id, side, mi }]: the click).
 */
function settle(movers, others, state, k) {
  const seatedNow = [];
  const minShare = (m, r, across) => Math.min(DIP.MIN_OVERLAP * k, 0.25 * Math.min(across ? m.width : m.height, across ? r.width : r.height));

  const axis = (name) => {
    const cands = [];
    movers.forEach((m, mi) => {
      for (const o of others) {
        const r = o.rect;
        if (name === 'x') {
          if (overlapY(m, r) < minShare(m, r, false)) continue;
          cands.push({ mi, id: o.id, side: 'right', g: m.x - right(r) }); // m to the right of r
          cands.push({ mi, id: o.id, side: 'left', g: r.x - right(m) }); // m to the left of r
        } else {
          if (overlapX(m, r) < minShare(m, r, true)) continue;
          cands.push({ mi, id: o.id, side: 'below', g: m.y - bottom(r) });
          cands.push({ mi, id: o.id, side: 'above', g: r.y - bottom(m) });
        }
      }
    });
    // a seat that would put a mover on top of another window is no seat (deeper than the other
    // axis's own seat could still take up)
    const deep = DIP.SEAT_OUT * k + 1;
    const taken = (c) => {
      const d = c.side === 'right' || c.side === 'below' ? -c.g : c.g;
      return movers.some((m) => {
        const at = name === 'x' ? { x: m.x + d, y: m.y, width: m.width, height: m.height } : { x: m.x, y: m.y + d, width: m.width, height: m.height };
        return others.some((o) => overlapX(at, o.rect) > deep && overlapY(at, o.rect) > deep);
      });
    };
    for (let i = cands.length - 1; i >= 0; i--) if (Math.abs(cands[i].g) < DIP.CATCH * k && taken(cands[i])) cands.splice(i, 1);
    const held = state[name];
    let pick = held ? cands.find((c) => c.id === held.id && c.side === held.side && c.mi === held.mi && Math.abs(c.g) <= DIP.SEAT_OUT * k) : null;
    const wasSeated = !!pick;
    if (!pick) {
      for (const c of cands) if (Math.abs(c.g) < DIP.CATCH * k && (!pick || Math.abs(c.g) < Math.abs(pick.g))) pick = c;
    }
    if (!pick) {
      state[name] = null;
      return 0;
    }
    const { gap, seated } = catchGap(pick.g, wasSeated, k);
    if (seated) {
      if (!wasSeated) seatedNow.push({ axis: name, id: pick.id, side: pick.side, mi: pick.mi });
      state[name] = { id: pick.id, side: pick.side, mi: pick.mi };
    } else state[name] = null;
    // 'right' / 'below': the mover is after the other, a bigger gap = further along the axis
    return pick.side === 'right' || pick.side === 'below' ? gap - pick.g : pick.g - gap;
  };

  let dx = axis('x');
  let dy = axis('y');

  // seated side by side and free up and down: line the tops or bottoms up (and the other way round)
  const line = (seat, across) => {
    const m = movers[seat.mi];
    const o = others.find((x) => x.id === seat.id);
    if (!m || !o) return 0;
    const r = o.rect;
    const first = across ? m.x + dx - r.x : m.y + dy - r.y;
    const last = across ? right(m) + dx - right(r) : bottom(m) + dy - bottom(r);
    const delta = Math.abs(first) <= Math.abs(last) ? first : last;
    return detent(delta, k) - delta;
  };
  if (state.x && !state.y) dy += line(state.x, false);
  else if (state.y && !state.x) dx += line(state.y, true);

  return { dx, dy, seated: seatedNow };
}

// ---- groups -------------------------------------------------------------------------------------

/** Pairs that hold on to each other: [{ a, b, side }] (side: where b is, seen from a). */
function links(items, k = 1) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      const share = Math.min(DIP.MIN_OVERLAP * k, 0.25 * Math.min(a.rect.width, a.rect.height, b.rect.width, b.rect.height));
      const side = touching(b.rect, a.rect, 2, share);
      if (side) out.push({ a: a.id, b: b.id, side });
    }
  }
  return out;
}

/** The ids of everything stuck together with `id` (itself included), `id` first. */
function group(id, items, k = 1) {
  const ls = links(items, k);
  const seen = [id];
  for (let i = 0; i < seen.length; i++) {
    for (const l of ls) {
      const other = l.a === seen[i] ? l.b : l.b === seen[i] ? l.a : null;
      if (other !== null && !seen.includes(other)) seen.push(other);
    }
  }
  return seen;
}

const OPPOSITE = { right: 'left', left: 'right', below: 'above', above: 'below' };
/** A window that is on `side` of its neighbour touches it with this edge ('right' -> its left edge). */
const EDGE_FACING = { right: 'left', left: 'right', below: 'top', above: 'bottom' };

/**
 * The seams of one window: [{ id, edge, from, to }]: which of its edges ('left', 'right', 'top',
 * 'bottom') touches window `id`, along which part of that edge (fractions 0..1).
 */
function seams(id, items, k = 1) {
  const me = items.find((i) => i.id === id);
  if (!me) return [];
  const out = [];
  for (const l of links(items, k)) {
    if (l.a !== id && l.b !== id) continue;
    const otherId = l.a === id ? l.b : l.a;
    const other = items.find((i) => i.id === otherId).rect;
    const mySide = l.b === id ? l.side : OPPOSITE[l.side]; // where I am, seen from the other
    const edge = EDGE_FACING[mySide];
    const r = me.rect;
    const along = edge === 'left' || edge === 'right';
    const lo = along ? Math.max(r.y, other.y) - r.y : Math.max(r.x, other.x) - r.x;
    const hi = along ? Math.min(bottom(r), bottom(other)) - r.y : Math.min(right(r), right(other)) - r.x;
    const size = along ? r.height : r.width;
    out.push({ id: otherId, edge, from: lo / size, to: hi / size });
  }
  return out;
}

/**
 * Resizing a group like one big window. `members`: [{ id, rect, vw, fixedW, fixedH, ratio, minVw }]
 * as they are when the resize begins (the window being resized first): rect in pixels, vw = the
 * width of its video, fixedW / fixedH = the pixels of it that don't scale (frame, side panels).
 * `edge`: the edge or corner being dragged ('left', 'top-right', ...).
 * Returns { layout(s) -> Map(id -> rect), solve(target) -> s }:
 *   layout(s): every video s times as big, every window flush against the same neighbours as
 *     before, and the whole group placed like a single window being resized by that edge
 *     (a corner: the group's opposite corner stays put; a side: the middle of the group's
 *     opposite side stays put);
 *   solve(target): the s that puts the dragged edge of the first member at `target` (pixels).
 */
function groupScaler(members, edge, k = 1) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const ls = links(members, k);
  // neighbours in the order they are placed (breadth first from the dragged window)
  const order = [];
  const seen = new Set([members[0].id]);
  const queue = [members[0].id];
  while (queue.length) {
    const a = queue.shift();
    for (const l of ls) {
      const b = l.a === a ? l.b : l.b === a ? l.a : null;
      if (b === null || seen.has(b)) continue;
      seen.add(b);
      queue.push(b);
      order.push({ from: a, to: b, side: l.a === a ? l.side : OPPOSITE[l.side] }); // where `to` is, seen from `from`
    }
  }
  const box = (rects) => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const r of rects) {
      x0 = Math.min(x0, r.x);
      y0 = Math.min(y0, r.y);
      x1 = Math.max(x1, right(r));
      y1 = Math.max(y1, bottom(r));
    }
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  };
  const box0 = box(members.filter((m) => seen.has(m.id)).map((m) => m.rect));
  const near = (a, b) => Math.abs(a - b) <= 2;

  function layout(s) {
    const out = new Map();
    const size = (m) => {
      const vw = Math.max(m.minVw, Math.round(m.vw * s));
      return { width: vw + m.fixedW, height: Math.round(vw / m.ratio) + m.fixedH };
    };
    out.set(members[0].id, { x: 0, y: 0, ...size(members[0]) });
    for (const step of order) {
      const a0 = byId.get(step.from).rect;
      const b0 = byId.get(step.to).rect;
      const a = out.get(step.from);
      const mb = byId.get(step.to);
      const b = size(mb);
      if (step.side === 'right' || step.side === 'left') {
        if (near(a0.height, b0.height)) {
          // the same height before: exactly the same height after. Next to a window with a party
          // panel (a fixed width that doesn't scale) that is not what its own scaled size gives,
          // so its picture is sized to that height.
          if (Math.abs(b.height - a.height) > 2) b.width = Math.round((a.height - mb.fixedH) * mb.ratio) + mb.fixedW;
          b.height = a.height;
        }
        b.x = step.side === 'right' ? a.x + a.width : a.x - b.width;
        if (near(a0.y, b0.y)) b.y = a.y;
        else if (near(bottom(a0), bottom(b0))) b.y = a.y + a.height - b.height;
        else b.y = a.y + Math.round((b0.y - a0.y) * s);
      } else {
        if (near(a0.width, b0.width)) {
          if (Math.abs(b.width - a.width) > 2) b.height = Math.round((a.width - mb.fixedW) / mb.ratio) + mb.fixedH;
          b.width = a.width;
        }
        b.y = step.side === 'below' ? a.y + a.height : a.y - b.height;
        if (near(a0.x, b0.x)) b.x = a.x;
        else if (near(right(a0), right(b0))) b.x = a.x + a.width - b.width;
        else b.x = a.x + Math.round((b0.x - a0.x) * s);
      }
      out.set(step.to, b);
    }
    // place the group as one window being resized by `edge`
    const bx = box([...out.values()]);
    let dx;
    let dy;
    if (edge.includes('left')) dx = right(box0) - right(bx);
    else if (edge.includes('right')) dx = box0.x - bx.x;
    else dx = Math.round(box0.x + box0.width / 2 - (bx.x + bx.width / 2));
    if (edge.includes('top')) dy = bottom(box0) - bottom(bx);
    else if (edge.includes('bottom')) dy = box0.y - bx.y;
    else dy = Math.round(box0.y + box0.height / 2 - (bx.y + bx.height / 2));
    for (const r of out.values()) {
      r.x += dx;
      r.y += dy;
    }
    return out;
  }

  /** The coordinate of the dragged edge of the first member in a layout. */
  function edgeAt(rects) {
    const r = rects.get(members[0].id);
    if (edge.includes('left')) return r.x;
    if (edge.includes('right')) return right(r);
    return edge === 'top' ? r.y : bottom(r);
  }

  const sMin = Math.max(...members.filter((m) => seen.has(m.id)).map((m) => m.minVw / m.vw));
  function solve(target, sMax = 12) {
    let lo = sMin;
    let hi = sMax;
    const up = edgeAt(layout(hi)) > edgeAt(layout(lo)); // does the edge move this way as the group grows?
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      const at = edgeAt(layout(mid));
      if (at < target === up) lo = mid;
      else hi = mid;
    }
    // sizes are whole pixels, so the edge moves in steps: take the side that reaches the mouse
    return hi;
  }

  return { layout, solve, edgeAt, start: edgeAt(layout(1)), ids: [...seen] };
}

module.exports = { DIP, RELEASE, STIFF, touching, pull, catchGap, detent, settle, links, group, seams, groupScaler, OPPOSITE, EDGE_FACING };
