'use strict';
// Helpers for the party panel + drawing probes (party-draw-host.js / party-draw-guest.js).
const fs = require('fs');
const path = require('path');
const { out, inOverlay } = require('./lib');

/** Where the window, the picture and the panel are (screen pixels / content pixels). */
function geometry(pw) {
  const b = pw.win.getBounds();
  const o = pw.overlay.getBounds();
  const s = pw.sideView ? pw.sideView.getBounds() : null;
  return { win: { x: b.x, y: b.y, w: b.width, h: b.height }, video: { w: o.width, h: o.height }, side: s && { x: s.x, w: s.width, h: s.height }, sideOpen: pw.sideOpen };
}

/** Coloured pixels on the drawing layer: how many, their centre (0..1) and the main colour. */
function inked(pw) {
  return inOverlay(
    pw,
    `(() => {
      const c = document.querySelector('#draw');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0, a = 0, sx = 0, sy = 0, r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 16) {
        if (d[i + 3] > 20) { a += d[i + 3]; } if (d[i + 3] > 128) { n++; const p = i / 4; sx += p % c.width; sy += Math.floor(p / c.width); r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      }
      return JSON.stringify(n || a ? { n, alphaSum: Math.round(a / 255), x: n ? +(sx / n / c.width).toFixed(3) : null, y: n ? +(sy / n / c.height).toFixed(3) : null, rgb: n ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : null } : { n: 0 });
    })()`,
  ).then(JSON.parse);
}

/** Draw a line from (x0,y0) to (x1,y1) (fractions of the picture) with synthetic pointer events. */
function stroke(pw, [x0, y0], [x1, y1], steps = 24) {
  return inOverlay(
    pw,
    `(async () => {
      const c = document.querySelector('#draw');
      const W = innerWidth, H = innerHeight;
      const ev = (type, x, y) => c.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x * W, clientY: y * H, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 7 }));
      ev('pointerdown', ${x0}, ${y0});
      for (let i = 1; i <= ${steps}; i++) {
        ev('pointermove', ${x0} + (${x1} - ${x0}) * i / ${steps}, ${y0} + (${y1} - ${y0}) * i / ${steps});
        await new Promise((r) => setTimeout(r, 12));
      }
      ev('pointerup', ${x1}, ${y1});
      return 0;
    })()`,
  );
}

/** Run something in the party panel's page. */
function inSide(pw, code) {
  return pw.sideView.webContents.executeJavaScript(code);
}

/** Save the overlay, the page and the panel as one picture-shaped image, laid out as on screen. */
async function composite(pw, name) {
  const save = async (view, file) => {
    if (!view || view.webContents.isDestroyed()) return null;
    const image = await view.webContents.capturePage();
    fs.writeFileSync(file, image.toPNG());
    return file;
  };
  const parts = {
    page: await save(pw.page, path.join(out, `${name}.page.png`)),
    overlay: await save(pw.overlay, path.join(out, `${name}.png`)),
    side: pw.sideOpen ? await save(pw.sideView, path.join(out, `${name}.side.png`)) : null,
  };
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify({ parts, geometry: geometry(pw) }));
  return parts;
}

module.exports = { geometry, inked, stroke, inSide, composite };
