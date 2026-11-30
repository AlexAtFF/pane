'use strict';
// Probe: a pinned window must sit in Windows' "always on top" band ABOVE the taskbar.
// (Pinned below the taskbar, it drops behind a full-screen app the moment it is clicked:
// while something is full screen Windows lowers the taskbar, and Pane went down with it.)
// Reads the real window order from Windows; nothing is focused or moved on screen.
const { sleep, log } = require('./lib');

module.exports = async ({ app, manager }) => {
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const GetTopWindow = user32.func('uintptr_t __stdcall GetTopWindow(uintptr_t hWnd)');
    const GetWindow = user32.func('uintptr_t __stdcall GetWindow(uintptr_t hWnd, uint32_t cmd)');
    const FindWindowW = user32.func('uintptr_t __stdcall FindWindowW(str16 cls, str16 name)');
    const GetWindowLongPtrW = user32.func('intptr_t __stdcall GetWindowLongPtrW(uintptr_t hWnd, int index)');

    const pw = manager.activeWindow();
    await sleep(1200);
    const handle = pw.win.getNativeWindowHandle();
    const hwnd = handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
    const taskbar = BigInt(FindWindowW('Shell_TrayWnd', null));

    const where = () => {
      // Windows from the top of the pile down; lower index = further in front.
      let i = 0;
      let pane = -1;
      let bar = -1;
      for (let h = BigInt(GetTopWindow(0)); h && i < 5000; h = BigInt(GetWindow(h, 2)), i++) {
        if (h === hwnd) pane = i;
        if (h === taskbar) bar = i;
      }
      const topmost = (w) => (Number(GetWindowLongPtrW(w, -20)) & 0x8) !== 0;
      return { paneTopmost: topmost(hwnd), taskbarTopmost: topmost(taskbar), paneIndex: pane, taskbarIndex: bar, aboveTaskbar: pane >= 0 && bar >= 0 && pane < bar, directlyBelowTaskbar: pane === bar + 1 };
    };

    log('before pin', where());
    const pinned = pw.togglePin();
    await sleep(500);
    const after = where();
    log('pinned', { pinned, ...after });
    pw.togglePin();
    await sleep(300);
    log('unpinned', where());
    // For comparison: PANE_PIN_OLD=1 pins the way Pane did up to 0.2.8 (Electron's default level).
    if (process.env.PANE_PIN_OLD) {
      pw.win.setAlwaysOnTop(true, 'floating');
      await sleep(500);
      log('old pin level', where());
      pw.win.setAlwaysOnTop(false);
    }
    log('pin sits above the taskbar', pinned && after.paneTopmost && after.aboveTaskbar);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
