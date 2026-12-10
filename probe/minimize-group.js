'use strict';
// Probe: minimizing one window of a magnet group minimizes them all, and bringing one back
// brings them all back, to where they were (magnets.onMinimize / onRestore).
// A and B side by side with C under A; D apart; E+F and G+H are two more pairs.
// Checks: minimize B -> A, B, C down and nobody else; restore C (not the one that was
// minimized) -> all three back where they were; D minimized alone takes nobody; minimize E ->
// F down, restore E -> both back; magnets off: G goes down alone.
// Each check uses windows that have not been minimized before: an off-screen window only gets
// its invisible border the first time it is restored, so by the magnets' measure it is no
// longer flush with its neighbours afterwards (on a real screen the border is always there).
// For the same reason "a pinned group is on top again after a restore" can't be checked here;
// pin-group.js covers windows rejoining a pinned group. Off-screen, silent.
const { sleep, log } = require('./lib');
const drag = require('../src/main/native-drag');
const magnets = require('../src/main/magnets');
const config = require('../src/main/config');

module.exports = async ({ app, manager }) => {
  try {
    const all = { A: manager.activeWindow() };
    for (const k of ['B', 'C', 'D', 'E', 'F', 'G', 'H']) all[k] = manager.create(null);
    const { A: a, B: b, C: c, D: d, E: e, F: f, G: g, H: h } = all;
    await sleep(2600);
    const W = 1120;
    const H = 630;
    const X = -20000;
    const Y = -16000;
    const put = (pw, x, y) => drag.setPixelBounds(pw.win, { x, y, width: W, height: H });
    put(a, X, Y);
    put(b, X + W, Y);
    put(c, X, Y + H);
    put(d, X + 3 * W, Y);
    put(e, X + 5 * W, Y);
    put(f, X + 6 * W, Y);
    put(g, X + 8 * W, Y);
    put(h, X + 9 * W, Y);
    await sleep(300);
    magnets.refreshSeams();
    await sleep(300);
    log('groups', { ABC: magnets.groupOf(a).length, D: magnets.groupOf(d).length, EF: magnets.groupOf(e).length, GH: magnets.groupOf(g).length });
    const down = () => Object.keys(all).filter((k) => all[k].win.isMinimized()).join('');
    const rects = () => Object.fromEntries(Object.entries(all).map(([k, w]) => [k, JSON.stringify(w.win.getBounds())]));
    const before = rects();

    b.win.minimize();
    await sleep(900);
    log('minimize B: A, B, C down, nobody else', down() === 'ABC', down());
    c.win.restore();
    await sleep(900);
    const after = rects();
    log('restore C: all back', down() === '', down());
    log('in the same places', ['A', 'B', 'C'].every((k) => before[k] === after[k]));
    log('nothing left to bring back', [a, b, c].every((w) => !w.folded));

    d.win.minimize();
    await sleep(600);
    log('minimize D (alone): nobody else', down() === 'D', down());
    d.win.restore();
    await sleep(600);

    e.win.minimize();
    await sleep(900);
    log('minimize E: F down too', down() === 'EF', down());
    e.win.restore();
    await sleep(900);
    log('restore E: both back', down() === '' && ['E', 'F'].every((k) => before[k] === rects()[k]), down());

    config.set('windowMagnets', false);
    await sleep(500);
    g.win.minimize();
    await sleep(700);
    log('magnets off: only G goes down', down() === 'G', down());
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
