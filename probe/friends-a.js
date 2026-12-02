'use strict';
// Probe, first side: the friends list, with two real Panes through the real PeerJS service.
// Run friends-b.js alongside with the same PANE_PARTY_DIR and its own PANE_DATA_DIR /
// PANE_PROBE_OUT (start this one first). Checks: both get a code; A adds B's code, B sees the
// request and accepts; both then show the other online (after the proof); A invites B with no
// party open (one is started), B gets the invite and joins it; an invite from a stranger or a
// made-up one is not accepted; the list survives in friends.json; A removes B and B's list
// empties too. Screenshots of the Friends box on the way.
const fs = require('fs');
const { sleep, log, waitFor, shot } = require('./lib');
const P = require('./party-lib');
const friends = require('../src/main/friends');
const store = require('../src/main/store');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    manager.rememberPartyName('Sam');
    const mine = friends.enable();
    P.write('a.json', { code: mine.code });
    await waitFor(() => !!(P.read('b.json') || {}).code, 90000, 300);
    const theirs = P.read('b.json').code;
    await waitFor(() => friends.view().connected, 30000);
    log('codes', { mine: mine.code, theirs, different: mine.code !== theirs, reachable: friends.view().connected });

    log('bad codes', { nonsense: friends.add('hello'), own: friends.add(mine.code) });
    log('add', friends.add(theirs));
    pw.toOverlay('ui', { action: 'friends' });
    await sleep(900);
    shot(pw, 'friends-1-asked');
    log('again', friends.add(theirs));

    const became = await waitFor(() => friends.view().friends.some((f) => f.online), 60000);
    const v = friends.view();
    log('friends now', { became, friends: v.friends.map((f) => ({ name: f.name, online: f.online })), sent: v.sent.length, b: P.read('b-state.json') });
    await sleep(900);
    shot(pw, 'friends-2-online');
    const onDisk = store.readJson(friends.FILE, {});
    log('on disk', { version: onDisk.version, on: onDisk.on, friends: (onDisk.friends || []).map((f) => ({ name: f.name, key: (f.key || '').length, tell: f.tell })) });

    // ---- invite with no party open: one is started in this window, then the invite goes out ----
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=60s');
    await waitFor(() => pw.state.ready && !pw.state.paused, 45000);
    const bid = v.friends[0].id;
    manager.inviteFriend(pw, bid);
    const joined = await waitFor(() => pw.party && pw.party.memberList.length === 2, 60000);
    log('invited', { partyStarted: !!pw.party, joined, members: pw.party ? pw.party.memberList.map((m) => m.name) : null, b: P.read('b-invite.json') });

    // ---- A removes B: gone on both sides ----
    friends.remove(bid);
    await sleep(3000);
    log('removed', { mine: friends.view().friends.length, b: P.read('b-state.json') });
    pw.toOverlay('ui', { action: 'friends' });
    await sleep(900);
    shot(pw, 'friends-3-empty');
    P.write('done.json', { done: true });
    await sleep(1500);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
    try {
      fs.writeFileSync(require('path').join(process.env.PANE_PARTY_DIR, 'done.json'), '{"done":true}');
    } catch {}
  }
  app.quit();
};
