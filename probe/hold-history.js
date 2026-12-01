'use strict';
// Probe: click-and-hold for 2x, and the history page's two side-by-side columns.
const path = require('path');
const { sleep, log, waitFor, hover, inOverlay, inPage, shot } = require('./lib');

const PRESS = (type) => `(() => {
  const s = document.querySelector('#surface');
  const r = s.getBoundingClientRect();
  s.dispatchEvent(new PointerEvent('${type}', { bubbles: true, clientX: r.width * 0.3, clientY: r.height * 0.4, screenX: 300, screenY: 300, button: 0, buttons: ${type === 'pointerup' ? 0 : 1}, pointerId: 3 }));
  ${type === 'pointerup' ? "s.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: r.width * 0.3, clientY: r.height * 0.4 }));" : ''}
  return 0;
})()`;

module.exports = async ({ app, manager }) => {
  try {
    const history = require(path.join(app.getAppPath(), 'src', 'main', 'history.js'));
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s');
    await waitFor(() => pw.state.ready && !pw.state.paused && !(pw.state.ad && pw.state.ad.showing) && pw.state.time > 30, 45000);
    await sleep(1500);
    pw.player('setRate', 1.05);
    await sleep(1200);
    const rate = () => inPage(pw, `document.querySelector('#movie_player video').playbackRate`);

    // ---- hold ----
    await inOverlay(pw, PRESS('pointerdown'));
    await sleep(300);
    const before = { rate: await rate(), badge: await inOverlay(pw, `document.body.classList.contains('rate-held')`) };
    await sleep(600);
    const t0 = pw.state.time;
    const during = { rate: await rate(), badge: await inOverlay(pw, `document.body.classList.contains('rate-held')`) };
    shot(pw, 'hold-2x');
    await sleep(2000);
    const advanced = Math.round((pw.state.time - t0) * 10) / 10;
    await inOverlay(pw, PRESS('pointerup'));
    await sleep(900);
    const after = { rate: await rate(), stored: pw.rate, paused: pw.state.paused, badge: await inOverlay(pw, `document.body.classList.contains('rate-held')`) };
    log('hold', { at300ms: before, held: during, secondsIn2s: advanced, released: after });

    // a quick click still pauses
    await inOverlay(pw, PRESS('pointerdown'));
    await sleep(120);
    await inOverlay(pw, PRESS('pointerup'));
    await sleep(900);
    log('quick click', { paused: pw.state.paused, rate: await rate() });
    pw.player('play');

    // ---- history: two columns ----
    const now = Date.now();
    for (let i = 0; i < 6; i++) history.touch('youtube', { id: ['aqz-KE-bpKQ', 'YE7VzlLtp-4', 'jNQXAC9IVRw', 'dQw4w9WgXcQ', '9bZkp7q19f0', 'kJQP7kiw5Fk'][i], kind: 'video', title: `YouTube video ${i + 1}`, subtitle: 'Some channel', duration: 600, position: 60 * i, thumb: `https://i.ytimg.com/vi/${['aqz-KE-bpKQ', 'YE7VzlLtp-4', 'jNQXAC9IVRw', 'dQw4w9WgXcQ', '9bZkp7q19f0', 'kJQP7kiw5Fk'][i]}/mqdefault.jpg` }, { bump: true });
    for (const [i, login] of ['xqc', 'kaicenat', 'summit1g'].entries()) history.touch('twitch', { id: `channel:${login}`, kind: 'channel', title: login, subtitle: 'Just Chatting', live: true }, { bump: true });
    void now;
    pw.unload();
    await sleep(800);
    pw.toOverlay('ui', { action: 'history' });
    await sleep(1200);
    const layout = await inOverlay(
      pw,
      `JSON.stringify([...document.querySelectorAll('.h-col')].map((c) => { const r = c.getBoundingClientRect(); return { site: c.querySelector('.h-col-name').textContent, count: c.querySelector('.h-col-count').textContent, rows: c.querySelectorAll('.h-row').length, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width) }; }))`,
    );
    log('history columns @960', JSON.parse(layout));
    shot(pw, 'history-cols');
    pw.win.setContentSize(560, 315);
    await sleep(800);
    log('history columns @560', JSON.parse(await inOverlay(pw, `JSON.stringify([...document.querySelectorAll('.h-col')].map((c) => { const r = c.getBoundingClientRect(); return { site: c.querySelector('.h-col-name').textContent, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }))`)));
    // remove one from Twitch: only that column changes
    pw.win.setContentSize(1280, 720);
    history.remove('twitch', 'channel:xqc');
    await sleep(800);
    log('after removing a Twitch entry', JSON.parse(await inOverlay(pw, `JSON.stringify([...document.querySelectorAll('.h-col')].map((c) => c.querySelector('.h-col-name').textContent + ':' + c.querySelectorAll('.h-row').length))`)));
    shot(pw, 'history-cols-1280');
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
