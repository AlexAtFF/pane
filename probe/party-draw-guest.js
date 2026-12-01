'use strict';
// Probe, guest side of party-draw-host.js: joins, then carries out the host's commands and
// reports what this Pane shows.
const { sleep, log, waitFor } = require('./lib');
const P = require('./party-lib');
const D = require('./party-draw-lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    await waitFor(() => !!(P.read('invite.json') || {}).invite, 90000, 300);
    const before = D.geometry(pw);
    const reacts = [];
    const real = pw.toOverlay.bind(pw);
    pw.toOverlay = (ch, data) => {
      if (ch === 'party-react') reacts.push(data);
      return real(ch, data);
    };
    manager.joinParty(pw, P.read('invite.json').invite, 'Guest');
    let done = 0;
    for (;;) {
      await sleep(150);
      const c = P.read('cmd.json');
      if (!c || c.n <= done) continue;
      done = c.n;
      let result = null;
      if (c.op === 'wait-joined') {
        await waitFor(() => pw.party && pw.party.connected && pw.state.ready && pw.state.time > 60, 60000);
        await sleep(600);
        result = { before, after: D.geometry(pw) };
      } else if (c.op === 'inked') result = await D.inked(pw);
      else if (c.op === 'draw') {
        pw.setDrawTool({ on: true, color: c.color });
        await sleep(200);
        await D.stroke(pw, c.from, c.to);
        await sleep(300);
        result = await D.inked(pw);
        await D.composite(pw, 'draw-guest');
      } else if (c.op === 'undo') {
        pw.toOverlay('draw-undo');
        await sleep(300);
        result = await D.inked(pw);
      } else if (c.op === 'chat-text') result = await D.inSide(pw, `[...document.querySelectorAll('.msg .text')].map((m) => m.textContent + ' [' + Math.round(m.getBoundingClientRect().height) + 'px]').join(' | ')`);
      else if (c.op === 'reacts') result = reacts.slice();
      else if (c.op === 'band') result = JSON.parse(await require('./lib').inOverlay(pw, `(() => { const c = document.querySelector('#draw'); const d = c.getContext('2d').getImageData(Math.round(c.width * 0.7), Math.round(c.height * 0.62), Math.round(c.width * 0.3), Math.round(c.height * 0.1)).data; let n = 0, sx = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { n++; sx += (i / 4) % Math.round(c.width * 0.3); } return JSON.stringify({ n, x: n ? +(0.7 + sx / n / c.width).toFixed(3) : null }); })()`));
      else if (c.op === 'rename') {
        // double-click my name, type a new one, pick a colour, then click somewhere else
        await D.inSide(pw, `document.querySelector('.member.me .name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        await sleep(250);
        const open = await D.inSide(pw, `!document.querySelector('#who').hidden && !!document.querySelector('#who .who-name')`);
        await D.inSide(pw, `(() => { const f = document.querySelector('#who .who-name'); f.value = ${JSON.stringify(c.name)}; document.querySelectorAll('#who .who-colour')[${c.colourIndex}].click(); return 0; })()`);
        await sleep(150);
        await D.inSide(pw, `document.querySelector('.chat-list').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
        await sleep(1500);
        result = { cardOpened: open, cardClosed: await D.inSide(pw, `document.querySelector('#who').hidden`), myName: pw.party.name, myColour: pw.party.color, panel: await D.inSide(pw, `[...document.querySelectorAll('.member')].map((m) => m.querySelector('.name').textContent + '(' + m.querySelector('.name').style.color + ')').join(' | ')`), saved: require('../src/main/config').get().party };
      } else if (c.op === 'mouse') {
        // move my mouse over the video (real input events into my overlay)
        for (const [x, y] of c.path) {
          pw.overlay.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x * pw.overlay.getBounds().width), y: Math.round(y * pw.overlay.getBounds().height) });
          await sleep(80);
        }
        await sleep(300);
      }
      P.write('ack.json', { n: c.n, result });
      if (c.op === 'quit') break;
    }
    await sleep(2500);
    log('guest after host ended', D.geometry(pw), { party: !!pw.party, sideView: !!pw.sideView });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
