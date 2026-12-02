'use strict';
// Probe: two windows seated side by side leave no visible gap. A resizable frameless window has
// Windows' invisible resize border around it; this reads each window's outer rectangle
// (GetWindowRect) and its visible one (DWM extended frame bounds) and checks that the VISIBLE
// edges meet after the magnets seat one window against the other. Note: off-screen probe windows
// have no invisible border (outer == visible), so this only shows the bug with PANE_PROBE_SHOW=1;
// on the owner's screen the border was 10 px left, right and bottom at 175%, none on top.
const { sleep, log } = require('./lib');
const koffi = require('koffi');
const drag = require('../src/main/native-drag');
const magnets = require('../src/main/magnets');

const user32 = koffi.load('user32.dll');
const dwm = koffi.load('dwmapi.dll');
koffi.struct('GAP_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
const GetWindowRect = user32.func('int __stdcall GetWindowRect(uintptr_t h, _Out_ GAP_RECT *r)');
const DwmGet = dwm.func('int __stdcall DwmGetWindowAttribute(uintptr_t h, uint32_t a, _Out_ GAP_RECT *r, uint32_t s)');
const hwnd = (win) => { const b = win.getNativeWindowHandle(); return b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0)); };
const rects = (win) => { const o = {}, v = {}; GetWindowRect(hwnd(win), o); DwmGet(hwnd(win), 9, v, 16); return { outer: o, visible: v }; };

module.exports = async ({ app, manager }) => {
  try {
    const A = manager.activeWindow();
    const B = manager.create(null);
    await sleep(1500);
    const [a, b] = [A, B];
    log('before', { a: rects(a.win), b: rects(b.win), pixelRectA: drag.pixelRect(a.win) });
    // put B 10 px right of A's visible edge, then drag it 6 px further in with a pretend mouse
    const ra = drag.pixelRect(a.win);
    drag.setPixelPosition(b.win, ra.x + ra.width + 10, ra.y);
    await sleep(300);
    let at = drag.cursorPixel() || { x: 0, y: 0 };
    at = { x: at.x, y: at.y };
    magnets.test.cursor = () => at;
    magnets.test.button = () => true;
    magnets.startDrag(b);
    for (let i = 0; i < 10; i++) { at = { x: at.x - 2, y: at.y }; await sleep(30); }
    magnets.test.button = () => false;
    await sleep(800);
    const ga = rects(a.win), gb = rects(b.win);
    log('after', { a: ga, b: gb, visibleGap: gb.visible.left - ga.visible.right, outerGap: gb.outer.left - ga.outer.right });
    magnets.test.cursor = null;
    magnets.test.button = null;
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
