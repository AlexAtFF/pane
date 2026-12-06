'use strict';
// Probe: chat replay for a Twitch past broadcast (providers/twitch/replay.js) and the step
// buttons' right-click menu (menu.js stepTemplate).
//   PANE_REPLAY_URL  a past broadcast (default: the one the other probes use)
// Checks: the chat button is offered for a recording; the panel opens and the video keeps its
// size; the replay's own player follows ours (position, pause, a seek, speed), is muted and at
// the lowest quality; messages appear and they are from where we are; closing puts the window
// back; the step menu's five choices, that picking one changes both buttons and the arrow keys.
// Screenshots: chat-1 (the panel), chat-2 (after a seek), step-1 (the buttons at 30).
const fs = require('fs');
const path = require('path');
const { sleep, log, shot, waitFor, hover } = require('./lib');

const URL = process.env.PANE_REPLAY_URL || 'https://www.twitch.tv/videos/2921546465?t=0h10m0s';
const out = process.env.PANE_PROBE_OUT || path.join(__dirname, 'out');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    await sleep(1000);
    pw.load(URL);
    await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.time > 1, 30000);
    await sleep(1500);
    const before = pw.win.getContentBounds();
    log('recording', { id: pw.state.id, t: Math.round(pw.state.time), chatAvailable: pw.state.chatAvailable, live: pw.state.isLive, video: pw.videoSize() });

    pw.toggleChat();
    const chat = () => pw.chatView && pw.chatView.webContents;
    const inChat = (js) => chat().executeJavaScript(js, true).catch((e) => `ERR ${e.message}`);
    const save = async (name) => {
      const image = await chat().capturePage().catch(() => null);
      if (image) fs.writeFileSync(path.join(out, `${name}.chat.png`), image.toPNG());
      shot(pw, name);
    };
    const stamps = () => inChat(`[...document.querySelectorAll('.video-chat__message-list-wrapper li, .video-chat__message-list-wrapper [role="listitem"]')].slice(-4).map((n) => n.textContent.replace(/\\s+/g, ' ').slice(0, 60))`);
    log('opened', { chatOpen: pw.chatOpen, url: pw.chatUrl, audioMuted: chat().isAudioMuted() });
    await waitFor(() => pw.replayState && pw.replayState.player && pw.replayState.messages > 0, 40000);
    await sleep(4000);
    const after = pw.win.getContentBounds();
    log('panel', { video: pw.videoSize(), grew: after.width - before.width, chatW: pw.chatW(), sameHeight: after.height === before.height });
    log('follow', { ours: Math.round(pw.state.time), replay: pw.replayState, drift: +(pw.replayState.at - pw.state.time).toFixed(1) });
    log('quality', await inChat(`(() => { const p = window.__paneReplay && window.__paneReplay.p; const q = p && p.getQuality(); return p ? { now: q && q.name, all: p.getQualities().map((x) => x.name), muted: p.isMuted() } : null; })()`));
    log('layout', await inChat(`(() => { const n = document.querySelector('.video-chat'); const b = n && n.getBoundingClientRect(); return b && { x: b.x, y: b.y, w: b.width, h: b.height, vw: innerWidth, vh: innerHeight, seen: [...document.querySelectorAll('body *')].filter((e) => getComputedStyle(e).visibility === 'visible' && !e.closest('.video-chat')).length }; })()`));
    log('last lines', await stamps());
    await save('chat-1');

    // ---- pause ----
    pw.player('pause');
    await sleep(3500);
    log('paused', { ours: pw.state.paused, replay: pw.replayState && pw.replayState.paused });
    pw.player('play');
    await sleep(3000);

    // ---- a seek far ahead ----
    pw.player('seek', 3600);
    await waitFor(() => Math.abs(pw.state.time - 3600) < 30 && !pw.state.buffering, 15000);
    await sleep(9000);
    log('seek', { ours: Math.round(pw.state.time), replay: pw.replayState && Math.round(pw.replayState.at), drift: pw.replayState && +(pw.replayState.at - pw.state.time).toFixed(1), paused: pw.replayState && pw.replayState.paused });
    log('lines after seek (should say about 1:00:xx)', await stamps());
    await save('chat-2');

    // ---- speed ----
    pw.player('setRate', 2);
    await sleep(8000);
    log('2x', { ours: Math.round(pw.state.time), rate: pw.state.rate, replayRate: await inChat('window.__paneReplay.p.getPlaybackRate()'), drift: pw.replayState && +(pw.replayState.at - pw.state.time).toFixed(1) });
    pw.player('setRate', 1);

    // ---- close ----
    pw.toggleChat();
    await sleep(1200);
    const closed = pw.win.getContentBounds();
    log('closed', { chatOpen: pw.chatOpen, view: !!pw.chatView, backToSize: closed.width === before.width && closed.height === before.height });

    // ---- the step buttons' menu ----
    const menu = require('../src/main/menu');
    const config = require('../src/main/config');
    const items = menu.stepTemplate();
    log('step menu', items.map((i) => `${i.label}${i.checked ? ' *' : ''}`));
    items.find((i) => i.label === '30 seconds').click();
    await sleep(600);
    await hover(pw, true);
    await sleep(500);
    const ui = (js) => pw.overlay.webContents.executeJavaScript(js, true).catch((e) => `ERR ${e.message}`);
    log('buttons', await ui(`[...document.querySelectorAll('[data-control="step-back"], [data-control="step-forward"]')].map((n) => ({ id: n.dataset.control, num: n.textContent.trim(), tip: (n.dataset.tip || (n.querySelector('[data-tip]') || {dataset:{}}).dataset.tip) }))`));
    shot(pw, 'step-1');
    const t0 = pw.state.time;
    await ui(`document.querySelector('[data-control="step-forward"]').click(); (document.querySelector('[data-control="step-forward"] button') || {click(){}}).click`);
    await sleep(2500);
    log('forward click', { moved: Math.round(pw.state.time - t0), setting: config.get().playback.seekStep, checkedNow: menu.stepTemplate().filter((i) => i.checked).map((i) => i.label) });
    menu.stepTemplate().find((i) => i.label === '1 minute').click();
    await sleep(600);
    log('one minute', await ui(`[...document.querySelectorAll('[data-control="step-back"], [data-control="step-forward"]')].map((n) => n.textContent.trim() + ' | ' + n.dataset.tip)`));
    await sleep(400);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
