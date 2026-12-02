'use strict';
// Probe: what the main process can do while Windows runs its own move loop on a window
// (the loop a title-bar drag runs; Pane starts it for a drag on the video). Do timers still
// tick inside it? Does 'moved' fire when it ends? The window is off-screen and in the
// background, and the loop is ended by a posted message, so nothing happens on screen.
const { sleep, log } = require('./lib');
const koffi = require('koffi');
const drag = require('../src/main/native-drag');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    await sleep(1200);
    const lib = koffi.load('user32.dll');
    const INFO = koffi.struct('PROBE_GUITHREADINFO', { cbSize: 'uint32', flags: 'uint32', hwndActive: 'uintptr_t', hwndFocus: 'uintptr_t', hwndCapture: 'uintptr_t', hwndMenuOwner: 'uintptr_t', hwndMoveSize: 'uintptr_t', hwndCaret: 'uintptr_t', l: 'int32', t: 'int32', r: 'int32', b: 'int32' });
    const GetGUIThreadInfo = lib.func('int __stdcall GetGUIThreadInfo(uint32_t idThread, _Inout_ PROBE_GUITHREADINFO *info)');
    const GetWindowThreadProcessId = lib.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hWnd, void *pid)');
    const PostMessageW = lib.func('int __stdcall PostMessageW(uintptr_t hWnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)');
    const h = pw.win.getNativeWindowHandle();
    const hwnd = h.length >= 8 ? h.readBigUInt64LE(0) : BigInt(h.readUInt32LE(0));
    const thread = GetWindowThreadProcessId(hwnd, null);
    const inMoveSize = () => {
      const info = { cbSize: koffi.sizeof(INFO) };
      return GetGUIThreadInfo(thread, info) ? !!(info.flags & 0x2) : null;
    };
    let ticks = 0;
    let ticksInLoop = 0;
    const gaps = [];
    let last = Date.now();
    const timer = setInterval(() => {
      ticks++;
      const now = Date.now();
      if (inMoveSize()) {
        ticksInLoop++;
        gaps.push(now - last);
      }
      last = now;
    }, 4);
    let moved = 0;
    let willMove = 0;
    pw.win.on('moved', () => moved++);
    pw.win.on('will-move', () => willMove++);
    log('before', { inLoop: inMoveSize() });
    drag.start(pw.win);
    await sleep(900);
    const during = { inLoop: inMoveSize(), ticks, ticksInLoop, maxGapMs: Math.max(0, ...gaps), avgGapMs: gaps.length ? +(gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(1) : null, willMove };
    log('0.9 s after starting the system move', during);
    // a programmatic move while the loop runs: does it take?
    const before = drag.pixelRect(pw.win);
    drag.setPixelPosition(pw.win, before.x + 40, before.y + 10);
    await sleep(100);
    log('moved by hand inside the loop', { before: [before.x, before.y], after: [drag.pixelRect(pw.win).x, drag.pixelRect(pw.win).y], stillInLoop: inMoveSize() });
    PostMessageW(hwnd, 0x001f /* WM_CANCELMODE */, 0, 0);
    await sleep(400);
    log('after WM_CANCELMODE', { inLoop: inMoveSize(), movedEvents: moved, rect: [drag.pixelRect(pw.win).x, drag.pixelRect(pw.win).y] });
    if (inMoveSize()) {
      PostMessageW(hwnd, 0x0202 /* WM_LBUTTONUP */, 0, 0);
      await sleep(400);
      log('after WM_LBUTTONUP', { inLoop: inMoveSize(), movedEvents: moved });
    }
    clearInterval(timer);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
