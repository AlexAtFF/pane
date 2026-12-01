'use strict';
// Probe: nothing flashes up when the mouse leaves (the centre "bezel" queued while the hover
// controls were up used to play then: a stale pause icon / volume level).
const { sleep, log, waitFor, inOverlay } = require('./lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s');
    await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.time > 30, 45000);
    await sleep(800);
    const look = () => inOverlay(pw, `JSON.stringify({ ui: document.body.classList.contains('ui'), show: document.querySelector('#bezel').classList.contains('show'), opacity: +getComputedStyle(document.querySelector('#bezel')).opacity, display: getComputedStyle(document.querySelector('#bezel')).display })`).then(JSON.parse);
    // hover, then pause by clicking the video and scroll the volume, all while the UI is up
    pw.overlay.webContents.sendInputEvent({ type: 'mouseMove', x: 300, y: 200 });
    await sleep(300);
    pw.overlay.webContents.sendInputEvent({ type: 'mouseDown', x: 300, y: 200, button: 'left', clickCount: 1 });
    pw.overlay.webContents.sendInputEvent({ type: 'mouseUp', x: 300, y: 200, button: 'left', clickCount: 1 });
    await sleep(150);
    pw.overlay.webContents.sendInputEvent({ type: 'mouseWheel', x: 300, y: 200, deltaX: 0, deltaY: -120 });
    await sleep(400);
    log('while hovered', { paused: pw.state.paused }, await look());
    // the mouse leaves the window
    pw.overlay.webContents.sendInputEvent({ type: 'mouseLeave', x: -5, y: 200 });
    const seen = [];
    for (let i = 0; i < 12; i++) {
      await sleep(100);
      seen.push(await look());
    }
    log('after leaving (every 100 ms)', seen.map((s) => `${s.ui ? 'ui' : '--'} show=${s.show} op=${s.opacity.toFixed(2)}`).join(' | '));
    log('max bezel opacity after leaving', Math.max(...seen.map((s) => s.opacity)));
    // a keyboard pause with the mouse away still flashes (that is wanted)
    pw.overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    pw.overlay.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await sleep(150);
    log('key pause, mouse away', await look());
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
