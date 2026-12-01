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
      else if (c.op === 'rename') {
        await D.inSide(pw, `document.querySelector('.member.me .name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        await sleep(200);
        const editing = await D.inSide(pw, `!!document.querySelector('.members input.rename')`);
        await D.inSide(pw, `(() => { const f = document.querySelector('.members input.rename'); f.value = ${JSON.stringify(c.name)}; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return 0; })()`);
        await sleep(1500);
        result = { editing, myName: pw.party.name, panel: await D.inSide(pw, `[...document.querySelectorAll('.member')].map((m) => m.textContent).join(' | ')`), saved: require('../src/main/config').get().party.name };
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
