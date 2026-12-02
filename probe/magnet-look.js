'use strict';
// Probe: what the magnets look like in a window (src/overlay/magnet-fx.js): the group handles on
// the seams, the tension line while a stuck window is pulled, and the three snap animations
// (the impact one captured at several moments). Also reports errors from the overlay page and
// that the snap sound plays at the volume in the settings.
const { sleep, log, waitFor, inOverlay, shot } = require('./lib');
const config = require('../src/main/config');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    const errors = [];
    pw.overlay.webContents.on('console-message', (_e, level, message) => level >= 2 && errors.push(message));
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=95s');
    await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.time > 95, 45000);
    await sleep(1000);

    // ---- handles on a right-hand seam and on part of the bottom ----
    pw.toOverlay('magnet-seams', [{ edge: 'right', from: 0, to: 1 }, { edge: 'bottom', from: 0.1, to: 0.8 }]);
    await sleep(200);
    await inOverlay(pw, `document.body.classList.add('ui'); document.body.classList.remove('idle'); 0`);
    await sleep(300);
    log('handles', JSON.parse(await inOverlay(pw, `JSON.stringify([...document.querySelectorAll('.seam-handle')].map((h) => { const r = h.getBoundingClientRect(); return { edge: h.dataset.edge, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), cursor: getComputedStyle(h).cursor, grip: getComputedStyle(h.firstChild).opacity }; }))`)));
    shot(pw, 'look-handles');
    await sleep(300);
    // dragging a handle asks for a group drag
    const asked = [];
    const { commands } = require('../src/main/commands');
    const realGroup = commands['group:drag'];
    commands['group:drag'] = (w) => asked.push('group:drag');
    await inOverlay(pw, `(() => { const h = document.querySelector('.seam-handle[data-edge=right]'); const r = h.getBoundingClientRect(); const ev = (type, dx) => h.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: r.left + 10 + dx, clientY: r.top + 40, screenX: 500 + dx, screenY: 500, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 5 })); ev('pointerdown', 0); ev('pointermove', 2); ev('pointermove', 9); ev('pointerup', 9); return 0; })()`);
    await sleep(200);
    commands['group:drag'] = realGroup;
    log('dragging a handle', { asked, videoStillPlaying: !pw.state.paused });
    await inOverlay(pw, `document.body.classList.remove('ui'); 0`);

    // ---- tension ----
    pw.toOverlay('magnet-tension', { edge: 'right', from: 0, to: 1, t: 0.75 });
    await sleep(200);
    log('tension line', JSON.parse(await inOverlay(pw, `JSON.stringify((() => { const l = document.querySelector('.tension'); const r = l.getBoundingClientRect(); return { width: +r.width.toFixed(1), height: Math.round(r.height), colour: getComputedStyle(l).backgroundColor, opacity: getComputedStyle(l).opacity }; })())`)));
    shot(pw, 'look-tension');
    await sleep(250);
    pw.toOverlay('magnet-tension', { edge: 'right', from: 0, to: 1, t: 0, pop: true });
    await sleep(400);
    log('tension gone after the pop', await inOverlay(pw, `document.querySelectorAll('.tension').length`));

    // ---- animation 3 (impact), at four moments (the default is 2: the seam line) ----
    log('default animation', config.get().magnetAnimation);
    config.set('magnetAnimation', 3);
    await sleep(400);
    const playing = await inOverlay(pw, `(() => { window.__plays = []; const real = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { window.__plays.push(+this.volume.toFixed(2)); return real.call(this); }; return 0; })()`);
    void playing;
    for (const [ms, tag] of [[70, 'a'], [190, 'b'], [380, 'c'], [600, 'd']]) {
      pw.toOverlay('magnet', { edge: 'right', from: 0, to: 1, at: 0.5, sound: tag === 'a' });
      await sleep(ms);
      shot(pw, `look-impact-${tag}`);
      await sleep(1100);
    }
    log('impact', { canvasRemovedAfter: await inOverlay(pw, `!document.querySelector('#snap-fx')`), soundPlayedAtVolume: await inOverlay(pw, `window.__plays`) });
    // on the bottom edge, part of it
    pw.toOverlay('magnet', { edge: 'bottom', from: 0.1, to: 0.8, at: 0.45, sound: false });
    await sleep(150);
    shot(pw, 'look-impact-bottom');
    await sleep(1100);

    // ---- animations 1 and 2 are still there ----
    config.set('magnetAnimation', 2);
    await sleep(400);
    pw.toOverlay('magnet', { edge: 'left', from: 0, to: 1, at: 0.5, sound: false });
    await sleep(120);
    const two = await inOverlay(pw, `document.querySelector('#snap-seam').classList.contains('show') && !document.querySelector('#snap-fx')`);
    config.set('magnetAnimation', 1);
    await sleep(400);
    pw.toOverlay('magnet', { edge: 'left', from: 0, to: 1, at: 0.5, sound: false });
    await sleep(120);
    const one = await inOverlay(pw, `document.querySelector('#snap-glow').classList.contains('show') && +getComputedStyle(document.querySelector('#snap-glow')).opacity > 0.2`);
    config.set('magnetVolume', 0.4);
    await sleep(400);
    pw.toOverlay('magnet', { edge: 'left', from: 0, to: 1, at: 0.5, sound: true });
    await sleep(200);
    log('other animations and volume', { animation2: two, animation1: one, plays: await inOverlay(pw, `window.__plays`) });
    log('overlay errors', errors);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
