'use strict';
// Probe: volume above 100% (Web Audio gain in the page, agent-core.js) and the longer volume
// bar with its 100% mark; then the drawing mouse controls (wheel = size, right-click = eraser,
// middle-click = start/stop) in a party with nobody else in it.
const { sleep, log, waitFor, inOverlay, inPage, shot } = require('./lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.win.setContentSize(1600, 900);
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s');
    await waitFor(() => pw.state.ready && !pw.state.paused && !(pw.state.ad && pw.state.ad.showing) && pw.state.time > 30, 45000);
    await sleep(1000);
    const page = () => inPage(pw, `JSON.stringify({ el: +document.querySelector('#movie_player video').volume.toFixed(2), yt: document.querySelector('#movie_player').getVolume() })`).then(JSON.parse);
    const ui = () => inOverlay(pw, `JSON.stringify((() => { const r = document.querySelector('.volume'); const s = document.querySelector('.vol-slider').getBoundingClientRect(); return { vol: r.style.getPropertyValue('--vol'), over: r.style.getPropertyValue('--over'), isOver: r.classList.contains('is-over'), width: Math.round(s.width), thumb: getComputedStyle(document.querySelector('.vol-thumb')).backgroundColor }; })())`).then(JSON.parse);
    // Watch the page's Web Audio: keep the gain node the agent makes, and measure the loudness of
    // what comes out of it (the process's speakers are off in probes, but the graph still runs).
    await inPage(pw, `(() => {
      const make = AudioContext.prototype.createGain;
      AudioContext.prototype.createGain = function () { const g = make.call(this); window.__probeGain = g; window.__probeCtx = this;
        const a = this.createAnalyser(); a.fftSize = 2048; g.connect(a); window.__probeAnalyser = a; return g; };
      return 0;
    })()`);
    const level = () => inPage(pw, `(() => { const a = window.__probeAnalyser; if (!a) return null; const d = new Float32Array(a.fftSize); let peak = 0; for (let k = 0; k < 10; k++) {} a.getFloatTimeDomainData(d); for (const x of d) peak = Math.max(peak, Math.abs(x)); return JSON.stringify({ gain: +window.__probeGain.gain.value.toFixed(2), ctx: window.__probeCtx.state, peak: +peak.toFixed(3) }); })()`).then((r) => (r ? JSON.parse(r) : null));
    pw.player('setVolume', 0.8);
    await sleep(800);
    log('80%', { state: pw.state.volume, page: await page(), ui: await ui() });
    pw.player('setVolume', 1.3);
    await sleep(1000);
    log('130%', { state: pw.state.volume, page: await page(), ui: await ui(), audio: await level() });
    pw.toOverlay('ui', { action: 'none' });
    pw.overlay.webContents.sendInputEvent({ type: 'mouseMove', x: 300, y: 300 });
    await sleep(400);
    shot(pw, 'volume-130');
    pw.player('setVolume', 1.5);
    await sleep(900);
    log('150%', { state: pw.state.volume, ui: await ui() });
    shot(pw, 'volume-150');
    pw.player('setVolume', 0.6);
    await sleep(900);
    log('back to 60%', { state: pw.state.volume, page: await page(), ui: await ui(), audio: await level() });
    // the slider: dragging to the far right gives 150%
    const dragTo = (f) => inOverlay(pw, `(() => { const sl = document.querySelector('.vol-slider'); const r = sl.getBoundingClientRect(); const x = r.left + r.width * ${f};
      for (const type of ['pointerdown', 'pointermove', 'pointerup']) sl.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: r.top + r.height / 2, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 7 }));
      return 0; })()`);
    await dragTo(1);
    await sleep(900);
    const atEnd = pw.state.volume;
    await dragTo(0.6667);
    await sleep(900);
    const atMark = pw.state.volume;
    log('slider', { farRight: atEnd, atTheMark: atMark });
    pw.player('setVolume', 1);

    // ---- drawing mouse controls ----
    manager.startParty(pw, 'Solo');
    await waitFor(() => pw.party && pw.sideView, 10000);
    await sleep(1200);
    const mouse = (type, button, extra = {}) => pw.overlay.webContents.sendInputEvent({ type, x: 500, y: 300, button, clickCount: 1, ...extra });
    mouse('mouseDown', 'middle');
    mouse('mouseUp', 'middle');
    await sleep(400);
    log('middle-click (not drawing)', pw.drawTool);
    const s0 = pw.drawTool.size;
    for (let i = 0; i < 3; i++) pw.overlay.webContents.sendInputEvent({ type: 'mouseWheel', x: 500, y: 300, deltaX: 0, deltaY: 120, wheelTicksY: 1 });
    await sleep(400);
    log('wheel up x3', { from: s0, to: pw.drawTool.size, volumeUntouched: pw.state.volume });
    mouse('mouseDown', 'right');
    mouse('mouseUp', 'right');
    await sleep(400);
    log('right-click', { kind: pw.drawTool.kind, size: pw.drawTool.size, menuShown: false });
    for (let i = 0; i < 2; i++) pw.overlay.webContents.sendInputEvent({ type: 'mouseWheel', x: 500, y: 300, deltaX: 0, deltaY: -120, wheelTicksY: -1 });
    await sleep(400);
    log('wheel down x2 on the eraser', { kind: pw.drawTool.kind, size: pw.drawTool.size });
    mouse('mouseDown', 'right');
    mouse('mouseUp', 'right');
    await sleep(400);
    log('right-click again', { kind: pw.drawTool.kind, size: pw.drawTool.size });
    mouse('mouseDown', 'middle');
    mouse('mouseUp', 'middle');
    await sleep(400);
    log('middle-click (drawing)', pw.drawTool);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
