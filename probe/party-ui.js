'use strict';
// Probe: what the watch party looks like (one Pane, as host): the start box, the party
// popover, the chat panel, a chat bubble, a floating reaction and "Waiting for ...".
const { sleep, log, waitFor, hover, inOverlay, shot } = require('./lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=120s');
    await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.time > 120, 45000);

    pw.toOverlay('ui', { action: 'party-start' });
    await sleep(700);
    shot(pw, 'party-1-start-box');
    await inOverlay(pw, `document.querySelector('.party-input').value = 'Jordan'; document.querySelector('.panel-actions .primary').click(); 0`);
    await waitFor(() => pw.party && pw.party.connected, 30000);
    // a pretend guest, so the screens have someone in them
    pw.party.members.set('pane-test', { name: 'Sam', stuckSince: 0 });
    pw.party.refreshMembers();
    await sleep(500);
    await hover(pw, true);
    await inOverlay(pw, `document.querySelector('[data-control="party"]').click(); 0`);
    await sleep(500);
    log('popover', await inOverlay(pw, `JSON.stringify([...document.querySelectorAll('#popover .menu-row, #popover .party-reacts')].map((r) => r.textContent))`));
    shot(pw, 'party-2-popover');

    await inOverlay(pw, `document.querySelector('[data-control="party"]').click(); 0`);
    pw.party.postChat('Sam', 'this part is so good');
    pw.party.say('wait for the ending');
    pw.party.postReaction('Sam', '🔥');
    await sleep(400);
    shot(pw, 'party-3-bubble-reaction');

    pw.toOverlay('ui', { action: 'party-chat' });
    await sleep(500);
    await hover(pw, false);
    shot(pw, 'party-4-chat');
    pw.toOverlay('ui', { action: 'party-chat' }); // already open: stays open
    await inOverlay(pw, `document.querySelector('#pc-close').click(); 0`);

    pw.party.members.get('pane-test').stuckSince = Date.now() - 2000;
    pw.party.refreshMembers();
    pw.party.evaluateWaiting();
    await sleep(1200);
    await hover(pw, false);
    log('waiting', { waiting: pw.party.waiting, paused: pw.state.paused, overlay: await inOverlay(pw, `document.querySelector('#party-wait').textContent`) });
    shot(pw, 'party-5-waiting');
    pw.party.members.get('pane-test').stuckSince = 0;
    pw.party.evaluateWaiting();
    await sleep(1500);
    log('after wait', { waiting: pw.party.waiting, paused: pw.state.paused });
    pw.party.leave();
    await sleep(800);
    log('after leaving', { party: !!pw.party, overlay: await inOverlay(pw, `JSON.stringify({ button: !document.querySelector('[data-control="party"]').hidden, chat: !document.querySelector('#party-chat').hidden })`) });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
