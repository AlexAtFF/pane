'use strict';
// Probe, guest side of the watch party test. Start party-host.js first (same PANE_PARTY_DIR).
// Joins the invite the host writes, then carries out the host's numbered commands.
const { sleep, log, waitFor } = require('./lib');
const P = require('./party-lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    P.sampler(pw, 'guest');
    await waitFor(() => !!P.read('invite.json'), 90000, 300);
    const { invite } = P.read('invite.json');
    manager.joinParty(pw, invite, 'Guest');
    log('joining', invite);
    let done = 0;
    for (;;) {
      await sleep(150);
      const c = P.read('cmd.json');
      if (!c || c.n <= done) continue;
      done = c.n;
      log('cmd', c);
      if (c.op === 'quit') break;
      if (c.op === 'player') pw.player(c.name, c.arg);
      if (c.op === 'drift') pw.player('seek', (pw.state.time || 0) + c.by, { fromParty: true });
      if (c.op === 'stuck') {
        const party = pw.party;
        const real = party.selfStuck.bind(party);
        party.selfStuck = () => true;
        setTimeout(() => {
          party.selfStuck = real;
        }, c.ms);
      }
      if (c.op === 'queue') pw.enqueue(c.link);
      if (c.op === 'chat') pw.party.say(c.text);
      if (c.op === 'react') pw.party.react(c.emoji);
      if (c.op === 'leave') pw.party.leave();
      P.write('ack.json', { n: c.n });
    }
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
