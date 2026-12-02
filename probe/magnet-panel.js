'use strict';
// Probe: a window with its watch party panel open has the PANEL as its right edge. A window
// snapped on there shows the snap on the panel's page (not at the video's edge, in the overlay),
// the click still plays (overlay), the group handle sits on the panel, and a seam along the
// bottom is split between the video and the panel. Pretend mouse; off-screen, silent.
const { sleep, log, inOverlay } = require('./lib');
const drag = require('../src/main/native-drag');
const magnets = require('../src/main/magnets');

module.exports = async ({ app, manager }) => {
  try {
    const a = manager.activeWindow();
    const b = manager.create(null);
    const c = manager.create(null);
    await sleep(1500);
    const W = 1120;
    const H = 630;
    const X = -16000;
    const Y = -16000;
    drag.setPixelBounds(a.win, { x: X, y: Y, width: W, height: H });
    drag.setPixelBounds(b.win, { x: X + 4000, y: Y + 40, width: W, height: H });
    drag.setPixelBounds(c.win, { x: X + 4000, y: Y + 2000, width: W, height: H });
    await sleep(300);
    manager.startParty(a, 'Host');
    await sleep(1200); // the panel has slid out
    const ra = drag.pixelRect(a.win);
    const inSide = (js) => a.sideView.webContents.executeJavaScript(js, true);
    const sent = [];
    for (const [name, fn] of [['overlay', 'toOverlay'], ['panel', 'toSide']]) {
      const real = a[fn].bind(a);
      a[fn] = (ch, data) => {
        if (/^magnet/.test(ch)) sent.push({ ...data, view: name, ch });
        return real(ch, data);
      };
    }
    const mouse = { x: 5000, y: 5000, down: false };
    magnets.test.cursor = () => ({ x: mouse.x, y: mouse.y });
    magnets.test.button = () => mouse.down;
    const glide = async (dx, dy, steps) => {
      const x0 = mouse.x;
      const y0 = mouse.y;
      for (let i = 1; i <= steps; i++) {
        mouse.x = Math.round(x0 + (dx * i) / steps);
        mouse.y = Math.round(y0 + (dy * i) / steps);
        await sleep(14);
      }
    };

    // ---- b onto a's right edge (the panel's) ----
    mouse.down = true;
    magnets.startDrag(b);
    const rb = drag.pixelRect(b.win);
    await glide(ra.x + ra.width + 6 - rb.x, ra.y + 5 - rb.y, 70);
    await sleep(120);
    const during = {
      panel: JSON.parse(await inSide(`JSON.stringify({ shown: document.querySelector('#snap-seam').classList.contains('show'), edge: document.querySelector('#snap-seam').dataset.edge || null, right: Math.round(window.innerWidth - document.querySelector('#snap-seam').getBoundingClientRect().right) })`)),
      overlayShown: await inOverlay(a, `document.querySelector('#snap-seam').classList.contains('show')`),
    };
    mouse.down = false;
    await sleep(900);
    const after = drag.pixelRect(b.win);
    log('snapped onto the panel side', { panelWidthPx: Math.round(a.shownPx * (ra.width / a.win.getBounds().width)), flush: after.x === ra.x + ra.width, during, messages: sent.filter((m) => m.ch === 'magnet').map((m) => ({ view: m.view, edge: m.edge, sound: m.sound, only: m.only })) });
    await sleep(400);
    log('group handle', {
      panel: JSON.parse(await inSide(`JSON.stringify([...document.querySelectorAll('.seam-handle')].map((h) => ({ edge: h.dataset.edge, right: Math.round(window.innerWidth - h.getBoundingClientRect().right), gripTakesMouse: getComputedStyle(h.firstChild).pointerEvents, stripTakesMouse: getComputedStyle(h).pointerEvents })))`)),
      overlay: JSON.parse(await inOverlay(a, `JSON.stringify([...document.querySelectorAll('.seam-handle')].map((h) => h.dataset.edge))`)),
    });

    // ---- pulling b off: the tension shows on the panel ----
    sent.length = 0;
    mouse.down = true;
    magnets.startDrag(b);
    await glide(160, 0, 40);
    await sleep(100);
    const line = JSON.parse(await inSide(`JSON.stringify([...document.querySelectorAll('.tension')].map((l) => ({ edge: l.dataset.edge, right: Math.round(window.innerWidth - l.getBoundingClientRect().right) })))`));
    mouse.down = false;
    await sleep(900);
    log('pull', { tensionOnPanel: line, tensionTo: [...new Set(sent.filter((m) => m.ch === 'magnet-tension').map((m) => m.view))], sprangBack: drag.pixelRect(b.win).x === ra.x + ra.width });

    // ---- c under a, as wide as the whole window: the bottom seam is split ----
    sent.length = 0;
    mouse.down = true;
    magnets.startDrag(c);
    const rc = drag.pixelRect(c.win);
    await glide(ra.x + 4 - rc.x, ra.y + ra.height + 6 - rc.y, 70);
    await sleep(150);
    mouse.down = false;
    await sleep(900);
    log('a seam along the bottom', sent.filter((m) => m.ch === 'magnet').map((m) => ({ view: m.view, edge: m.edge, from: m.from === undefined ? null : +m.from.toFixed(3), to: m.to === undefined ? null : +m.to.toFixed(3), sound: m.sound, only: m.only })), { c: drag.pixelRect(c.win), a: ra });
    magnets.test.cursor = null;
    magnets.test.button = null;
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
