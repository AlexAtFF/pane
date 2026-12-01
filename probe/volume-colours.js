'use strict';
// Probe: the volume bar's colour at 100%..150% (white, yellow, orange, red), with screenshots.
const { sleep, log, waitFor, inOverlay, shot } = require('./lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.win.setContentSize(1600, 900);
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s');
    await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.time > 30, 45000);
    await sleep(800);
    for (const v of [0.7, 1, 1.15, 1.25, 1.35, 1.5]) {
      pw.player('setVolume', v);
      await sleep(700);
      pw.overlay.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(300 + v * 40), y: 300 });
      await sleep(300);
      const c = await inOverlay(pw, `JSON.stringify({ fill: getComputedStyle(document.querySelector('.vol-fill')).backgroundColor, thumb: getComputedStyle(document.querySelector('.vol-thumb')).backgroundColor, icon: getComputedStyle(document.querySelector('.volume > .btn')).color })`);
      log(`${Math.round(v * 100)}%`, JSON.parse(c));
      await inOverlay(pw, `document.body.classList.add('ui'); document.body.classList.remove('idle'); 0`); // show the bar for the picture
      await sleep(250);
      shot(pw, `vol-${Math.round(v * 100)}`);
    }
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
