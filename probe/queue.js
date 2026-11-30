'use strict';
// Probe: speed slider and the per-window queue.
//   - any speed 0.25x-3x (1.05x in particular) sticks on YouTube, and carries over to the next video
//   - Shift+Enter in the link box queues; pane://queue adds to the playing window without focusing it
//   - when a video ends, the next queued one plays; Next and removing work; titles arrive
const path = require('path');
const { sleep, log, waitFor, hover, inOverlay, inPage, key, shot } = require('./lib');

const A = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'; // Big Buck Bunny
const B = 'https://www.youtube.com/watch?v=YE7VzlLtp-4'; // Big Buck Bunny (Blender's own)
const C = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'; // "Me at the zoo", 19 s

const overlayState = `JSON.stringify({
  speedShown: !!document.querySelector('[data-control="speed"]') && !document.querySelector('[data-control="speed"]').hidden,
  speedText: (document.querySelector('.speed-value') || {}).textContent,
  queueShown: !document.querySelector('[data-control="queue"]').hidden,
  queueCount: document.querySelector('[data-control="queue"]').dataset.count,
  nextShown: !document.querySelector('[data-control="next"]').hidden,
  row: (() => { const r = document.querySelector('#bottom .row'); return r ? r.scrollWidth <= r.clientWidth + 1 : null; })(),
  vol: Math.round(document.querySelector('.vol-slider').getBoundingClientRect().width),
})`;

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    await sleep(1200);
    pw.load(A);
    await waitFor(() => pw.state.ready && !pw.state.paused && !(pw.state.ad && pw.state.ad.showing) && pw.state.time > 1, 40000);
    await hover(pw, true);
    await sleep(500);
    log('playing', JSON.parse(await inOverlay(pw, overlayState)));

    // ---- speed ----
    const rates = {};
    for (const r of [1.05, 0.25, 2.5, 3, 1.35]) {
      pw.player('setRate', r);
      await sleep(1800);
      rates[r] = { reported: pw.state.rate, element: await inPage(pw, `document.querySelector('#movie_player video').playbackRate`) };
    }
    log('rates', rates);
    // the slider itself: drag to ~1.05
    const drag = await inOverlay(
      pw,
      `(() => { const s = document.querySelector('.speed-slider'); const r = s.getBoundingClientRect();
        const f = (1.05 - 0.25) / 2.75; const x = r.left + f * r.width, y = r.top + r.height / 2;
        const ev = (t) => s.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1 }));
        try { s.setPointerCapture = () => {}; } catch (e) {}
        ev('pointerdown'); ev('pointerup'); return document.querySelector('.speed-value').textContent; })()`,
    );
    await sleep(1500);
    log('slider click near 1.05', { label: drag, reported: pw.state.rate });
    shot(pw, 'q-1-speed');

    // ---- queue: Shift+Enter in the link box ----
    pw.toOverlay('ui', { action: 'palette' });
    await sleep(400);
    await inOverlay(pw, `(() => { const i = document.querySelector('#link'); i.value = ${JSON.stringify(C)}; i.dispatchEvent(new Event('input')); 0 })()`);
    pw.overlay.webContents.focus();
    key(pw, 'Return', ['shift']);
    await sleep(800);
    log('after Shift+Enter', { playing: pw.state.id, queue: pw.queueState().map((q) => q.title) });

    // ---- queue: pane:// from the browser extension, without focus ----
    app.emit('second-instance', {}, ['Pane.exe', `pane://queue?url=${encodeURIComponent(B)}`]);
    await sleep(2500); // the title lookup
    log('after pane://queue', { windows: manager.windows.size, playing: pw.state.id, queue: pw.queueState() });
    await hover(pw, true);
    await sleep(300);
    log('controls with a queue', JSON.parse(await inOverlay(pw, overlayState)));
    await inOverlay(pw, `document.querySelector('[data-control="queue"]').click(); 0`);
    await sleep(400);
    log('queue popover', await inOverlay(pw, `JSON.stringify([...document.querySelectorAll('.queue-row')].map((r) => r.textContent))`));
    shot(pw, 'q-2-popover');
    await inOverlay(pw, `document.querySelector('[data-control="queue"]').click(); 0`);

    // ---- Next ----
    const before = pw.state.id;
    await inOverlay(pw, `document.querySelector('[data-control="next"]').click(); 0`);
    await waitFor(() => pw.state.ready && pw.state.id && pw.state.id !== before && !(pw.state.ad && pw.state.ad.showing) && pw.state.time > 0.5, 40000);
    await sleep(2500);
    log('after Next', { playing: pw.state.id, rate: pw.state.rate, element: await inPage(pw, `document.querySelector('#movie_player video').playbackRate`), queue: pw.queueState().map((q) => q.title) });

    // ---- end of video -> next ----
    const d = pw.state.duration;
    pw.player('seek', Math.max(0, d - 3));
    const advanced = await waitFor(() => pw.state.id === 'YE7VzlLtp-4' && pw.state.ready && pw.state.time > 0.5, 60000);
    log('after the video ended', { advanced, playing: pw.state.id, queue: pw.queueState().length });

    // ---- remove ----
    pw.enqueue(A);
    pw.enqueue(C);
    await sleep(300);
    pw.dequeue(0);
    log('remove first of two', pw.queueState().map((q) => q.title));
    await sleep(300);
    log('controls at 700 wide', await (async () => { pw.win.setContentSize(700, 394); await sleep(500); await hover(pw, true); return JSON.parse(await inOverlay(pw, overlayState)); })());
    log('controls at 1280 wide', await (async () => { pw.win.setContentSize(1280, 720); await sleep(500); await hover(pw, true); return JSON.parse(await inOverlay(pw, overlayState)); })());
    shot(pw, 'q-3-bar');
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
