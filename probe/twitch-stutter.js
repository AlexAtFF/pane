'use strict';
// Probe: does a live Twitch stream play smoothly? Plays a live channel for PANE_STUTTER_SECS
// (default 70) with ad blocking as set by PANE_STUTTER_ADS ('on' default, 'off'), samples the
// <video> element 5x a second and reports: stalls (the picture's clock not moving), jumps,
// how often the element's source / ready state changed, what the page's console said (the ad
// script logs what it does) and how many playlist / segment requests failed.
const { sleep, log, waitFor, inPage } = require('./lib');
const config = require('../src/main/config');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    const adsOn = process.env.PANE_STUTTER_ADS !== 'off';
    config.set('blockAds', adsOn);
    await sleep(800);
    const said = [];
    const candidates = (process.env.PANE_PROBE_CHANNELS || 'zackrawrr,caseoh_,xqc,kaicenat,sodapoppin,moonmoon,ludwig,shroud,summit1g,lirik,cohhcarnage').split(',');
    let channel = null;
    const t0 = Date.now();
    const hookConsole = () => {
      pw.page.webContents.on('console-message', (_e, level, message) => {
        if (said.length < 400) said.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${String(message).slice(0, 160)}`);
      });
    };
    for (const name of candidates) {
      pw.load(`https://www.twitch.tv/${name}`);
      await sleep(300);
      hookConsole();
      if (await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.isLive, 15000)) {
        channel = name;
        break;
      }
    }
    if (!channel) throw new Error('no live channel among candidates');
    const failed = [];
    const counts = { m3u8: 0, seg: 0 };
    const ses = pw.page.webContents.session;
    ses.webRequest.onCompleted({ urls: ['*://*.ttvnw.net/*', '*://*.twitch.tv/*', '*://*.cloudfront.net/*', '*://*.akamaized.net/*'] }, (d) => {
      if (/\.m3u8/.test(d.url)) counts.m3u8 += 1;
      else if (/\.ts(\?|$)|\.mp4(\?|$)/.test(d.url)) counts.seg += 1;
      if (d.statusCode >= 400 && failed.length < 40) failed.push(`${d.statusCode} ${d.url.slice(0, 90)}`);
    });
    ses.webRequest.onErrorOccurred({ urls: ['*://*.ttvnw.net/*', '*://*.cloudfront.net/*', '*://*.akamaized.net/*'] }, (d) => {
      if (failed.length < 40) failed.push(`${d.error} ${d.url.slice(0, 90)}`);
    });
    const secs = Number(process.env.PANE_STUTTER_SECS) || 70;
    const samples = [];
    const end = Date.now() + secs * 1000;
    const inParty = process.env.PANE_STUTTER_PARTY === '1'; // host a watch party in this window (alone)
    if (inParty) manager.startParty(pw, 'Host');
    const waits = [];
    const sim = Number(process.env.PANE_STUTTER_SIM) || 0; // treat the stream as being in an ad break from 12 s on (vaft's own test switch)
    let simOn = false;
    const began = Date.now();
    while (Date.now() < end) {
      if (sim && !simOn && Date.now() - began > 12000) {
        simOn = true;
        await inPage(pw, `window.simulateAds && window.simulateAds(${sim}); 0`);
      }
      const v = JSON.parse(await inPage(pw, `(() => { const v = document.querySelector('video'); if (!v) return 'null'; const b = v.buffered; const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : {}; return JSON.stringify({ t: v.currentTime, rs: v.readyState, p: v.paused, src: (v.currentSrc || '').slice(-12), ahead: b.length ? b.end(b.length - 1) - v.currentTime : 0, w: v.videoWidth, dropped: q.droppedVideoFrames || 0, frames: q.totalVideoFrames || 0, vis: document.visibilityState }); })()`));
      if (pw.party && pw.party.waiting.length) waits.push(Date.now());
      samples.push({ at: Date.now(), ...(v || {}), st: { buffering: !!pw.state.buffering, loading: !!pw.state.loading, ad: !!(pw.state.ad && pw.state.ad.showing), q: pw.state.qualityLabel } });
      await sleep(200);
    }
    let stalls = 0;
    let stalled = 0;
    let longest = 0;
    let run = 0;
    let jumps = 0;
    const srcs = new Set();
    const widths = new Set();
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      srcs.add(b.src);
      widths.add(b.w);
      const wall = (b.at - a.at) / 1000;
      const moved = (b.t || 0) - (a.t || 0);
      if (moved < wall * 0.3) {
        if (!run) stalls += 1;
        run += wall;
        stalled += wall;
        longest = Math.max(longest, run);
      } else run = 0;
      if (moved > wall + 1.5 || moved < -0.5) jumps += 1;
    }
    const last = samples[samples.length - 1] || {};
    const first = samples[0] || {};
    log('twitch stutter', {
      channel,
      blockAds: adsOn,
      simulatedAdBreak: sim,
      inParty,
      samplesWithThePartyWaiting: waits.length,
      pausedSamples: samples.filter((x) => x.p).length,
      seconds: secs,
      stalls,
      stalledSeconds: +stalled.toFixed(1),
      longestStall: +longest.toFixed(1),
      jumps,
      sources: srcs.size,
      widths: [...widths],
      quality: last.st && last.st.q,
      bufferAhead: { min: +Math.min(...samples.map((s) => s.ahead || 0)).toFixed(1), avg: +(samples.reduce((n, s) => n + (s.ahead || 0), 0) / samples.length).toFixed(1) },
      frames: (last.frames || 0) - (first.frames || 0),
      dropped: (last.dropped || 0) - (first.dropped || 0),
      reportedBuffering: samples.filter((s) => s.st.buffering).length,
      reportedAd: samples.filter((s) => s.st.ad).length,
      visibility: last.vis,
      requests: counts,
      failed,
    });
    log('timeline (each second: clock advance in tenths, * = stalled)', samples.filter((_, i) => i % 5 === 0).map((s, i, arr) => (i ? Math.round(((s.t || 0) - (arr[i - 1].t || 0)) * 10) : 0)).join(' '));
    log('page said', said.slice(0, 60));
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
