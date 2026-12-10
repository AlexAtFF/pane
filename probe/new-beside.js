'use strict';
// Probe: a new window (the plus button, Ctrl+N) opens stuck to the right side of the window it
// was opened from (magnets.seatBeside). A pretend screen (magnets.test.area) around the
// off-screen windows. Checks: the second window is flush on A's right, same size, one group;
// another from A (its right is taken) goes to the right of that one; two opened at once don't
// land on each other; with no room left on the right it goes under A; with no room at all it
// opens the old way (not stuck); a new window beside a pinned one is on top too; magnets off:
// the old way.
const { sleep, log } = require('./lib');
const drag = require('../src/main/native-drag');
const magnets = require('../src/main/magnets');
const { commands } = require('../src/main/commands');
const config = require('../src/main/config');

module.exports = async ({ app, manager }) => {
  try {
    const a = manager.activeWindow();
    await sleep(1500);
    const W = 1120;
    const H = 630;
    const X = -16000;
    const Y = -16000;
    let area = { x: X, y: Y, width: 4 * W + 40, height: 2 * H + 40 };
    magnets.test.area = () => area;
    drag.setPixelBounds(a.win, { x: X, y: Y, width: W, height: H });
    await sleep(400);
    magnets.refreshSeams();
    const px = (pw) => drag.pixelRect(pw.win);
    const fresh = async (from, n = 1) => {
      const before = new Set(manager.windows);
      for (let i = 0; i < n; i++) commands['window:new'](from, {}, manager);
      await sleep(2600);
      magnets.refreshSeams();
      await sleep(200);
      return [...manager.windows].filter((w) => !before.has(w));
    };
    const at = (pw, x, y) => {
      const r = px(pw);
      return r.x === x && r.y === y && r.width === W && r.height === H;
    };

    const [b] = await fresh(a);
    log('new window: flush on the right, same size', at(b, X + W, Y), px(b));
    log('one group', magnets.groupOf(a).length === 2);
    a.togglePin();
    const [c] = await fresh(a);
    log('again from A: to the right of B', at(c, X + 2 * W, Y), px(c));
    log('beside a pinned group: on top too', c.win.isAlwaysOnTop());
    a.togglePin();
    area = { x: X, y: Y, width: 6 * W, height: 2 * H + 40 };
    const two = await fresh(a, 2);
    const xs = two.map((w) => px(w).x).sort((p, q) => p - q);
    log('two at once: side by side, not on each other', xs[0] === X + 3 * W && xs[1] === X + 4 * W, xs);
    for (const w of two) w.win.close();
    await sleep(500);

    area = { x: X, y: Y, width: 3 * W + 100, height: 2 * H + 40 };
    const [d] = await fresh(a);
    log('no room on the right: under A', at(d, X, Y + H), px(d));
    area = { x: X, y: Y, width: 3 * W + 100, height: H + 100 };
    d.win.close();
    await sleep(400);
    const [e] = await fresh(a);
    log('no room at all: opened the old way', { stuck: magnets.groupOf(e).length > 1, size: [px(e).width, px(e).height] });
    e.win.close();
    await sleep(400);

    area = { x: X, y: Y, width: 8 * W, height: 2 * H + 40 };
    config.set('windowMagnets', false);
    await sleep(400);
    const [f] = await fresh(a);
    log('magnets off: not placed beside', px(f).x !== X + 3 * W || px(f).y !== Y, px(f));
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
