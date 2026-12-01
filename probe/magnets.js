'use strict';
// Probe: window magnets (src/main/magnet.js). Two windows; feeds each the 'will-move' /
// 'will-resize' events Windows sends during a drag and checks where they end up.
const { sleep, log } = require('./lib');

const fake = () => ({ prevented: false, preventDefault() { this.prevented = true; } });

module.exports = async ({ app, manager }) => {
  try {
    const a = manager.activeWindow();
    const b = manager.create(null);
    await sleep(1500);
    a.win.setBounds({ x: -9000, y: -9000, width: 960, height: 540 });
    b.win.setBounds({ x: -7000, y: -9000, width: 640, height: 360 });
    await sleep(300);
    const A = () => a.win.getBounds();
    const B = () => b.win.getBounds();
    const move = (pw, to) => {
      const e = fake();
      pw.win.emit('will-move', e, { ...pw.win.getBounds(), ...to });
      if (!e.prevented) pw.win.setBounds({ ...pw.win.getBounds(), ...to }); // what Windows would do
    };
    const resize = (pw, edge, to) => {
      const e = fake();
      pw.win.emit('will-resize', e, { ...pw.win.getBounds(), ...to }, { edge });
    };
    const ar = A();
    log('A', ar, 'B start', B());

    // 1. drag B so its left edge is 11 px right of A and its top 9 px lower: it snaps flush, tops aligned
    move(b, { x: ar.x + ar.width + 11, y: ar.y + 9 });
    await sleep(200);
    log('1 snapped beside', B(), { touching: B().x === ar.x + ar.width, topsAligned: B().y === ar.y });

    // 2. far away: no pull
    move(b, { x: ar.x + ar.width + 60, y: ar.y + 9 });
    await sleep(200);
    log('2 free', B(), { free: B().x === ar.x + ar.width + 60 });

    // 3. back beside A, then resize B from its bottom-right corner to nearly A's height: same size as A
    move(b, { x: ar.x + ar.width + 5, y: ar.y });
    await sleep(200);
    const b0 = B();
    resize(b, 'bottom-right', { width: b0.width + 300, height: b0.height + 165 });
    await sleep(200);
    log('3 resized near A', B(), { sameHeight: B().height === ar.height, stuck: B().x === ar.x + ar.width, top: B().y === ar.y });
    b.win.emit('resized');

    // 4. resize B from the bottom edge (centre-anchored normally): the side touching A stays put
    resize(b, 'bottom', { height: B().height - 120 });
    await sleep(200);
    log('4 shrink from bottom', B(), { stuckLeft: B().x === ar.x + ar.width });
    b.win.emit('resized');

    // 5. stacked: drag B under A, 12 px gap, nearly left-aligned: snaps under, lefts aligned
    move(b, { x: ar.x + 10, y: ar.y + ar.height + 12 });
    await sleep(200);
    log('5 snapped below', B(), { touching: B().y === ar.y + ar.height, leftsAligned: B().x === ar.x });

    // 6. magnets off
    require('../src/main/config').set('windowMagnets', false);
    await sleep(300);
    move(b, { x: ar.x + ar.width + 9, y: ar.y + 30 });
    await sleep(200);
    log('6 off', B(), { free: B().x === ar.x + ar.width + 9 });
    require('../src/main/config').set('windowMagnets', true);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
