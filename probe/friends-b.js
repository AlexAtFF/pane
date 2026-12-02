'use strict';
// Probe, second side of friends-a.js: gets a code, accepts A's request, reports who it sees,
// tries invites that must not be accepted, and joins A's invite through the toast's Join.
const { sleep, log, waitFor, shot } = require('./lib');
const P = require('./party-lib');
const friends = require('../src/main/friends');
const { commands } = require('../src/main/commands');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    manager.rememberPartyName('Robin');
    const toasts = [];
    const real = pw.toOverlay.bind(pw);
    pw.toOverlay = (ch, data) => {
      if (ch === 'toast') toasts.push(data);
      return real(ch, data);
    };
    const mine = friends.enable();
    await waitFor(() => friends.view().connected, 30000);
    P.write('b.json', { code: mine.code });
    const state = () => {
      const v = friends.view();
      P.write('b-state.json', { friends: v.friends.map((f) => ({ name: f.name, online: f.online })), requests: v.requests.map((r) => r.name) });
    };
    const tick = setInterval(state, 300);

    const asked = await waitFor(() => friends.view().requests.length === 1, 90000);
    pw.toOverlay('ui', { action: 'friends' });
    await sleep(900);
    shot(pw, 'friends-b-1-request');
    log('request', { asked, from: friends.view().requests.map((r) => r.name), toast: toasts.map((t) => t.text) });
    friends.answer(friends.view().requests[0].id, true);
    await waitFor(() => friends.view().friends.some((f) => f.online), 30000);
    log('accepted', friends.view().friends.map((f) => ({ name: f.name, online: f.online })));

    // an invite nobody sent is not joined
    commands['friends:join'](pw, { invite: 'pane://party/0123456789' }, manager);
    await sleep(500);
    const fakeJoined = !!pw.party;

    const got = await waitFor(() => toasts.some((t) => Array.isArray(t.buttons) && /invited you/.test(t.text)), 120000);
    const t = toasts.find((x) => Array.isArray(x.buttons) && /invited you/.test(x.text));
    await sleep(600);
    shot(pw, 'friends-b-2-invite');
    const join = t && t.buttons.find((b) => b.label === 'Join');
    if (join) commands[join.send[0]](pw, join.send[1], manager);
    const inParty = await waitFor(() => [...manager.windows].some((w) => w.party && w.party.connected && w.state.ready), 60000);
    P.write('b-invite.json', { got, text: t && t.text, buttons: t && t.buttons.map((b) => b.label), fakeJoined, inParty, windows: [...manager.windows].length, video: pw.state.id });
    log('invite', P.read('b-invite.json'));

    await waitFor(() => !!P.read('done.json'), 120000, 300);
    clearInterval(tick);
    log('at the end', friends.view().friends.length);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
