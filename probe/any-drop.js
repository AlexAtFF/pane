'use strict';
// Probe: dropping videos on a window (src/overlay/app.js "drag and drop", preload pathOf).
// The drops are made through Chromium's own drag input (the debugger's Input.dispatchDragEvent),
// which carries real file paths like a drag from Explorer does; a drag by a real mouse out of
// Explorer or a browser is the one thing this can't do.
//   PANE_ANY_DIR  the folder of test files (see any-file.js)
// Checks: "Drop to play" shows while a drag is over the window and goes when it leaves; two
// files dropped on the start screen: the first plays, the second is queued; a link dropped
// plays; Shift = queue it; Ctrl = a new window; something that isn't a video says so; a path
// typed into the link box plays. Screenshots: the drop hint, the start screen, the history page.
const path = require('path');
const { sleep, log, waitFor, shot } = require('./lib');

const DIR = process.env.PANE_ANY_DIR;

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    const owc = pw.overlay.webContents;
    await sleep(1200);
    const ui = (js) => owc.executeJavaScript(js, true).catch((e) => `ERR ${e.message}`);
    const toasts = [];
    const real = pw.toOverlay.bind(pw);
    pw.toOverlay = (ch, data) => {
      if (ch === 'toast') toasts.push(data.text);
      return real(ch, data);
    };
    shot(pw, 'drop-0-start');
    log('bridge', { pathOf: await ui('typeof pane.pathOf'), placeholder: await ui('document.getElementById("link").placeholder') });

    owc.debugger.attach('1.3');
    const size = pw.videoSize();
    const at = { x: Math.round(size.width / 2), y: Math.round(size.height / 2) };
    const drag = (type, data, modifiers = 0) => owc.debugger.sendCommand('Input.dispatchDragEvent', { type, ...at, data, modifiers });
    const files = (...names) => ({ items: [], files: names.map((n) => path.join(DIR, n)), dragOperationsMask: 1 });
    const link = (url) => ({ items: [{ mimeType: 'text/uri-list', data: url }], dragOperationsMask: 1 });
    async function drop(data, modifiers = 0) {
      await drag('dragEnter', data, modifiers);
      await drag('dragOver', data, modifiers);
      await sleep(250);
      const hint = await ui('document.body.classList.contains("dropping")');
      await drag('drop', data, modifiers);
      await sleep(300);
      return hint;
    }

    // ---- the hint shows while dragging over, and goes when the drag leaves ----
    await drag('dragEnter', files('t.mp4'));
    await drag('dragOver', files('t.mp4'));
    await sleep(400);
    shot(pw, 'drop-1-hint');
    const shown = await ui('document.body.classList.contains("dropping")');
    await owc.debugger.sendCommand('Input.dispatchDragEvent', { type: 'dragCancel', x: -5, y: -5, data: files('t.mp4') });
    await sleep(1900);
    log('hint', { shown, goneAfterLeave: !(await ui('document.body.classList.contains("dropping")')) });

    // ---- two files on the start screen ----
    const hint = await drop(files('t.mkv', 't.avi'));
    await waitFor(() => pw.state.ready, 20000, 100);
    log('two files', { hint, playing: pw.source && path.basename(pw.source.link), ready: !!pw.state.ready, queued: pw.queueState().map((q) => q.title) });

    // ---- Shift: queue it; Ctrl: a new window ----
    await drop(files('t.webm'), 8);
    await sleep(400);
    log('shift drop', { stillPlaying: pw.source && path.basename(pw.source.link), queued: pw.queue.map((q) => path.basename(q.source.link)) });
    const before = manager.windows.size;
    await drop(files('t.mov'), 2);
    await sleep(1500);
    const others = [...manager.windows].filter((w) => w !== pw);
    log('ctrl drop', { windows: `${before} -> ${manager.windows.size}`, newPlays: others.map((w) => w.source && path.basename(w.source.link)) });
    others.forEach((w) => w.win.close());

    // ---- a link (as a browser gives it), and something that is not a video ----
    await drop(link('https://x.com/NASA/status/2042442315071979549\r\n'));
    await sleep(600);
    log('link drop', { provider: pw.source && pw.source.provider, url: pw.source && pw.source.url });
    toasts.length = 0;
    await drop(files('notes.txt'));
    await sleep(500);
    log('not a video', { toast: toasts, stillOn: pw.source && pw.source.provider });

    // ---- a path typed (pasted) into the link box ----
    const { commands } = require('../src/main/commands');
    commands.open(pw, { input: `"${path.join(DIR, 't.wmv')}"` }, manager);
    await waitFor(() => pw.state.ready && pw.source.provider === 'file', 20000, 100);
    log('typed path', { playing: pw.source && path.basename(pw.source.link), ready: !!pw.state.ready });
    await sleep(3200); // long enough for a history frame
    owc.debugger.detach();
    pw.toOverlay('ui', { action: 'history' });
    await sleep(1800);
    shot(pw, 'drop-2-history');
    await sleep(600);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
