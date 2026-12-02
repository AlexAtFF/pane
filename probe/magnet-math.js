'use strict';
// Plain node (no app): checks the magnet maths in src/main/magnet.js.
//   node probe/magnet-math.js
const m = require('../src/main/magnet');
let failed = 0;
const ok = (name, cond, detail) => {
  if (!cond) failed++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
};
const k = 1.75;

// ---- pull(): monotonic, starts flat, no window ever ahead of the mouse ----
{
  let prev = -1;
  let mono = true;
  let behind = true;
  const table = [];
  for (let o = 0; o <= 260; o += 1) {
    const p = m.pull(o, k);
    if (p.d < prev - 1e-9) mono = false;
    if (p.d > o + 1e-9) behind = false;
    prev = p.d;
    if (o % 40 === 0) table.push([o, +p.d.toFixed(1), +p.u.toFixed(2), p.released]);
  }
  ok('pull is monotonic', mono);
  ok('pull never puts the window ahead of the mouse', behind);
  ok('pull barely moves for the first 30 px', m.pull(30, k).d < 1, m.pull(30, k).d);
  const rel = m.DIP.PULL * k * m.RELEASE;
  ok('pull lets go at RELEASE', !m.pull(rel - 1, k).released && m.pull(rel + 1, k).released, { at: Math.round(rel) });
  console.log('     mouse -> window, tension, released:', JSON.stringify(table));
}

// ---- catchGap(): continuous where it should be, seats, lets go with hysteresis ----
{
  let maxJump = 0;
  let prev = m.catchGap(80, false, k).gap;
  let seatedAt = null;
  for (let g = 80; g >= 0; g -= 0.25) {
    const c = m.catchGap(g, false, k);
    if (c.seated && seatedAt === null) seatedAt = g;
    if (!c.seated) maxJump = Math.max(maxJump, Math.abs(prev - c.gap));
    prev = c.gap;
  }
  ok('approach is smooth until the seat', maxJump < 1.6, { maxStepFor0_25px: +maxJump.toFixed(2) });
  ok('seats at SEAT_IN', Math.abs(seatedAt - m.DIP.SEAT_IN * k) < 0.3, seatedAt);
  ok('a seated pair holds to SEAT_OUT', m.catchGap(m.DIP.SEAT_OUT * k - 1, true, k).seated && !m.catchGap(m.DIP.SEAT_OUT * k + 1, true, k).seated);
  ok('outside CATCH nothing pulls', m.catchGap(m.DIP.CATCH * k + 5, false, k).gap === m.DIP.CATCH * k + 5);
  ok('the gap closes faster than the mouse near the seat', (m.catchGap(26, false, k).gap - m.catchGap(24, false, k).gap) > 2);
}

// ---- settle(): a window dragged towards another seats flush and lines up ----
{
  const A = { id: 1, rect: { x: 0, y: 0, width: 1700, height: 956 } };
  const state = { x: null, y: null };
  let clicks = 0;
  let last = null;
  for (let gap = 120; gap >= 2; gap -= 2) {
    const mover = { x: 1700 + gap, y: 14, width: 1100, height: 640 };
    const r = m.settle([mover], [A], state, k);
    clicks += r.seated.length;
    last = { x: mover.x + r.dx, y: mover.y + r.dy };
  }
  ok('settle seats flush', last.x === 1700, last);
  ok('settle lines the tops up', last.y === 0, last);
  ok('settle clicks once', clicks === 1, clicks);
  // slide down along the neighbour: stays flush, lets go of the top
  const r2 = m.settle([{ x: 1705, y: 200, width: 1100, height: 640 }], [A], state, k);
  ok('sliding keeps it flush without another click', 1705 + r2.dx === 1700 && r2.seated.length === 0 && r2.dy === 0, r2);
  // pull away past SEAT_OUT: free again
  const r3 = m.settle([{ x: 1700 + 60, y: 200, width: 1100, height: 640 }], [A], state, k);
  ok('pulled past SEAT_OUT it is free', state.x === null && r3.dx > -25, { dx: +r3.dx.toFixed(1) });
}

