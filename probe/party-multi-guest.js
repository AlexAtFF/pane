'use strict';
// Probe, guest side of party-multi-host.js: joins, then carries out the host's commands and
// reports its windows (first window first, then the others in the order they appeared).
const { sleep, log, waitFor } = require('./lib');
const P = require('./party-lib');
const drag = require('../src/main/native-drag');

const C = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=20s';

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    await waitFor(() => !!(P.read('invite.json') || {}).invite, 90000, 300);
    const drawn = new Map();
    const order = [];
    const hook = (w) => {
      order.push(w);
      w.audio.muted = true;
      const real = w.toOverlay.bind(w);
      w.toOverlay = (ch, data) => {
        if (ch === 'party-draw' && data && data.op === 'seg') drawn.set(w, (drawn.get(w) || 0) + 1);
        return real(ch, data);
      };
    };
    hook(pw);
    const watch = setInterval(() => {
      for (const w of manager.windows) if (!w.destroyed && !order.includes(w)) hook(w);
    }, 30);
    manager.joinParty(pw, P.read('invite.json').invite, 'Guest');
    const rel = (w) => {
      const F = drag.pixelRect(pw.win);
      const R = drag.pixelRect(w.win);
      return { dx: R.x - F.x, dy: R.y - F.y, w: R.width, h: R.height, firstW: F.width, firstH: F.height, firstPanel: Math.round(pw.shownPx) };
    };
    const live = () => order.filter((w) => !w.destroyed);
    const report = () => ({
      windows: live().map((w) => ({ id: w.state.id, t: Math.round((w.state.time || 0) * 10) / 10, paused: !!w.state.paused, party: w.party ? (w.party.parent ? 'panel' : 'first') : null, made: w.party ? !!w.party.made : null })),
      place: live()[1] ? rel(live()[1]) : null,
      panels: pw.party ? pw.party.view().panels : 0,
    });
    let done = 0;
    for (;;) {
      await sleep(150);
      const c = P.read('cmd.json');
      if (!c || c.n <= done) continue;
      done = c.n;
      let result = null;
      if (c.op === 'wait-joined') {
        await waitFor(() => pw.party && pw.party.connected && pw.state.ready && pw.state.time > 60, 60000);
        result = { members: pw.party.memberList.length };
      } else if (c.op === 'report') result = report();
      else if (c.op === 'dbg') {
        const w = live()[1];
        const k = w.party;
        result = { t: w.state.time, paused: w.state.paused, buffering: w.state.buffering, ready: w.state.ready, loading: w.state.loading, reported: k && k.reportedStuck, remote: k && k.remote && { playing: k.remote.playing, waiting: k.remote.waiting, t: k.remote.t }, hold: k && Math.max(0, (k.holdUntil || 0) - Date.now()) };
      } else if (c.op === 'play') live()[c.index].player('play');
      else if (c.op === 'drawn') result = live().map((w) => drawn.get(w) || 0);
      else if (c.op === 'add-own') {
        const mine = manager.create(C);
        await waitFor(() => mine.state.ready && mine.state.time > 20, 45000);
        const before = [...manager.windows].filter((w) => !w.destroyed).length;
        // my first window is another size than the host's (the party panel is as wide on both)
        const F0 = drag.pixelRect(pw.win);
        const side = Math.round(pw.shownPx * pw.party.scaleOf(pw));
        const vw1 = Math.round((F0.width - side) * 0.7);
        pw.party.moveTo(pw, { x: F0.x, y: F0.y, width: vw1 + side, height: Math.round((vw1 * 9) / 16) });
        await sleep(500);
        // magneted under my first party window, as wide as its picture and its party panel
        // together: that is where, and how, it should appear for everyone
        const F = drag.pixelRect(pw.win);
        pw.party.moveTo(mine, { x: F.x, y: F.y + F.height, width: F.width, height: Math.round((F.width * 9) / 16) });
        await sleep(400);
        const myLayout = pw.party.layoutOf(mine);
        manager.addToParty(mine);
        await waitFor(() => !!mine.party, 20000);
        await sleep(1500);
        result = { windowsBefore: before, windowsAfter: [...manager.windows].filter((w) => !w.destroyed).length, adopted: !!(mine.party && mine.party.parent === pw.party && !mine.party.made), myLayout, mine: { first: drag.pixelRect(pw.win), added: drag.pixelRect(mine.win) }, stayedPut: JSON.stringify(pw.party.layoutOf(mine)) === JSON.stringify(myLayout) };
      } else if (c.op === 'close') {
        live()[c.index].win.close();
        await sleep(500);
        result = report();
      } else if (c.op === 'quit') break;
      P.write('ack.json', { n: c.n, result });
    }
    clearInterval(watch);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
