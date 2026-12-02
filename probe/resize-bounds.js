'use strict';
// Probe: a resize stops at the edge of the screen. The window is off-screen, so the "screen" is a
// pretend work area around it (magnets.test.area, pixels). Sends the WM_SIZING messages Windows
// sends while an edge is dragged (as probe/resize.js does) and checks, in visible pixels:
//   - a corner dragged far out stops where the first side meets the screen's edge;
//   - a side dragged out grows evenly across until it meets an edge, then slides along it, and
//     stops when the room is filled;
//   - making it smaller is never held back;
//   - a magnet group does the same as one big window (pretend mouse).
const { screen } = require('electron');
const { sleep, log } = require('./lib');
const drag = require('../src/main/native-drag');
const magnets = require('../src/main/magnets');

const WM_SIZING = 0x0214;
const WM_EXITSIZEMOVE = 0x0232;
const EDGES = { left: 1, right: 2, top: 3, 'top-left': 4, 'top-right': 5, bottom: 6, 'bottom-left': 7, 'bottom-right': 8 };

module.exports = async ({ app, manager }) => {
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    koffi.struct('RB_RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
    const sendRect = user32.func('intptr_t __stdcall SendMessageW(uintptr_t hWnd, uint32_t msg, uintptr_t wParam, _Inout_ RB_RECT *lParam)');
    const send = user32.func('intptr_t __stdcall SendMessageW(uintptr_t hWnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)');
    const hwndOf = (pw) => {
      const h = pw.win.getNativeWindowHandle();
      return h.length >= 8 ? h.readBigUInt64LE(0) : BigInt(h.readUInt32LE(0));
    };
    const pw = manager.activeWindow();
    await sleep(1200);
    const X = -16000;
    const Y = -16000;
    const home = { x: X, y: Y, width: 1120, height: 630 };
    // room: 400 px to the left, 300 above, 600 to the right, 150 below
    const area = { x: X - 400, y: Y - 300, width: 400 + 1120 + 600, height: 300 + 630 + 150 };
    magnets.test.area = () => area;
    const gaps = (r) => ({ left: r.x - area.x, top: r.y - area.y, right: area.x + area.width - (r.x + r.width), bottom: area.y + area.height - (r.y + r.height) });

    const dragEdge = async (edge, grow, steps = 6) => {
      drag.setPixelBounds(pw.win, home);
      pw.sizing = null;
      await sleep(250);
      const before = pw.win.getBounds();
      for (let step = 1; step <= steps; step++) {
        const cur = pw.win.getBounds();
        const want = { ...cur };
        const d = (grow * step) / steps;
        if (edge.includes('left')) {
          want.x = before.x - d;
          want.width = cur.x + cur.width - want.x;
        }
        if (edge.includes('right')) want.width = before.x + before.width + d - cur.x;
        if (edge.includes('top')) {
          want.y = before.y - d;
          want.height = cur.y + cur.height - want.y;
        }
        if (edge.includes('bottom')) want.height = before.y + before.height + d - cur.y;
        const px = screen.dipToScreenRect(pw.win, { x: Math.round(want.x), y: Math.round(want.y), width: Math.round(want.width), height: Math.round(want.height) });
        sendRect(hwndOf(pw), WM_SIZING, EDGES[edge], { left: px.x, top: px.y, right: px.x + px.width, bottom: px.y + px.height });
      }
      send(hwndOf(pw), WM_EXITSIZEMOVE, 0, 0);
      await sleep(150);
      const r = drag.pixelRect(pw.win);
      return { edge, grow, size: [r.width, r.height], ratio: +(r.width / r.height).toFixed(3), roomLeft: gaps(r) };
    };
    for (const [edge, grow] of [['bottom-right', 2000], ['top-left', 2000], ['right', 2000], ['bottom', 2000], ['left', 150], ['bottom-right', -200]]) log('one window', await dragEdge(edge, grow));

    // ---- a group of two, side by side: the right window's right edge is dragged far out ----
    const b = manager.create(null);
    await sleep(1200);
    drag.setPixelBounds(pw.win, home);
    drag.setPixelBounds(b.win, { ...home, x: X + home.width });
    await sleep(500);
    const mouse = { x: 3000, y: 3000 };
    magnets.test.cursor = () => ({ ...mouse });
    const groupDrag = async (edge, dx, dy) => {
      mouse.x = 3000;
      mouse.y = 3000;
      for (let i = 1; i <= 8; i++) {
        mouse.x = 3000 + Math.round((dx * i) / 8);
        mouse.y = 3000 + Math.round((dy * i) / 8);
        magnets.onWillResize(b, { preventDefault() {} }, edge);
        await sleep(20);
      }
      magnets.onResized(b);
      await sleep(1700); // the next drag is a new one
      const ra = drag.pixelRect(pw.win);
      const rb = drag.pixelRect(b.win);
      const box = { x: ra.x, y: Math.min(ra.y, rb.y), width: rb.x + rb.width - ra.x, height: Math.max(ra.height, rb.height) };
      return { edge, sizes: [[ra.width, ra.height], [rb.width, rb.height]], flush: ra.x + ra.width === rb.x && ra.y === rb.y, roomLeft: gaps(box) };
    };
    log('group', await groupDrag('right', 3000, 0));
    log('group, smaller again', await groupDrag('right', -900, 0));
    magnets.test.area = null;
    magnets.test.cursor = null;
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
