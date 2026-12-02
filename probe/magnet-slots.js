'use strict';
// Probe: spots in a magnet group are exclusive, and the snap sound plays once per landing.
// Three windows in an L (top-left, top-right, bottom-left); a fourth is dragged into the free
// bottom-right slot (it touches all three: one click, not one per neighbour); a fifth is dragged
// across the group (allowed: windows may lie over each other) and dropped on a taken spot (no
// seat there, so it stays exactly as dropped), then dropped just under the group (snaps in).
// Pretend mouse (magnets.test); off-screen, silent.
const { sleep, log } = require('./lib');
const drag = require('../src/main/native-drag');
const magnets = require('../src/main/magnets');

module.exports = async ({ app, manager }) => {
  try {
    const [a, b, c, d, e] = [manager.activeWindow(), manager.create(null), manager.create(null), manager.create(null), manager.create(null)];
    await sleep(1800);
    const W = 1120;
    const H = 630;
    const X = -16000;
    const Y = -16000;
    drag.setPixelBounds(a.win, { x: X, y: Y, width: W, height: H });
    drag.setPixelBounds(b.win, { x: X + W, y: Y, width: W, height: H });
    drag.setPixelBounds(c.win, { x: X, y: Y + H, width: W, height: H });
    drag.setPixelBounds(d.win, { x: X + 2 * W + 300, y: Y + 2 * H + 300, width: W, height: H });
    drag.setPixelBounds(e.win, { x: X + 2 * W + 300, y: Y - 900, width: W, height: H });
    await sleep(600);
    const px = (pw) => drag.pixelRect(pw.win);
    const names = new Map([[a, 'A'], [b, 'B'], [c, 'C'], [d, 'D'], [e, 'E']]);
    const sent = [];
    for (const pw of names.keys()) {
      const real = pw.toOverlay.bind(pw);
      pw.toOverlay = (ch, data) => {
        if (ch === 'magnet') sent.push({ win: names.get(pw), sound: !!data.sound, edge: data.edge });
        return real(ch, data);
      };
    }
    const overlap = (p, q) => Math.min(p.x + p.width, q.x + q.width) - Math.max(p.x, q.x) > 1 && Math.min(p.y + p.height, q.y + q.height) - Math.max(p.y, q.y) > 1;
    const mouse = { x: 5000, y: 5000, down: false };
    magnets.test.cursor = () => ({ x: mouse.x, y: mouse.y });
    magnets.test.button = () => mouse.down;
    const glide = async (tx, ty, steps, each) => {
      const x0 = mouse.x;
      const y0 = mouse.y;
      for (let i = 1; i <= steps; i++) {
        mouse.x = Math.round(x0 + ((tx - x0) * i) / steps);
        mouse.y = Math.round(y0 + ((ty - y0) * i) / steps);
        await sleep(14);
        if (each) each(i);
      }
    };

    // ---- D into the free slot, wobbling a little on the way in ----
    mouse.down = true;
    magnets.startDrag(d);
    const d0 = px(d);
    const slot = { x: X + W, y: Y + H };
    await glide(mouse.x + (slot.x - d0.x) + 60, mouse.y + (slot.y - d0.y) + 50, 60);
    await glide(mouse.x - 70, mouse.y - 55, 30); // into the slot, a little past it
    await glide(mouse.x + 15, mouse.y + 10, 10); // and back a touch: still one landing
    await glide(mouse.x - 8, mouse.y - 12, 10);
    mouse.down = false;
    await sleep(900);
    const dr = px(d);
    log('D into the slot', { at: [dr.x - slot.x, dr.y - slot.y], clicks: sent.filter((s) => s.sound).length, seamLines: sent.length, overlaps: [a, b, c].filter((o) => overlap(dr, px(o))).map((o) => names.get(o)) });

    // ---- E dragged over the group (allowed) and dropped lying on A's spot: it stays as dropped ----
    sent.length = 0;
    mouse.down = true;
    magnets.startDrag(e);
    const e0 = px(e);
    let over = 0;
    const check = () => {
      const er = px(e);
      if ([a, b, c, d].some((o) => overlap(er, px(o)))) over += 1;
    };
    await glide(mouse.x + (X + 900 - e0.x), mouse.y + (Y + 500 - e0.y), 100, check); // across the middle
    await glide(mouse.x - 897, mouse.y - 492, 60, check); // onto A's spot, 3 px right and 8 px down of it
    await sleep(200);
    const held = px(e);
    mouse.down = false;
    await sleep(900);
    const er = px(e);
    log('E dropped on a taken spot', { stepsOverTheGroup: over, whereHeld: [held.x - X, held.y - Y], afterDrop: [er.x - X, er.y - Y], stayedAsDropped: er.x === held.x && er.y === held.y, sizeKept: er.width === e0.width && er.height === e0.height, clicks: sent.filter((s) => s.sound).length, seamLines: sent.length });

    // ---- E from there to just under C: seats, and the drop snaps it in under C ----
    sent.length = 0;
    mouse.down = true;
    magnets.startDrag(e);
    const e1 = px(e);
    await glide(mouse.x + (X + 9 - e1.x), mouse.y + (Y + 2 * H + 7 - e1.y), 90);
    await sleep(200);
    mouse.down = false;
    await sleep(900);
    const e2 = px(e);
    log('E dropped under C', { at: [e2.x - X, e2.y - (Y + 2 * H)], clicks: sent.filter((s) => s.sound).length, overlaps: [a, b, c, d].filter((o) => overlap(e2, px(o))).map((o) => names.get(o)), groupUnmoved: [a, b, c].every((o, i) => px(o).x === X + (i === 1 ? W : 0) && px(o).y === Y + (i === 2 ? H : 0)) });
    magnets.test.cursor = null;
    magnets.test.button = null;
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
