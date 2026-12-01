'use strict';
// Lets you grab a window by the video itself. On Windows this starts a real
// system move (so Snap, snap layouts and edge docking all work) by sending the
// same message a title bar would. If the native helper can't load, we fall back
// to moving the window by hand, which works everywhere but doesn't snap.

const { screen } = require('electron');

let user32 = null;
let dwmSet = null;
if (process.platform === 'win32') {
  try {
    const koffi = require('koffi');
    const lib = koffi.load('user32.dll');
    const RECT = koffi.struct('PANE_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    user32 = {
      ReleaseCapture: lib.func('int __stdcall ReleaseCapture()'),
      PostMessageW: lib.func('int __stdcall PostMessageW(uintptr_t hWnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)'),
      GetWindowRect: lib.func('int __stdcall GetWindowRect(uintptr_t hWnd, _Out_ PANE_RECT *rect)'),
      SetWindowPos: lib.func('int __stdcall SetWindowPos(uintptr_t hWnd, uintptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
    };
    dwmSet = koffi
      .load('dwmapi.dll')
      .func('int __stdcall DwmSetWindowAttribute(uintptr_t hWnd, uint32_t attribute, const uint32_t *value, uint32_t size)');
  } catch (err) {
    console.warn('[native] Windows helpers unavailable, using fallbacks:', err.message);
  }
}

function hwndOf(win) {
  const handle = win.getNativeWindowHandle();
  return handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
}

/** Windows 11 draws a 1px outline around every window; a video looks better without it. */
function styleWindow(win, { rounded = true } = {}) {
  if (!dwmSet) return;
  try {
    dwmSet(hwndOf(win), 34 /* border colour */, [0xfffffffe /* none */], 4);
    dwmSet(hwndOf(win), 33 /* corner preference */, [rounded ? 2 : 1], 4);
  } catch (err) {
    console.warn('[native] could not style window:', err.message);
  }
}

const WM_SYSCOMMAND = 0x0112;
const SC_MOVE_BY_CAPTION = 0xf012;

const manual = new WeakMap();

function start(win) {
  if (win.isFullScreen()) return;
  if (user32) {
    user32.ReleaseCapture();
    user32.PostMessageW(hwndOf(win), WM_SYSCOMMAND, SC_MOVE_BY_CAPTION, 0);
    return;
  }
  if (win.isMaximized()) return;
  stop(win);
  const origin = screen.getCursorScreenPoint();
  const bounds = win.getBounds();
  const timer = setInterval(() => {
    if (win.isDestroyed()) return clearInterval(timer);
    const p = screen.getCursorScreenPoint();
    win.setBounds({ ...bounds, x: bounds.x + p.x - origin.x, y: bounds.y + p.y - origin.y });
  }, 8);
  manual.set(win, timer);
}

function stop(win) {
  const timer = manual.get(win);
  if (timer) clearInterval(timer);
  manual.delete(win);
}

// ---- sizing in real screen pixels -------------------------------------------------------
// Electron sizes windows in scaled units (DIPs). At a fractional display scale (125%, 175%…)
// each setBounds is rounded to pixels afresh, which can nudge the window's left edge and height
// by a pixel; done every frame of an animation that reads as the window shaking. These change
// only the width, in pixels, with the position left alone by Windows itself (SWP_NOMOVE).

/** The window's outer rectangle in screen pixels: { x, y, width, height }, or null. */
function pixelRect(win) {
  if (!user32) return null;
  try {
    const r = {};
    if (!user32.GetWindowRect(hwndOf(win), r)) return null;
    return { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top };
  } catch {
    return null;
  }
}

const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_NOOWNERZORDER = 0x0200;

/** Set the window's size in pixels without moving it. False if that isn't possible here. */
function setPixelSize(win, width, height) {
  if (!user32) return false;
  try {
    return !!user32.SetWindowPos(hwndOf(win), 0, 0, 0, Math.round(width), Math.round(height), SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
  } catch {
    return false;
  }
}

const SWP_NOSIZE = 0x0001;

/** Move the window to (x, y) in pixels, size untouched. False if that isn't possible here. */
function setPixelPosition(win, x, y) {
  if (!user32) return false;
  try {
    return !!user32.SetWindowPos(hwndOf(win), 0, Math.round(x), Math.round(y), 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
  } catch {
    return false;
  }
}

/** Place and size the window in pixels. False if that isn't possible here. */
function setPixelBounds(win, r) {
  if (!user32) return false;
  try {
    return !!user32.SetWindowPos(hwndOf(win), 0, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
  } catch {
    return false;
  }
}

module.exports = { start, stop, styleWindow, pixelRect, setPixelSize, setPixelPosition, setPixelBounds, isNative: () => !!user32 };
