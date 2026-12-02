'use strict';
// Probe, host side: a watch party with several windows ("panels"). Run party-multi-guest.js
// alongside with the same PANE_PARTY_DIR and its own PANE_DATA_DIR / PANE_PROBE_OUT (start this
// one first). Checks: a second window added to the party opens on the guest in the same place
// relative to the first, with its own video; each panel is in step by itself (pausing one leaves
// the other playing; seek; a guest's play reaches the host); drawing lands in the right panel; a
// guest adds one of its own windows (the host opens one, the guest's is adopted, not doubled);
// a guest closing a panel isn't waited for; taking a panel out; ending.
const { sleep, log, waitFor } = require('./lib');
const P = require('./party-lib');
const drag = require('../src/main/native-drag');

const A = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=60s';
const B = 'https://www.youtube.com/watch?v=YE7VzlLtp-4&t=30s';

module.exports = async ({ app, manager }) => {
  let n = 0;
  const ask = async (c, ms = 20000) => {
    n += 1;
    P.write('cmd.json', { n, ...c });
    await waitFor(() => (P.read('ack.json') || {}).n >= n, ms, 150);
    return (P.read('ack.json') || {}).result;
  };
  const brief = (w) => ({ id: w.state.id, t: Math.round((w.state.time || 0) * 10) / 10, paused: !!w.state.paused });
  const { commands } = require('../src/main/commands');
  try {
    const a = manager.activeWindow();
    a.audio.muted = true;
    a.load(A);
    await waitFor(() => a.state.ready && !a.state.paused && a.state.time > 60, 45000);
    manager.startParty(a, 'Host');
    await waitFor(() => a.party && a.party.connected, 30000);
    P.write('invite.json', { invite: a.party.invite() });
    log('guest joined', await ask({ op: 'wait-joined' }, 90000));
    await sleep(800);

    // ---- a second window, flush on the right of the first, added to the party ----
    const b = manager.create(B);
    b.audio.muted = true;
    const ra = drag.pixelRect(a.win);
    a.party.moveTo(b, { x: ra.x + ra.width, y: ra.y, width: ra.width - Math.round(a.shownPx), height: ra.height });
    await waitFor(() => b.state.ready && b.state.time > 30, 45000);
    const found = manager.openParty() === a.party;
    manager.addToParty(b);
    log('added', { foundParty: found, isPanel: !!(b.party && b.party.parent === a.party), panels: a.party.view().panels, layout: a.party.layoutOf(b) });
    await waitFor(() => b.party && b.party.members.size === 1, 30000);
    await sleep(5000);
    const g1 = await ask({ op: 'report' });
    log('guest after the panel was added', g1, { host: [brief(a), brief(b)], hostLayout: a.party.layoutOf(b) });

    // ---- each panel is in step by itself ----
    b.player('pause');
    await sleep(2500);
    const g2 = await ask({ op: 'report' });
    log('host paused the second panel only', { host: [brief(a), brief(b)], guest: g2.windows });
    b.player('seek', 200);
    await sleep(3000);
    const g3 = await ask({ op: 'report' });
    log('host seeked the second panel to 200', { host: [brief(a), brief(b)], guest: g3.windows });
    await ask({ op: 'play', index: 1 });
    for (let i = 0; i < 8; i++) {
      await sleep(700);
      const st = b.state;
      log('  dbg', { want: b.party.wantPlaying, waiting: b.party.waiting, t: st.time, paused: st.paused, buffering: st.buffering, loading: st.loading, ready: st.ready, members: [...b.party.members.values()].map((m) => [m.name, m.stuckSince ? Date.now() - m.stuckSince : 0]), guest: (await ask({ op: 'dbg' })) });
    }
    const g4 = await ask({ op: 'report' });
    log('guest pressed play in the second panel', { host: [brief(a), brief(b)], guest: g4.windows });

    // ---- drawing lands in its own panel ----
    b.party.draw({ op: 'seg', id: 'p1', c: '#ff4d4d', s: 0.01, t: 0, f: 0, p: [0.2, 0.2, 0.6, 0.5] });
    await sleep(800);
    log('host drew in the second panel (guest got, per window)', await ask({ op: 'drawn' }));
    // the tool is one for all the party's windows
    commands['draw:tool'](b, { on: true, kind: 'pen' });
    const toolOn = { first: a.drawTool.on, second: b.drawTool.on };
    commands['draw:tool'](a, { on: false });
    log('one drawing tool', { on: toolOn, off: { first: a.drawTool.on, second: b.drawTool.on } });
    // the party panel belongs to the first window
    b.toggleSide(false);
    await sleep(700);
    const closed = { first: a.sideOpen, second: b.sideOpen };
    b.toggleSide(true);
    await sleep(700);
    log('party panel from the second window', { closed, reopened: { first: a.sideOpen, second: b.sideOpen } });

    // ---- the guest adds one of its own windows ----
    const g5 = await ask({ op: 'add-own' }, 90000);
    await sleep(5000);
    const wins = [...manager.windows].filter((w) => !w.destroyed);
    const c = wins.find((w) => w !== a && w !== b);
    if (c) c.audio.muted = true;
    log('guest added a window', { guest: g5, hostWindows: wins.length, hostRects: c ? { first: drag.pixelRect(a.win), third: drag.pixelRect(c.win), panelPx: Math.round(a.shownPx * a.party.scaleOf(a)) } : null, hostThird: c ? { ...brief(c), isPanel: !!(c.party && c.party.parent === a.party), layout: a.party.layoutOf(c) } : null, panels: a.party.view().panels });

    // ---- resizing the group: the window under the first stays as wide as its picture + party panel ----
    if (c) {
      const magnets = require('../src/main/magnets');
      const mouse = { x: 3000, y: 3000 };
      magnets.test.cursor = () => ({ ...mouse });
      const sizes = {};
      for (const [name, dx] of [['smaller', -420], ['bigger', 260]]) {
        mouse.x = 3000;
        for (let i = 1; i <= 8; i++) {
          mouse.x = 3000 + Math.round((dx * i) / 8);
          magnets.onWillResize(c, { preventDefault() {} }, 'bottom-left');
          await sleep(20);
        }
        magnets.onResized(c);
        await sleep(1700);
        const ra = drag.pixelRect(a.win);
        const rc = drag.pixelRect(c.win);
        sizes[name] = { first: [ra.width, ra.height], third: [rc.width, rc.height], sameWidth: Math.abs(ra.width - rc.width) <= 2, flush: Math.abs(ra.y + ra.height - rc.y) <= 1 && Math.abs(ra.x - rc.x) <= 1, thirdShape: +(rc.width / rc.height).toFixed(3) };
      }
      magnets.test.cursor = null;
      log('group resized', sizes);
    }

    // ---- the guest closes its second panel: it goes for everyone (the host's own window stays open, out of the party) ----
    const g6a = await ask({ op: 'close', index: 1 });
    await sleep(2500);
    log('guest closed its second panel', { hostSecondInParty: !!b.party, hostSecondStillOpen: !b.destroyed, panels: a.party.view().panels, note: a.party.note && a.party.note.text, guest: g6a.panels, firstMembers: a.party.memberList.length });

    // ---- the host takes the third out, then ends ----
    if (c && c.party) c.party.leave();
    await sleep(2000);
    const g6 = await ask({ op: 'report' });
    log('host took the third panel out', { panels: a.party.view().panels, thirdInParty: !!(c && c.party), guest: g6 });
    a.party.leave();
    await sleep(2500);
    const g7 = await ask({ op: 'report' });
    log('ended', { hostParties: [...manager.windows].filter((w) => !w.destroyed && w.party).length, guest: g7 });
    n += 1;
    P.write('cmd.json', { n, op: 'quit' });
    await sleep(800);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
