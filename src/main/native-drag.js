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
    koffi.struct('PANE_POINT', { x: 'int32', y: 'int32' });
    void RECT;
    user32 = {
      ReleaseCapture: lib.func('int __stdcall ReleaseCapture()'),
      PostMessageW: lib.func('int __stdcall PostMessageW(uintptr_t hWnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)'),
      GetWindowRect: lib.func('int __stdcall GetWindowRect(uintptr_t hWnd, _Out_ PANE_RECT *rect)'),
      SetWindowPos: lib.func('int __stdcall SetWindowPos(uintptr_t hWnd, uintptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
      GetCursorPos: lib.func('int __stdcall GetCursorPos(_Out_ PANE_POINT *point)'),
      GetAsyncKeyState: lib.func('int16_t __stdcall GetAsyncKeyState(int key)'),
      GetSystemMetrics: lib.func('int __stdcall GetSystemMetrics(int index)'),
      BeginDeferWindowPos: lib.func('uintptr_t __stdcall BeginDeferWindowPos(int count)'),
      DeferWindowPos: lib.func('uintptr_t __stdcall DeferWindowPos(uintptr_t info, uintptr_t hWnd, uintptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
      EndDeferWindowPos: lib.func('int __stdcall EndDeferWindowPos(uintptr_t info)'),
    };
    const dwm = koffi.load('dwmapi.dll');
    dwmSet = dwm.func('int __stdcall DwmSetWindowAttribute(uintptr_t hWnd, uint32_t attribute, const uint32_t *value, uint32_t size)');
    user32.DwmGetRect = dwm.func('int __stdcall DwmGetWindowAttribute(uintptr_t hWnd, uint32_t attribute, _Out_ PANE_RECT *value, uint32_t size)');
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

// All the pixel helpers below work in the rectangle you can SEE. A resizable frameless window
// still has Windows' invisible resize border around it (about 7 DIP a side), and GetWindowRect
// includes it: two windows placed edge to edge by that rectangle show ~14 DIP of desktop between
// them. The visible rectangle is DWM's extended frame bounds; `margins` is the difference.

function outerRect(hwnd) {
  const r = {};
  if (!user32.GetWindowRect(hwnd, r)) return null;
  return r;
}

/** The window's whole rectangle in pixels, invisible resize border included (what Electron's getBounds describes). */
function outerPixelRect(win) {
  if (!user32) return null;
  try {
    const r = outerRect(hwndOf(win));
    return r ? { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top } : null;
  } catch {
    return null;
  }
}

/** How far the window's real rectangle reaches past what is drawn, per side, in pixels. */
function margins(hwnd) {
  const o = outerRect(hwnd);
  const v = {};
  if (!o || !user32.DwmGetRect || user32.DwmGetRect(hwnd, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, v, 16) !== 0) return { l: 0, t: 0, r: 0, b: 0 };
  const m = { l: v.left - o.left, t: v.top - o.top, r: o.right - v.right, b: o.bottom - v.bottom };
  // anything odd (a minimised window, DWM off) -> treat the outer rectangle as the visible one
  return [m.l, m.t, m.r, m.b].every((n) => n >= 0 && n < 64) ? m : { l: 0, t: 0, r: 0, b: 0 };
}

/** The window's visible rectangle in screen pixels: { x, y, width, height }, or null. */
function pixelRect(win) {
  if (!user32) return null;
  try {
    const h = hwndOf(win);
    const r = outerRect(h);
    if (!r) return null;
    const m = margins(h);
    return { x: r.left + m.l, y: r.top + m.t, width: r.right - r.left - m.l - m.r, height: r.bottom - r.top - m.t - m.b };
  } catch {
    return null;
  }
}

/** A visible rectangle -> the outer one SetWindowPos wants. */
function outer(hwnd, x, y, width, height) {
  const m = margins(hwnd);
  return { x: Math.round(x) - m.l, y: Math.round(y) - m.t, width: Math.round(width) + m.l + m.r, height: Math.round(height) + m.t + m.b };
}

const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_NOOWNERZORDER = 0x0200;

/** Set the window's size in pixels without moving it. False if that isn't possible here. */
function setPixelSize(win, width, height) {
  if (!user32) return false;
  try {
    const h = hwndOf(win);
    const o = outer(h, 0, 0, width, height);
    return !!user32.SetWindowPos(h, 0, 0, 0, o.width, o.height, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
  } catch {
    return false;
  }
}

const SWP_NOSIZE = 0x0001;

/** Move the window to (x, y) in pixels, size untouched. False if that isn't possible here. */
function setPixelPosition(win, x, y) {
  if (!user32) return false;
  try {
    const h = hwndOf(win);
    const o = outer(h, x, y, 0, 0);
    return !!user32.SetWindowPos(h, 0, o.x, o.y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
  } catch {
    return false;
  }
}

/** Place and size the window in pixels. False if that isn't possible here. */
function setPixelBounds(win, r) {
  if (!user32) return false;
  try {
    const h = hwndOf(win);
    const o = outer(h, r.x, r.y, r.width, r.height);
    return !!user32.SetWindowPos(h, 0, o.x, o.y, o.width, o.height, SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
  } catch {
    return false;
  }
}

// ---- the mouse, and several windows at once (the magnets, src/main/magnets.js) ------------

/** Where the mouse is, in screen pixels, or null. */
function cursorPixel() {
  if (!user32) return null;
  try {
    const p = {};
    return user32.GetCursorPos(p) ? { x: p.x, y: p.y } : null;
  } catch {
    return null;
  }
}

/** Is the main mouse button held down right now? (The right one for a left-handed mouse.) */
function buttonDown() {
  if (!user32) return false;
  try {
    const swapped = user32.GetSystemMetrics(23 /* SM_SWAPBUTTON */) !== 0;
    return (user32.GetAsyncKeyState(swapped ? 0x02 : 0x01) & 0x8000) !== 0;
  } catch {
    return false;
  }
}

/**
 * Place several windows in one step, so a group moves or resizes as one thing with no frame
 * where some have moved and others haven't. `items`: [{ win, x, y, width?, height? }] in pixels
 * (no width: position only).
 */
function setPixelBoundsMany(items) {
  if (!user32 || !items.length) return false;
  const flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
  try {
    let info = user32.BeginDeferWindowPos(items.length);
    for (const it of items) {
      if (!info) break;
      const sized = typeof it.width === 'number';
      const h = hwndOf(it.win);
      const o = outer(h, it.x, it.y, sized ? it.width : 0, sized ? it.height : 0);
      info = user32.DeferWindowPos(info, h, 0, o.x, o.y, sized ? o.width : 0, sized ? o.height : 0, sized ? flags : flags | SWP_NOSIZE);
    }
    if (info && user32.EndDeferWindowPos(info)) return true;
  } catch {}
  // one by one if the deferred way isn't available
  let ok = true;
  for (const it of items) ok = (typeof it.width === 'number' ? setPixelBounds(it.win, it) : setPixelPosition(it.win, it.x, it.y)) && ok;
  return ok;
}

/** End a move/size loop Windows is running for this window (as letting go would). */
function cancelSystemMove(win) {
  if (!user32) return;
  try {
    user32.PostMessageW(hwndOf(win), 0x001f /* WM_CANCELMODE */, 0, 0);
  } catch {}
}

module.exports = { start, stop, styleWindow, pixelRect, outerPixelRect, setPixelSize, setPixelPosition, setPixelBounds, setPixelBoundsMany, cursorPixel, buttonDown, cancelSystemMove, isNative: () => !!user32 };
