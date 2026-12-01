'use strict';
// Probe: snapping one Pane window onto another while dragging. Feeds the 'will-move' events
// Windows sends during a drag (and 'moved' at the drop) and checks, in screen pixels:
// the dragged window's size never changes while it is dragged and snapped; it sits flush; the
// click + glow fire once when it catches; on the drop it takes the other window's size.
const { sleep, log, shot } = require('./lib');
const drag = require('../src/main/native-drag');

const fake = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

module.exports = async ({ app, manager }) => {
  try {
    const a = manager.activeWindow();
    const b = manager.create(null);
    await sleep(1500);
    a.win.setBounds({ x: -9000, y: -9000, width: 960, height: 540 });
    b.win.setBounds({ x: -7400, y: -8900, width: 640, height: 360 });
    await sleep(400);
    const magnets = [];
    for (const pw of [a, b]) {
      const real = pw.toOverlay.bind(pw);
      pw.toOverlay = (ch, d) => {
        if (ch === 'magnet') magnets.push({ win: pw === a ? 'A' : 'B', ...d });
        return real(ch, d);
      };
    }
    const A = drag.pixelRect(a.win);
    const B0 = drag.pixelRect(b.win);
    log('start (pixels)', { A, B: B0 });
    // drag B leftwards towards A's right edge, 30 small steps, ending 6 px (DIP) away, 7 px lower
    const ad = a.win.getBounds();
    const sizes = new Set();
    const start = b.win.getBounds();
    for (let i = 0; i <= 30; i++) {
      const cur = b.win.getBounds();
      const target = { ...cur, x: Math.round(start.x + ((ad.x + ad.width + 6) - start.x) * (i / 30)), y: Math.round(start.y + ((ad.y + 7) - start.y) * (i / 30)) };
      const e = fake();
      b.win.emit('will-move', e, target);
      if (!e.prevented) {
        // what Windows' own move does: move it, in pixels, size untouched
        const p = require('electron').screen.dipToScreenRect(b.win, target);
        drag.setPixelPosition(b.win, p.x, p.y);
      }
      await sleep(16);
    }
    sizes.add(`${drag.pixelRect(b.win).width}x${drag.pixelRect(b.win).height}`);
    // keep "holding" it there for a while: the size must not creep
    for (let i = 0; i < 40; i++) {
      const cur = b.win.getBounds();
      const e = fake();
      b.win.emit('will-move', e, { ...cur, x: ad.x + ad.width + 6, y: ad.y + 7 });
      const px = drag.pixelRect(b.win);
      sizes.add(`${px.width}x${px.height}`);
      await sleep(10);
    }
    const B1 = drag.pixelRect(b.win);
    log('while dragged + snapped', { before: `${B0.width}x${B0.height}`, sizesSeenWhileSnapped: [...sizes], flushX: B1.x === A.x + A.width, topsAligned: B1.y === A.y, magnetEvents: magnets });
    shot(b, 'snap-glow-B');
    shot(a, 'snap-glow-A');
    // drop
    const realLock = b.applyAspectLock.bind(b);
    b.applyAspectLock = () => {
      const before = drag.pixelRect(b.win);
      realLock();
      log('aspect lock at the end of the drop', { before, after: drag.pixelRect(b.win), contentA: a.win.getContentBounds(), contentB: b.win.getContentBounds() });
    };
    b.win.emit('moved');
    await sleep(500);
    const B2 = drag.pixelRect(b.win);
    log('after the drop', { A, B: B2, sameHeight: B2.height === A.height, sameWidth: B2.width === A.width, flushX: B2.x === A.x + A.width, topsAligned: B2.y === A.y, video: b.videoSize() });
    // ---- stuck: pulling it away like a magnet ----
    const pull = async (dx, steps = 10) => {
      const st = b.win.getBounds();
      const out = [];
      for (let i = 1; i <= steps; i++) {
        const e = fake();
        const target = { ...st, x: st.x + Math.round((dx * i) / steps) };
        b.win.emit('will-move', e, target);
        if (!e.prevented) {
          const px = require('electron').screen.dipToScreenRect(b.win, target);
          drag.setPixelPosition(b.win, px.x, px.y);
        }
        out.push(drag.pixelRect(b.win).x - B2.x);
        await sleep(12);
      }
      return out;
    };
    await sleep(500); // a new drag
    log('before pulling (DIPs)', { A: a.win.getBounds(), B: b.win.getBounds(), touching: require('../src/main/magnet').touching(b.win.getBounds(), a.win.getBounds(), 2) });
    const small = await pull(15);
    log('drag state', b.dragging);
    b.win.emit('moved');
    await sleep(500);
    const medium = await pull(60);
    const beforeLetGo = drag.pixelRect(b.win).x - B2.x;
    b.win.emit('moved');
    await sleep(400);
    const afterLetGo = drag.pixelRect(b.win).x - B2.x;
    await sleep(500);
    const big = await pull(160, 16);
    log('pulling a stuck window (pixels moved, per step)', { small15: small, medium60: medium, mediumLetGo: { beforeLetGo, afterLetGo }, big160: big });
    b.win.emit('moved');
    await sleep(400);

    // the sound loads and plays in the overlay
    log('sound', JSON.parse(await require('./lib').inOverlay(a, `new Promise((res) => { const a = new Audio('sounds/magnet-snap.wav'); a.addEventListener('canplaythrough', () => res(JSON.stringify({ ok: true, seconds: +a.duration.toFixed(2) })), { once: true }); a.addEventListener('error', () => res(JSON.stringify({ ok: false, error: a.error && a.error.code }))); a.load(); })`)));

    // dragging it away again: no snap, no size change
    const e = fake();
    const far = b.win.getBounds();
    b.win.emit('will-move', e, { ...far, x: far.x + 200 });
    if (!e.prevented) {
      const p = require('electron').screen.dipToScreenRect(b.win, { ...far, x: far.x + 200 });
      drag.setPixelPosition(b.win, p.x, p.y);
    }
    b.win.emit('moved');
    await sleep(400);
    const B3 = drag.pixelRect(b.win);
    log('dragged away', { prevented: e.prevented, sameSize: B3.width === B2.width && B3.height === B2.height });
    // the glow and click, caught mid-flash (console errors from the sound would show here)
    const errors = [];
    a.overlay.webContents.on('console-message', (_e, level, message) => level >= 2 && errors.push(message));
    a.toOverlay('magnet', { edge: 'right', sound: true });
    await sleep(150);
    shot(a, 'snap-seam-mid');
    await sleep(700);
    log('glow + click', { errors, seamAfter: await require('./lib').inOverlay(a, `getComputedStyle(document.querySelector('#snap-seam i')).opacity`) });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
