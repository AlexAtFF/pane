'use strict';
// Probe: "always on top" belongs to the whole magnet group (magnets.syncPins).
// A and B sit side by side, C apart. Checks: pinning A puts B on top too and not C, and B's
// button shows it; C dragged onto the group (pretend mouse) is on top once dropped; C moved
// away goes back to normal; un-pinning from B (which only had it through A) takes it off
// everyone; with B pinned, A moved away loses it and B keeps it; closing the pinned window
// lets its neighbour go back to normal. Off-screen, silent.
const { sleep, log, inOverlay } = require('./lib');
const drag = require('../src/main/native-drag');
const magnets = require('../src/main/magnets');

module.exports = async ({ app, manager }) => {
  try {
    const [a, b, c] = [manager.activeWindow(), manager.create(null), manager.create(null)];
    await sleep(1800);
    const W = 1120;
    const H = 630;
    const X = -16000;
    const Y = -16000;
    const put = (pw, x, y) => drag.setPixelBounds(pw.win, { x, y, width: W, height: H });
    put(a, X, Y);
    put(b, X + W, Y);
    put(c, X + 2 * W + 400, Y + 2 * H + 400);
    const settle = async () => {
      await sleep(250);
      magnets.refreshSeams();
      await sleep(250);
    };
    const tops = () => ({ A: !a.destroyed && a.win.isAlwaysOnTop(), B: !b.destroyed && b.win.isAlwaysOnTop(), C: c.win.isAlwaysOnTop() });
    const is = (t, A, B, C) => t.A === A && t.B === B && t.C === C;
    await settle();
    log('start: nothing on top', is(tops(), false, false, false));

    a.togglePin();
    await sleep(300);
    log('pin A: A and B on top, C not', is(tops(), true, true, false), tops());
    log("B's button shows it", await inOverlay(b, `document.querySelector('[data-control="pin"]') ? (document.querySelector('[data-control="pin"]').dataset.tip || document.querySelector('[data-control="pin"]').getAttribute('aria-label') || document.querySelector('[data-control="pin"]').className) : 'no button'`));

    // ---- C dragged onto the group's right side with a pretend mouse ----
    const mouse = { x: 5000, y: 5000, down: true };
    magnets.test.cursor = () => ({ x: mouse.x, y: mouse.y });
    magnets.test.button = () => mouse.down;
    const c0 = drag.pixelRect(c.win);
    magnets.startDrag(c);
    const tx = mouse.x + (X + 2 * W - c0.x) + 6;
    const ty = mouse.y + (Y - c0.y) + 4;
    for (let i = 1; i <= 60; i++) {
      mouse.x = Math.round(5000 + ((tx - 5000) * i) / 60);
      mouse.y = Math.round(5000 + ((ty - 5000) * i) / 60);
      await sleep(14);
    }
    const during = tops().C;
    mouse.down = false;
    await sleep(900);
    const rc = drag.pixelRect(c.win);
    log('C dropped on the group', { seated: rc.x === X + 2 * W && rc.y === Y, onTopWhileDragged: during });
    log('C is on top with the group', is(tops(), true, true, true), tops());
    magnets.test.cursor = null;
    magnets.test.button = null;

    put(c, X + 2 * W + 400, Y + 2 * H + 400);
    await settle();
    log('C moved away: back to normal', is(tops(), true, true, false), tops());

    b.togglePin(); // B only had it through A: this takes the pin off the group
    await sleep(300);
    log('un-pin from B: nobody on top', is(tops(), false, false, false), { own: [a, b, c].map((w) => !!w.pinOwn) });

    b.togglePin();
    await sleep(300);
    log('pin B: A and B on top', is(tops(), true, true, false));
    put(a, X - W - 500, Y);
    await settle();
    log('A moved away: only B on top', is(tops(), false, true, false), tops());
    put(a, X, Y);
    await settle();
    log('A back: both on top', is(tops(), true, true, false));
    b.win.close();
    await sleep(700);
    magnets.refreshSeams();
    await sleep(200);
    log('after close', { a: a.destroyed, b: b.destroyed, c: c.destroyed });
    log('pinned window closed: A back to normal', !a.win.isAlwaysOnTop());
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