// ---- groups, seams ----
{
  const items = [
    { id: 'a', rect: { x: 0, y: 0, width: 1000, height: 600 } },
    { id: 'b', rect: { x: 1000, y: 0, width: 1000, height: 600 } },
    { id: 'c', rect: { x: 1000, y: 600, width: 1000, height: 600 } },
    { id: 'd', rect: { x: 3000, y: 0, width: 800, height: 450 } },
  ];
  ok('group finds a, b, c', m.group('a', items, k).sort().join('') === 'abc', m.group('a', items, k));
  ok('d is alone', m.group('d', items, k).join('') === 'd');
  ok('seams of b', JSON.stringify(m.seams('b', items, k)) === JSON.stringify([{ id: 'a', edge: 'left', from: 0, to: 1 }, { id: 'c', edge: 'bottom', from: 0, to: 1 }]), m.seams('b', items, k));
}

// ---- groupScaler(): like one big window ----
{
  const mk = (id, x, y, w, h, fixedW = 2) => ({ id, rect: { x, y, width: w, height: h }, vw: w - fixedW, fixedW, fixedH: 2, ratio: (w - fixedW) / (h - 2), minVw: 240 });
  const members = [mk('b', 1002, 0, 1002, 565), mk('a', 0, 0, 1002, 565), mk('c', 1002, 565, 1002, 565)];
  const sc = m.groupScaler(members, 'right', k); // drag b's right edge
  const s = sc.solve(sc.start + 400);
  const out = sc.layout(s);
  const a = out.get('a');
  const b = out.get('b');
  const c = out.get('c');
  ok('dragged edge lands on the mouse', Math.abs(b.x + b.width - (2004 + 400)) <= 1, b.x + b.width);
  ok('group stays flush (a|b)', a.x + a.width === b.x && a.y === b.y && a.height === b.height, { a, b });
  ok('group stays flush (b over c)', b.y + b.height === c.y && b.x === c.x && b.width === c.width, { b, c });
  ok('the group\'s left edge did not move', a.x === 0, a.x);
  ok('grew evenly up and down', Math.abs((a.y + (c.y + c.height)) / 2 - 565) <= 1, { top: a.y, bottom: c.y + c.height });
  // a corner: the opposite corner of the GROUP stays put
  const sc2 = m.groupScaler(members, 'top-left', k); // b's top-left corner (its left edge is the seam with a)
  const out2 = sc2.layout(sc2.solve(sc2.start - 150));
  const box = [...out2.values()].reduce((q, r) => ({ r: Math.max(q.r, r.x + r.width), b: Math.max(q.b, r.y + r.height) }), { r: -1e9, b: -1e9 });
  ok('corner drag keeps the group\'s opposite corner', box.r === 2004 && box.b === 1130, box);
  // never smaller than the smallest video allows
  const tiny = sc.layout(sc.solve(sc.start - 5000));
  ok('stops at the minimum size', tiny.get('a').width === 242, tiny.get('a').width);
  // a member with a 300 px side panel keeps the panel's width
  const withPanel = [mk('b', 1002, 0, 1302, 565, 302), mk('a', 0, 0, 1002, 565)];
  const sc3 = m.groupScaler(withPanel, 'right', k);
  const out3 = sc3.layout(sc3.solve(sc3.start + 300));
  const pb = out3.get('b');
  const pa = out3.get('a');
  ok('a panel does not scale, the edge still follows the mouse', Math.abs(pb.x + pb.width - (2304 + 300)) <= 1 && pa.x + pa.width === pb.x && pa.height === pb.height, { pa, pb });
}

// ---- a seat is never made on top of another window ----
{
  const R = (x, y, w, h) => ({ x, y, width: w, height: h });
  const others = [{ id: 'a', rect: R(0, 0, 1000, 560) }, { id: 'b', rect: R(1000, 0, 1000, 560) }];
  // lying over a, right edge on b's left edge: that seat would be a's own spot
  const st = { x: null, y: null };
  const r1 = m.settle([R(3, 10, 1000, 560)], others, st, 1.75);
  ok('no seat on a taken spot', !st.x && !st.y && r1.dx === 0 && r1.dy === 0 && !r1.seated.length, { st, r1 });
  // just under a: seats below it
  const st2 = { x: null, y: null };
  const r2 = m.settle([R(6, 568, 1000, 560)], others, st2, 1.75);
  ok('under it: seats below', st2.y && st2.y.side === 'below' && r2.dy === -8, { st2, r2 });
  // the free corner of an L, a little into both neighbours: seats on both axes
  const L = [...others, { id: 'c', rect: R(0, 560, 1000, 560) }];
  const st3 = { x: null, y: null };
  const r3 = m.settle([R(990, 548, 1000, 560)], L, st3, 1.75);
  ok('the free corner seats on both sides', st3.x && st3.y && r3.dx === 10 && r3.dy === 12, { st3, r3 });
}

console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
