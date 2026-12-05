'use strict';
// Probe: video files from this PC (the "file" provider, src/main/media.js).
//   PANE_ANY_DIR   a folder of test files, made with FFmpeg (see the commands in CLAUDE.md):
//                  t.mp4 t.mov t.mkv t.webm (play as they are), t.avi t.wmv t-ac3.mkv (need FFmpeg)
//   PANE_NO_FFMPEG=1  behave like a PC without FFmpeg: the last three must show a message
// For each file: it opens, has a picture and the right length, plays (the clock moves), a seek
// lands where asked, pause holds, the name is the file's; then: volume past 100% is really
// boosted, the history entry carries the path and reopens at the saved position, a file that
// is gone says so, a file is refused from another PC and inside a pane:// link, several
// files queue, and nothing is left running (FFmpeg) at the end.
const fs = require('fs');
const path = require('path');
const { sleep, log, waitFor, shot } = require('./lib');
const providers = require('../src/main/providers');
const history = require('../src/main/history');

const DIR = process.env.PANE_ANY_DIR;

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    const page = (js) => pw.page.webContents.executeJavaScript(js, true).catch((e) => `ERR ${e.message}`);
    const results = [];
    for (const name of ['t.mp4', 't.mov', 't.mkv', 't.webm', 't.avi', 't.wmv', 't-ac3.mkv']) {
      const file = path.join(DIR, name);
      if (!fs.existsSync(file)) {
        log('missing test file', name);
        continue;
      }
      const started = Date.now();
      const ok = pw.load(file);
      const ready = await waitFor(() => pw.state.ready || pw.state.error, 30000, 100);
      const r = { name, ok, ready: !!pw.state.ready, ms: Date.now() - started, error: pw.state.error || null };
      if (pw.state.ready) {
        await waitFor(() => pw.state.time > 0.5, 8000, 100);
        const s = pw.state;
        Object.assign(r, { title: s.title, sub: s.subtitle, w: s.width, h: s.height, duration: Math.round(s.duration * 10) / 10, mode: await page('document.getElementById("v").currentSrc.split("/")[3]') });
        const t0 = pw.state.time;
        await sleep(1500);
        r.moved = Math.round((pw.state.time - t0) * 10) / 10;
        pw.player('seek', 12);
        await waitFor(() => Math.abs(pw.state.time - 12) < 1.5 && !pw.state.buffering, 15000, 100);
        r.afterSeek = Math.round(pw.state.time * 10) / 10;
        await sleep(1200);
        r.playsAfterSeek = pw.state.time > r.afterSeek + 0.5;
        pw.player('seekBy', -5);
        await sleep(1500);
        r.afterBack = Math.round(pw.state.time * 10) / 10;
        pw.player('pause');
        await sleep(600);
        const p0 = pw.state.time;
        await sleep(900);
        r.pauseHolds = pw.state.paused && Math.abs(pw.state.time - p0) < 0.05;
        pw.player('setRate', 2);
        pw.player('play');
        await sleep(1500);
        r.rate = pw.state.rate;
        pw.player('setRate', 1);
        shot(pw, `file-${name.replace(/\W/g, '-')}`);
      }
      results.push(r);
      log('file', r);
    }

    // ---- volume past 100% (a file is streamed through Pane's own page, so the boost works) ----
    if (fs.existsSync(path.join(DIR, 't.mp4'))) {
      pw.load(path.join(DIR, 't.mp4'));
      await waitFor(() => pw.state.ready && pw.state.time > 0.3, 20000, 100);
      pw.player('setVolume', 1.4);
      await sleep(900);
      log('boost', { reported: pw.state.volume });

      // ---- history: the entry has the path; opening it resumes ----
      pw.player('seek', 14);
      await sleep(1500);
      pw.unload();
      await sleep(500);
      const entry = history.list('file')[0];
      log('history entry', entry && { id: entry.id, title: entry.title, link: entry.link, position: entry.position, duration: entry.duration, thumb: !!entry.thumb });
      const cfg = require('../src/main/config').get();
      log('resume setting', cfg.history && cfg.history.resume);
    }

    // ---- what must be refused ----
    const mp4 = path.join(DIR, 't.mp4');
    log('refused', {
      fromAnotherPc: providers.parse(mp4, { remote: true }),
      strict: providers.parse(mp4, { strict: true }),
      notAVideo: providers.parse(path.join(DIR, 'notes.txt')),
      gone: providers.parse(path.join(DIR, 'nothing-here.mp4')),
      plain: !!providers.parse(mp4),
      fileUrl: !!providers.parse(`file:///${mp4.replace(/\\/g, '/')}`),
      quoted: !!providers.parse(`"${mp4}"`),
    });

    // ---- several files: the first plays, the rest queue ----
    const names = ['t.mp4', 't.mkv', 't.webm'].map((n) => path.join(DIR, n)).filter((f) => fs.existsSync(f));
    const { commands } = require('../src/main/commands');
    names.forEach((input, i) => (i === 0 ? commands.open(pw, { input }, manager) : commands['queue:add'](pw, { input }, manager)));
    await waitFor(() => pw.state.ready, 20000, 100);
    log('queue', { playing: pw.state.title, queued: pw.queueState().map((q) => q.title) });
    pw.playNext(0);
    await waitFor(() => pw.state.ready && pw.state.title === 't', 20000, 100);
    await sleep(800);
    log('next', { playing: pw.source.link, left: pw.queue.length });
    pw.toOverlay('ui', { action: 'history' });
    await sleep(1500);
    shot(pw, 'file-history');
    pw.unload();
    await sleep(1200);
    const { execSync } = require('child_process');
    let left = '';
    try {
      left = execSync('tasklist /FI "IMAGENAME eq ffmpeg.exe" /NH', { encoding: 'utf8' });
    } catch {}
    log('ffmpeg left running', /ffmpeg\.exe/i.test(left) ? left.trim() : 'none');
    log('done', results.map((r) => `${r.name}:${r.ready ? 'ok' : 'no'}`).join(' '));
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
