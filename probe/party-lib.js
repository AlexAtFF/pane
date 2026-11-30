'use strict';
// Shared helpers for the two-Pane watch party probe (party-host.js + party-guest.js).
// The two Panes run as separate processes (separate PANE_DATA_DIR) and talk through files
// in PANE_PARTY_DIR: each writes a stream of player samples, the host writes commands for
// the guest. Both use Date.now(), which is the same clock on one PC.
const fs = require('fs');
const path = require('path');

const dir = process.env.PANE_PARTY_DIR;
fs.mkdirSync(dir, { recursive: true });
const file = (name) => path.join(dir, name);

function sampler(pw, who) {
  const out = file(`${who}-samples.jsonl`);
  const events = file(`${who}-events.jsonl`);
  // Everything the party shows in this window's overlay.
  const real = pw.toOverlay.bind(pw);
  pw.toOverlay = (channel, data) => {
    if (/^party|^toast$|^queue$/.test(channel)) fs.appendFileSync(events, `${JSON.stringify({ at: Date.now(), channel, data })}\n`);
    return real(channel, data);
  };
  return setInterval(() => {
    const s = pw.state || {};
    const p = pw.party;
    fs.appendFileSync(
      out,
      `${JSON.stringify({
        at: Date.now(),
        id: s.id || null,
        t: typeof s.time === 'number' ? Math.round(s.time * 100) / 100 : null,
        paused: !!s.paused,
        ready: !!s.ready,
        err: s.error || null,
        ad: !!(s.ad && s.ad.showing),
        rate: s.rate,
        stored: pw.rate,
        party: p ? { connected: p.connected, members: p.memberList.map((m) => m.name), waiting: p.isHost ? p.waiting : p.remote && p.remote.waiting } : null,
        queue: pw.queue.map((q) => q.source.id),
      })}\n`,
    );
  }, 250);
}

const write = (name, data) => fs.writeFileSync(file(name), JSON.stringify(data));
const read = (name) => {
  try {
    return JSON.parse(fs.readFileSync(file(name), 'utf8'));
  } catch {
    return null;
  }
};
const lines = (name) => {
  try {
    return fs
      .readFileSync(file(name), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

module.exports = { dir, file, sampler, write, read, lines };
