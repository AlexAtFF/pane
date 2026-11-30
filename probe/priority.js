'use strict';
// Probe: pinning a window raises every Pane process (CPU priority, and the GPU process's
// graphics priority), processes started later are raised too, and unpinning puts it all back.
// CPU numbers are Node's: 0 normal, -7 above normal, -14 high. GPU: 2 normal, 3 above, 4 high.
const path = require('path');
const { sleep, log, waitFor } = require('./lib');

module.exports = async ({ app, manager }) => {
  try {
    const priority = require(path.join(app.getAppPath(), 'src', 'main', 'priority.js'));
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    await sleep(1200);
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.time > 1, 40000);
    const brief = () => priority.report().map((p) => `${p.type}:${p.cpu}${p.gpu === undefined ? '' : `/gpu${p.gpu}`}`).join(' ');

    const start = priority.report();
    log('not pinned', brief());

    pw.togglePin();
    await sleep(800);
    const pinned = priority.report();
    log('pinned', brief(), { boosted: priority.boosted() });

    // A second window starts new processes; they should be picked up within a few seconds.
    const other = manager.create('https://www.youtube.com/watch?v=aqz-KE-bpKQ', { near: pw });
    other.audio.muted = true;
    await sleep(7000);
    const later = priority.report();
    log('pinned, second window opened', brief());

    pw.togglePin();
    await sleep(800);
    const end = priority.report();
    log('unpinned', brief(), { boosted: priority.boosted() });

    const gpu = (list) => (list.find((p) => p.type === 'GPU') || {}).gpu;
    log('priority summary', {
      allRaisedWhenPinned: pinned.every((p) => p.cpu <= -14),
      gpuClass: { before: gpu(start), pinned: gpu(pinned), after: gpu(end) },
      newProcessesRaised: later.length > pinned.length && later.every((p) => p.cpu <= -14),
      backToNormal: end.every((p) => p.cpu > -14) && gpu(end) === gpu(start),
      stillPlaying: !pw.state.paused && !pw.state.buffering,
    });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
