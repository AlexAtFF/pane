'use strict';
// Probe: the magnets between Pane windows, end to end, with a pretend mouse (magnets.test):
// catching (the pull-in curve, the click, the recoil of the window that was hit, taking its size
// on the drop), pulling a settled window off (the tension curve, springing back, letting go and
// catching up), sliding along a neighbour, dragging a group by its seam, resizing a group like
// one big window, and the seams each window is told about. Off-screen, silent.
const { sleep, log } = require('./lib');
const drag = require('../src/main/native-drag');
const magnets = require('../src/main/magnets');
const config = require('../src/main/config');

const fake = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

module.exports = async ({ app, manager }) => {
  try {
    const a = manager.activeWindow();
    const b = manager.create(null);
    const c = manager.create(null);
    await sleep(1600);
    a.win.setBounds({ x: -9000, y: -9000, width: 960, height: 540 });
    b.win.setBounds({ x: -7600, y: -8900, width: 640, height: 360 });
    c.win.setBounds({ x: -9000, y: -7000, width: 640, height: 360 });
    await sleep(500);
    const px = (pw) => drag.pixelRect(pw.win);
    const name = (pw) => (pw === a ? 'A' : pw === b ? 'B' : 'C');
    const sent = [];
    for (const pw of [a, b, c]) {
      const real = pw.toOverlay.bind(pw);
      pw.toOverlay = (ch, d) => {
        if (/^magnet/.test(ch)) sent.push({ ...(Array.isArray(d) ? { list: d } : d), win: name(pw), ch });
        return real(ch, d);
      };
    }
    const mouse = { x: 5000, y: 5000, down: false };
    magnets.test.cursor = () => ({ x: mouse.x, y: mouse.y });
    magnets.test.button = () => mouse.down;
    const k = require('electron').screen.getDisplayMatching(a.win.getBounds()).scaleFactor;
    const A = px(a);
    log('start', { scale: k, A, B: px(b), C: px(c) });

    /** Move the pretend mouse to (x, y) in small steps, sampling along the way. */
    const glide = async (x, y, steps, sample) => {
      const x0 = mouse.x;
      const y0 = mouse.y;
      for (let i = 1; i <= steps; i++) {
        mouse.x = Math.round(x0 + ((x - x0) * i) / steps);
        mouse.y = Math.round(y0 + ((y - y0) * i) / steps);
        await sleep(14);
        if (sample) sample(i);
      }
    };
    const events = (ch) => sent.filter((e) => e.ch === ch);

    // ---- 1. catching: drag B (free) until its left edge is on A's right edge ----
    sent.length = 0;
    mouse.down = true;
    magnets.startDrag(b);
    const b0 = px(b);
    const wantGap0 = b0.x - (A.x + A.width); // the gap when the drag starts
    const curve = [];
    // bring it to 4 px (mouse) from A's edge, 10 px lower than A's top
    const dx = -(wantGap0 - 4);
    const dy = A.y + 10 - b0.y;
    await glide(mouse.x + dx, mouse.y + dy, 90, (i) => {
      const asked = wantGap0 + (dx * i) / 90;
      if (asked < 80 && i % 3 === 0) curve.push([Math.round(asked), px(b).x - (px(a).x + px(a).width)]);
    });
    const recoilTrace = [];
    for (let i = 0; i < 12; i++) {
      recoilTrace.push(px(a).x - A.x);
      await sleep(16);
    }
    await sleep(400);
    log('1 catching: gap asked by the mouse -> gap it got', curve);
    log('1 seated', {
      state: magnets.state(),
      flush: px(b).x === px(a).x + px(a).width,
      topsInLine: px(b).y === px(a).y,
      clicks: events('magnet').map((e) => `${e.win}:${e.edge}${e.sound ? ':sound' : ''}`),
      recoilOfA: recoilTrace,
      aBack: px(a).x === A.x,
    });
    mouse.down = false;
    await sleep(700);
    log('1 dropped', {
      state: magnets.state(),
      sameSize: px(b).width === A.width && px(b).height === A.height,
      flush: px(b).x === A.x + A.width && px(b).y === A.y,
      seams: events('magnet-seams').slice(-2).map((e) => `${e.win}:${JSON.stringify(e.list)}`),
    });

    // ---- 2. settled: pull B a little, let go: it springs back ----
    sent.length = 0;
    const seat = px(b);
    mouse.down = true;
    magnets.startDrag(b);
    const pullCurve = [];
    const m0 = { ...mouse };
    await glide(m0.x + 170, m0.y, 34, (i) => i % 4 === 0 && pullCurve.push([mouse.x - m0.x, px(b).x - seat.x]));
    const phase = magnets.state() && magnets.state().phase;
    const tensions = events('magnet-tension').filter((e) => e.win === 'A').map((e) => e.t);
    mouse.down = false;
    await sleep(450);
    log('2 pull 170 px and let go', {
      phase,
      mouseToWindow: pullCurve,
      tensionShownOnA: [tensions[0], tensions[Math.floor(tensions.length / 2)], tensions[tensions.length - 1]],
      backOnSeat: px(b).x === seat.x && px(b).y === seat.y,
      tensionCleared: events('magnet-tension').slice(-1)[0].t === 0,
    });

    // ---- 3. pull it right off: it lets go and catches up with the mouse ----
    sent.length = 0;
    mouse.down = true;
    magnets.startDrag(b);
    const m1 = { ...mouse };
    const off = [];
    await glide(m1.x + 800, m1.y + 40, 80, (i) => i % 5 === 0 && off.push([mouse.x - m1.x, px(b).x - seat.x, magnets.state().phase]));
    await sleep(250);
    const st3 = magnets.state();
    log('3 pulled off', { mouseToWindow: off, state: st3, withTheMouse: px(b).x - seat.x === 800 && px(b).y - seat.y === 40, popped: events('magnet-tension').some((e) => e.pop) });
    mouse.down = false;
    await sleep(500);
    log('3 dropped free', { state: magnets.state(), sizeKept: px(b).width === seat.width, clicks: events('magnet').length });

    // ---- 4. put it back, then slide it along A: stays flush, no new click, lines up again on the drop ----
    mouse.down = true;
    magnets.startDrag(b);
    await glide(mouse.x - 796, mouse.y - 36, 70);
    await sleep(300);
    mouse.down = false;
    await sleep(700);
    const reseated = px(b).x === A.x + A.width && px(b).y === A.y;
    sent.length = 0;
    mouse.down = true;
    magnets.startDrag(b);
    await glide(mouse.x + 6, mouse.y + 640, 90);
    await sleep(250);
    const sliding = { state: magnets.state(), flush: px(b).x === A.x + A.width, movedDown: px(b).y - A.y, clicks: events('magnet').length };
    mouse.down = false;
    await sleep(700);
    log('4 slide along the seam', { reseated, sliding, afterDrop: { flush: px(b).x === A.x + A.width, topsInLine: px(b).y === A.y } });

    // ---- 4b. what the overlay asks for: the video drags the group, the grip on a seam pulls a window off ----
    {
      const { commands } = require('../src/main/commands');
      mouse.down = true;
      commands['window:drag'](b);
      const byVideo = magnets.state();
      mouse.down = false;
      await sleep(500);
      mouse.down = true;
      commands['group:drag'](b);
      const byGrip = magnets.state();
      const s0 = px(b);
      await glide(mouse.x + 300, mouse.y, 40); // well short of letting go
      await sleep(80);
      const gave = px(b).x - s0.x;
      mouse.down = false;
      await sleep(700);
      log('4b video drags the group, the grip pulls', { byVideo: byVideo && byVideo.kind, byGrip: byGrip && [byGrip.kind, byGrip.phase], windowGaveAfter300px: gave, sprangBack: px(b).x === s0.x });
    }

    // ---- 5. drag the group (A+B) by its seam, up against C ----
    sent.length = 0;
    const g0 = { A: px(a), B: px(b), C: px(c) };
    mouse.down = true;
    magnets.startGroupDrag(a);
    await glide(mouse.x + 400, mouse.y + 150, 30);
    await sleep(100);
    const rigid = { A: [px(a).x - g0.A.x, px(a).y - g0.A.y], B: [px(b).x - g0.B.x, px(b).y - g0.B.y], state: magnets.state() };
    // bring the group's bottom (A) down onto C's top: ask for 6 px short of touching, lefts 8 px apart
    const needY = g0.C.y - (px(a).y + px(a).height) - 6;
    const needX = g0.C.x + 8 - px(a).x;
    await glide(mouse.x + needX, mouse.y + needY, 60);
    await sleep(500);
    const onC = {
      touching: px(a).y + px(a).height === px(c).y,
      leftsInLine: px(a).x === px(c).x,
      stillTogether: px(b).x === px(a).x + px(a).width && px(b).y === px(a).y,
      clicks: events('magnet').map((e) => `${e.win}:${e.edge}`),
    };
    mouse.down = false;
    await sleep(500);
    log('5 group drag', { movedAsOne: rigid, ontoC: onC, state: magnets.state() });

    // ---- 6. resize the group like one big window: drag B's right edge out by 240 px ----
    const r0 = { A: px(a), B: px(b), C: px(c) };
    const bbox = (rs) => ({ left: Math.min(...rs.map((r) => r.x)), right: Math.max(...rs.map((r) => r.x + r.width)), top: Math.min(...rs.map((r) => r.y)), bottom: Math.max(...rs.map((r) => r.y + r.height)) });
    const box0 = bbox(Object.values(r0));
    const mr = { ...mouse };
    for (let i = 1; i <= 24; i++) {
      mouse.x = mr.x + i * 10;
      b.win.emit('will-resize', fake(), b.win.getBounds(), { edge: 'right' });
      await sleep(10);
    }
    b.win.emit('resized');
    await sleep(400);
    const r1 = { A: px(a), B: px(b), C: px(c) };
    const box1 = bbox(Object.values(r1));
    log('6 group resize by the right edge of B (+240 px)', {
      edgeFollowedMouse: r1.B.x + r1.B.width - (r0.B.x + r0.B.width),
      leftEdgeOfGroupKept: box1.left === box0.left,
      grewEvenlyUpAndDown: [box0.top - box1.top, box1.bottom - box0.bottom],
      flushAB: r1.B.x === r1.A.x + r1.A.width && r1.B.y === r1.A.y && r1.B.height === r1.A.height,
      flushAC: r1.C.y === r1.A.y + r1.A.height && r1.C.x === r1.A.x,
      sizes: { A: [r1.A.width, r1.A.height], B: [r1.B.width, r1.B.height], C: [r1.C.width, r1.C.height] },
      scale: +(r1.A.width / r0.A.width).toFixed(3),
      videoShape: { A: +(a.videoSize().width / a.videoSize().height).toFixed(3), C: +(c.videoSize().width / c.videoSize().height).toFixed(3) },
    });
    // and back in by a corner: the top-right corner of B, 200 px to the left
    const mc = { ...mouse };
    for (let i = 1; i <= 20; i++) {
      mouse.x = mc.x - i * 10;
      b.win.emit('will-resize', fake(), b.win.getBounds(), { edge: 'top-right' });
      await sleep(10);
    }
    b.win.emit('resized');
    await sleep(400);
    const box2 = bbox([px(a), px(b), px(c)]);
    log('6 group resize by the top-right corner of B (-200 px)', {
      bottomLeftOfGroupKept: box2.left === box1.left && box2.bottom === box1.bottom,
      flushAB: px(b).x === px(a).x + px(a).width && px(b).height === px(a).height,
      flushAC: px(c).y === px(a).y + px(a).height,
    });
    await sleep(300);
    log('seams each window was told', sent.filter((e) => e.ch === 'magnet-seams').slice(-3).map((e) => `${e.win}: ${JSON.stringify(e.list)}`));

    // ---- 6b. A opens its party panel: B, stuck to its right, makes room and stays flush ----
    const p0 = { A: px(a), B: px(b) };
    manager.startParty(a, 'Solo');
    await sleep(700);
    const p1 = { A: px(a), B: px(b) };
    a.toggleSide(false);
    await sleep(700);
    const p2 = { A: px(a), B: px(b) };
    if (a.party) a.party.end(null);
    log('6b party panel in a group', {
      aGrewBy: p1.A.width - p0.A.width,
      bMovedBy: p1.B.x - p0.B.x,
      flushWhileOpen: p1.B.x === p1.A.x + p1.A.width,
      backAfterClosing: p2.A.width === p0.A.width && p2.B.x === p0.B.x,
      detail: { A0: p0.A, A2: p2.A, B0x: p0.B.x, B2x: p2.B.x },
    });
    await sleep(400);

    // ---- 7. magnets switched off: a resize is the window's own again, and the handles go ----
    sent.length = 0;
    config.set('windowMagnets', false);
    await sleep(500);
    const e7 = fake();
    const handled = magnets.onWillResize(b, e7, 'right');
    log('7 magnets off', { groupResize: handled, seamsNow: sent.filter((e) => e.ch === 'magnet-seams').map((e) => `${e.win}: ${JSON.stringify(e.list)}`) });
    config.set('windowMagnets', true);
    await sleep(300);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
