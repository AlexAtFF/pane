'use strict';
// Probe, host side: the party panel slides out beside the video (the video keeps its place and
// size) and drawing on the video reaches the other Pane. Run party-draw-guest.js alongside with
// the same PANE_PARTY_DIR and its own PANE_DATA_DIR / PANE_PROBE_OUT (start this one first).
const { sleep, log, waitFor } = require('./lib');
const P = require('./party-lib');
const D = require('./party-draw-lib');

const A = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=60s';

module.exports = async ({ app, manager }) => {
  let n = 0;
  const ask = async (c, ms = 15000) => {
    n += 1;
    P.write('cmd.json', { n, ...c });
    await waitFor(() => (P.read('ack.json') || {}).n >= n, ms, 150);
    return (P.read('ack.json') || {}).result;
  };
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    pw.load(A);
    await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.time > 60, 45000);
    await sleep(800);
    const before = D.geometry(pw);
    log('before party', before);

    manager.startParty(pw, 'Host');
    await sleep(80);
    log('mid-slide', D.geometry(pw));
    await sleep(400);
    const opened = D.geometry(pw);
    log('panel open', opened, {
      videoSame: opened.video.w === before.video.w && opened.video.h === before.video.h,
      xSame: opened.win.x === before.win.x && opened.win.y === before.win.y,
      grewBy: opened.win.w - before.win.w,
    });
    await waitFor(() => pw.party && pw.party.connected, 30000);
    P.write('invite.json', { invite: pw.party.invite() });
    const joined = await ask({ op: 'wait-joined' }, 90000);
    log('guest joined', joined);
    await waitFor(() => pw.party.memberList.length === 2, 10000);
    await sleep(1500);

    // pen on from the panel's red swatch, draw a line across the upper left
    await D.inSide(pw, `document.querySelectorAll('.swatch')[0].click()`);
    await sleep(300);
    log('pen after swatch click', pw.drawTool, { bodyDrawing: await require('./lib').inOverlay(pw, `document.body.classList.contains('drawing')`) });
    await D.stroke(pw, [0.1, 0.2], [0.4, 0.3]);
    await sleep(600);
    log('host ink', await D.inked(pw));
    log('guest ink after host stroke', await ask({ op: 'inked' }));

    // the guest draws in yellow at the lower right
    await ask({ op: 'draw', color: 1, from: [0.6, 0.7], to: [0.9, 0.8] });
    await sleep(800);
    log('host ink after guest stroke', await D.inked(pw));

    // chat from the panel's box
    await D.inSide(pw, `(() => { const i = document.querySelector('#say'); i.value = 'look at this'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return 0; })()`);
    await sleep(800);
    log('guest panel chat', await ask({ op: 'chat-text' }));
    await D.composite(pw, 'draw-host');
    await sleep(500);

    // guest undoes their line; then the host clears everything
    await ask({ op: 'undo' });
    await sleep(800);
    log('host ink after guest undo', await D.inked(pw));
    await D.inSide(pw, `document.querySelector('#clear').click()`);
    await sleep(800);
    log('after clear', { host: await D.inked(pw), guest: await ask({ op: 'inked' }) });

    // Esc puts the pen down
    pw.overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await sleep(400);
    log('pen after Esc', pw.drawTool);

    // close the panel: back to the old window, video untouched
    pw.toggleSide(false);
    await sleep(500);
    const closed = D.geometry(pw);
    log('panel closed', closed, { sameAsBefore: closed.win.w === before.win.w && closed.video.w === before.video.w && closed.win.x === before.win.x });
    pw.toggleSide(true);
    await sleep(500);
    log('reopened', D.geometry(pw));

    // ending the party takes the panel away
    await ask({ op: 'quit' }, 5000);
    pw.party.leave();
    await sleep(1200);
    log('after end', D.geometry(pw), { party: !!pw.party, sideView: !!pw.sideView });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
