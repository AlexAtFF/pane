'use strict';
// Probe: the party panel's colour picker (double-click the colour square): hue bar, the
// saturation/brightness square, hex field, quick colours. A party with nobody else in it.
const { sleep, log, waitFor } = require('./lib');
const D = require('./party-draw-lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    manager.startParty(pw, 'Solo');
    await waitFor(() => pw.sideView && !pw.sideView.webContents.isLoading(), 15000);
    await sleep(1500);
    const press = (sel, fx, fy) => D.inSide(pw, `(() => { const h = document.querySelector('${sel}'); const r = h.getBoundingClientRect(); const o = { bubbles: true, clientX: r.left + r.width * ${fx}, clientY: r.top + r.height * ${fy}, pointerId: 9 }; h.dispatchEvent(new PointerEvent('pointerdown', o)); h.dispatchEvent(new PointerEvent('pointerup', o)); return 0; })()`);
    await D.inSide(pw, `document.querySelector('#tb-colour').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await sleep(300);
    const where = await D.inSide(pw, `JSON.stringify({ picker: document.querySelector('#cpick').getBoundingClientRect().top, square: document.querySelector('#tb-colour').getBoundingClientRect().bottom })`);
    await press('.cp-hue', 1 / 3, 0.5); // green
    await sleep(200);
    const green = pw.drawTool.color;
    await press('.cp-sv', 1, 0); // full colour, full brightness
    await sleep(200);
    const vivid = pw.drawTool.color;
    await press('.cp-sv', 0, 1); // black
    await sleep(200);
    const black = pw.drawTool.color;
    await D.inSide(pw, `document.querySelectorAll('.cp-q')[3].click()`);
    await sleep(200);
    log('colour picker', JSON.parse(where), { hueThird: green, topRight: vivid, bottomLeft: black, quick4: pw.drawTool.color, on: pw.drawTool.on });
    await D.composite(pw, 'colour-picker');
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
