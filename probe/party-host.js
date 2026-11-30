'use strict';
// Probe, host side of the watch party test: two real Panes connected through the real
// peer-to-peer service. Run party-guest.js at the same time with the same PANE_PARTY_DIR
// (and a different PANE_DATA_DIR). The host drives; each step checks the guest's samples.
const { sleep, log, waitFor } = require('./lib');
const P = require('./party-lib');

const A = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=60s';
const B = 'https://www.youtube.com/watch?v=YE7VzlLtp-4';
const C = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

module.exports = async ({ app, manager }) => {
  const results = {};
  let n = 0;
  const guest = () => {
    const all = P.lines('guest-samples.jsonl');
    return all[all.length - 1] || {};
  };
  const command = async (c) => {
    n += 1;
    P.write('cmd.json', { n, ...c });
    await waitFor(() => (P.read('ack.json') || {}).n >= n, 15000, 150);
  };
  /** Wait until the guest matches; returns how long it took (ms) or null. */
  const until = async (test, ms = 10000) => {
    const t0 = Date.now();
    const ok = await waitFor(() => test(guest()), ms, 150);
    return ok ? Date.now() - t0 : null;
  };
  const gap = () => {
    const g = guest();
    const h = pw.state;
    if (g.t === null || h.time === undefined) return null;
    // the guest sample is up to 250 ms old: bring the host's time to the same moment
    const hostThen = h.time - (h.paused ? 0 : ((Date.now() - g.at) / 1000) * (h.rate || 1));
    return Math.round((g.t - hostThen) * 100) / 100;
  };
  let pw;
  try {
    pw = manager.activeWindow();
    pw.audio.muted = true;
    P.sampler(pw, 'host');
    pw.load(A);
    await waitFor(() => pw.state.ready && !pw.state.paused && !(pw.state.ad && pw.state.ad.showing) && pw.state.time > 60, 45000);

    manager.startParty(pw, 'Host');
    await waitFor(() => pw.party && pw.party.connected, 30000);
    P.write('invite.json', { invite: pw.party.invite() });
    log('party started', { invite: pw.party.invite() });

    // 1. guest joins: same video, in step
    results.join = await until((g) => g.id === 'aqz-KE-bpKQ' && g.ready && !g.paused, 60000);
    await sleep(4000);
    results.joinGap = gap();
    results.members = pw.party.memberList.map((m) => m.name);

    // 2. host pauses / plays
    pw.player('toggle');
    results.hostPause = await until((g) => g.paused);
    await sleep(800);
    results.pausedGap = gap();
    pw.player('toggle');
    results.hostPlay = await until((g) => !g.paused);

    // 3. host seeks
    pw.player('seek', 300);
    results.hostSeek = await until((g) => Math.abs(g.t - 300) < 6 && !g.paused);
    await sleep(3000);
    results.seekGap = gap();
    pw.player('seekBy', -5);
    await sleep(3000);
    results.stepGap = gap();

    // 4. speed
    pw.player('setRate', 1.05);
    results.hostRate = await until((g) => Math.abs(g.stored - 1.05) < 0.001);
    await sleep(3000);
    results.rateGap = gap();

    // 5. guest pauses, seeks, plays
    await command({ op: 'player', name: 'toggle' });
    results.guestPause = await (async () => { const t0 = Date.now(); return (await waitFor(() => pw.state.paused, 8000, 100)) ? Date.now() - t0 : null; })();
    await command({ op: 'player', name: 'seek', arg: 200 });
    results.guestSeek = await (async () => { const t0 = Date.now(); return (await waitFor(() => Math.abs(pw.state.time - 200) < 3, 8000, 100)) ? Date.now() - t0 : null; })();
    await command({ op: 'player', name: 'toggle' });
    results.guestPlay = await (async () => { const t0 = Date.now(); return (await waitFor(() => !pw.state.paused, 8000, 100)) ? Date.now() - t0 : null; })();
    await sleep(3000);
    results.afterGuestGap = gap();

    // 6. drift: the guest falls 4 s behind by itself, and catches up
    await command({ op: 'drift', by: -4 });
    await sleep(800);
    results.driftBefore = gap();
    results.driftFixed = await until(() => Math.abs(gap()) < 0.6, 12000);
    results.driftAfter = gap();
    // a small drift, fixed by a speed nudge
    await command({ op: 'drift', by: -1 });
    await sleep(600);
    results.smallDriftBefore = gap();
    results.smallDriftFixed = await until(() => Math.abs(gap()) < 0.3, 15000);
    await sleep(2000);
    results.smallDriftAfter = { gap: gap(), guestRate: guest().rate, guestStored: guest().stored };

    // 7. someone is stuck: everyone waits, then carries on
    await command({ op: 'stuck', ms: 5000 });
    results.waitStarted = await (async () => { const t0 = Date.now(); return (await waitFor(() => pw.party.waiting.includes('Guest') && pw.state.paused, 6000, 100)) ? Date.now() - t0 : null; })();
    results.waitEnded = await (async () => { const t0 = Date.now(); return (await waitFor(() => !pw.party.waiting.length && !pw.state.paused, 15000, 100)) ? Date.now() - t0 : null; })();
    await sleep(3000);
    results.afterWaitGap = gap();

    // 8. chat and reactions both ways
    await command({ op: 'chat', text: 'hi from guest' });
    pw.party.say('hi from host');
    pw.party.react('🔥');
    await command({ op: 'react', emoji: '😂' });
    await sleep(1500);
    const ev = (who, ch) => P.lines(`${who}-events.jsonl`).filter((e) => e.channel === ch).map((e) => e.data);
    results.chat = { host: ev('host', 'party-chat').map((m) => `${m.from}: ${m.text}`), guest: ev('guest', 'party-chat').map((m) => `${m.from}: ${m.text}`) };
    results.reactions = { host: ev('host', 'party-react').map((r) => `${r.from} ${r.emoji}`), guest: ev('guest', 'party-react').map((r) => `${r.from} ${r.emoji}`) };

    // 9. queue: the guest adds, the host's queue has it, the guest sees it
    await command({ op: 'queue', link: C });
    await sleep(2500);
    results.queue = { host: pw.queue.map((q) => q.title), guest: guest().queue };

    // 10. change video together
    pw.load(B);
    results.videoChange = await until((g) => g.id === 'YE7VzlLtp-4' && g.ready && !g.paused, 40000);
    await sleep(4000);
    results.videoGap = gap();
    results.rateKept = { host: pw.rate, guest: guest().stored };

    // 11. guest leaves
    await command({ op: 'leave' });
    await sleep(2000);
    results.afterLeave = pw.party ? pw.party.memberList.map((m) => m.name) : 'no party';
    await command({ op: 'quit' });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  log('party results', results);
  if (pw && pw.party) pw.party.leave();
  await sleep(500);
  app.quit();
};
