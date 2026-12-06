'use strict';
// Probe: rewinding a live Twitch stream (providers/twitch/rewind.js).
//   PANE_PROBE_CHANNELS  channels to try, the first one that is live is used
// Checks: the broadcast's recording is found and the live stream gets a seek range as long as
// the stream has been on; stepping back loads the recording at that point as the same channel
// (live, behind, with speeds); stepping inside it; chat is then the recording's replay; the
// LIVE button goes back to the stream; pausing the stream and resuming carries on where it
// was paused; a seek to the end goes live. Screenshots: rewind-1 (live, with the bar),
// rewind-2 (five minutes back).
const { sleep, log, shot, waitFor, hover } = require('./lib');

const brief = (pw) => {
  const s = pw.state;
  return {
    id: s.id, live: s.isLive, head: s.liveHead, t: Math.round(s.time || 0), end: Math.round(s.seekEnd || 0), behind: Math.round((s.seekEnd || 0) - (s.time || 0)),
    paused: s.paused, rewound: s.rewound, rates: (s.rates || []).length, mode: pw.rewind && pw.rewind.mode, loading: s.loading, err: s.error,
  };
};

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    await sleep(1000);
    const candidates = (process.env.PANE_PROBE_CHANNELS || 'zackrawrr,sodapoppin,xqc,kaicenat,caseoh_,ludwig,moonmoon').split(',');
    let channel = null;
    for (const name of candidates) {
      pw.load(`https://www.twitch.tv/${name}`);
      if (await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.isLive, 14000)) {
        channel = name;
        break;
      }
      log('not live', name);
    }
    if (!channel) throw new Error('no live channel among candidates');
    const t0 = Date.now();
    const found = await waitFor(() => pw.rewind && !pw.rewind.looking, 30000);
    log('lookup', { channel, found, vod: pw.rewind && pw.rewind.vod, tookMs: Date.now() - t0, uptime: Math.round(pw.state.uptime) });
    if (!pw.rewind || !pw.rewind.vod) {
      await sleep(1500);
      log('no recording: the stream stays live only', brief(pw));
      return void app.quit();
    }
    await waitFor(() => pw.state.seekEnd > 0, 5000);
    await sleep(1500);
    log('live with a bar', brief(pw));
    await hover(pw, true);
    await sleep(500);
    shot(pw, 'rewind-1');

    // ---- back five minutes ----
    const want = pw.state.time - 300;
    pw.player('seekBy', -300);
    await sleep(300);
    log('while loading', { loading: pw.state.loading, mode: pw.rewind.mode });
    await waitFor(() => pw.state.ready && pw.state.rewound && !pw.state.paused && pw.state.time > 1, 30000);
    await sleep(3000);
    log('five minutes back', { ...brief(pw), off: Math.round(pw.state.time - want), title: pw.state.title, kind: pw.state.kind, chat: pw.state.chatAvailable });
    await hover(pw, true);
    await sleep(500);
    shot(pw, 'rewind-2');

    // ---- inside the recording: a step, a pause ----
    const before = pw.state.time;
    pw.player('seekBy', 60);
    await sleep(4000);
    log('forward a minute', { moved: Math.round(pw.state.time - before), mode: pw.rewind.mode });
    pw.player('pause');
    await sleep(2500);
    const held = pw.state.time;
    pw.player('play');
    await sleep(2500);
    log('pause and play', { stayedInRecording: pw.rewind.mode === 'vod', drift: Math.round(pw.state.time - held) });

    // ---- the recording grows while it plays ----
    const end0 = pw.state.seekEnd;
    await sleep(15000);
    log('recording grows', { grew: Math.round(pw.state.seekEnd - end0), behind: Math.round(pw.state.seekEnd - pw.state.time) });

    // ---- chat is the replay, not live chat ----
    pw.toggleChat();
    await sleep(600);
    log('chat while behind', { url: pw.chatUrl });
    pw.toggleChat();
    await sleep(1000);

    // ---- the LIVE button ----
    pw.player('goLive');
    await waitFor(() => pw.state.ready && !pw.state.rewound && pw.state.seekEnd > 0 && !pw.state.paused, 30000);
    await sleep(2500);
    log('live again', brief(pw));

    // ---- pause the stream, resume: carry on from there ----
    pw.player('pause');
    await sleep(32000);
    log('paused live', brief(pw));
    const pausedAt = pw.state.time;
    pw.player('toggle');
    await waitFor(() => pw.state.ready && pw.state.rewound && !pw.state.paused && pw.state.time > 1, 30000);
    await sleep(3000);
    log('resumed', { ...brief(pw), sincePause: Math.round(pw.state.time - pausedAt) });

    // ---- a seek to the end goes live ----
    pw.player('seek', pw.state.seekEnd - 3);
    await waitFor(() => pw.state.ready && !pw.state.rewound && !pw.state.paused, 30000);
    await sleep(2000);
    log('seek to the end', brief(pw));
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
