'use strict';
// Probe: the updater end to end. Run from source pretending to be an older version, against a
// throwaway "installed" folder:
//   PANE_UPDATE_FROM=0.4.9 PANE_UPDATE_TARGET=<empty temp dir> PANE_PROBE=<abs path>/probe/update.js npx electron .
// It waits for the Update button, opens a video, clicks Update and lets Pane quit. swap.ps1 then
// fills the folder with the release and starts the new Pane.exe, which runs this probe again
// (app.isPackaged) and logs its version and the links it was started with.
const { sleep, log, waitFor, inOverlay, shot } = require('./lib');

module.exports = async ({ app, manager }) => {
  if (app.isPackaged) {
    await sleep(4000);
    log('relaunched', { version: app.getVersion(), exe: process.execPath, args: process.argv.slice(1), windows: [...manager.windows].map((w) => w.source && w.source.url) });
    app.quit();
    return;
  }
  try {
    const updater = require('../src/main/updater');
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    await waitFor(() => updater.view().status === 'available', 30000);
    await sleep(500);
    log('found', updater.view());
    const start = await inOverlay(pw, `JSON.stringify((() => { const b = document.querySelector('[data-control=update]'); const r = b.getBoundingClientRect(); return { hidden: b.hidden, text: b.textContent, tip: b.dataset.tip, x: Math.round(r.left), w: Math.round(r.width) }; })())`);
    log('button on start screen', JSON.parse(start));
    shot(pw, 'update-start');
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=40s');
    // (playback isn't needed for the swap; when the video does play, it is reopened afterwards)
    await waitFor(() => pw.state.ready && pw.state.time > 40, 30000).catch(() => {});
    await sleep(1000);
    log('video', { id: pw.state.id, time: Math.floor(pw.state.time || 0), work: updater.WORK });
    const seen = new Set();
    const t0 = Date.now();
    const poll = setInterval(async () => {
      const v = updater.view();
      const label = await inOverlay(pw, `document.querySelector('[data-control=update] .update-label').textContent`).catch(() => '?');
      const key = `${v.status} ${label}`;
      if (!seen.has(v.status) || /%$/.test(label) && Number(label.slice(0, -1)) % 25 === 0 && !seen.has(label)) {
        seen.add(v.status);
        seen.add(label);
        log('progress', ((Date.now() - t0) / 1000).toFixed(1) + 's', key);
        if (v.status === 'downloading' && !seen.has('shot')) {
          seen.add('shot');
          shot(pw, 'update-downloading');
        }
      }
    }, 250);
    app.on('before-quit', () => {
      clearInterval(poll);
      log('quitting for the swap after', ((Date.now() - t0) / 1000).toFixed(1) + 's', updater.view());
    });
    await inOverlay(pw, `document.querySelector('[data-control=update]').click()`);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
    app.quit();
  }
};
