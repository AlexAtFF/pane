'use strict';
// Probe: click and hold for 2x, drag up/down to change the held speed, drag right to lock it,
// a click unlocks; a quick click still pauses.
const { sleep, log, waitFor, inOverlay, inPage, shot } = require('./lib');

const ev = (type, x, y, extra = '') => `(() => {
  const s = document.querySelector('#surface');
  s.dispatchEvent(new PointerEvent('${type}', { bubbles: true, clientX: ${x}, clientY: ${y}, screenX: ${x}, screenY: ${y}, button: 0, buttons: ${type === 'pointerup' ? 0 : 1}, pointerId: 3 ${extra} }));
  ${type === 'pointerup' ? `s.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: ${x}, clientY: ${y} }));` : ''}
  return 0;
})()`;

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s');
    await waitFor(() => pw.state.ready && !pw.state.paused && !(pw.state.ad && pw.state.ad.showing) && pw.state.time > 30, 45000);
    await sleep(1200);
    pw.player('setRate', 1.1);
    await sleep(800);
    const rate = () => inPage(pw, `document.querySelector('#movie_player video').playbackRate`);
    const badge = () => inOverlay(pw, `JSON.stringify({ text: document.querySelector('.hold-value').textContent, held: document.body.classList.contains('rate-held'), ready: document.body.classList.contains('rate-lock-ready'), locked: document.body.classList.contains('rate-locked') })`).then(JSON.parse);
    const X = 400;
    const Y = 250;

    // 1. plain hold: 2x, back to 1.1 on release
    await inOverlay(pw, ev('pointerdown', X, Y));
    await sleep(600);
    log('1 held', { rate: await rate(), badge: await badge() });
    await inOverlay(pw, ev('pointerup', X, Y));
    await sleep(700);
    log('1 released', { rate: await rate(), stored: pw.rate, paused: pw.state.paused });

    // 2. hold, drag up 60px (+0.5), then down 130px from start (-1.25)
    await inOverlay(pw, ev('pointerdown', X, Y));
    await sleep(600);
    for (let dy = 0; dy <= 60; dy += 10) await inOverlay(pw, ev('pointermove', X, Y - dy));
    await sleep(500);
    log('2 dragged up 60px', { rate: await rate(), badge: await badge() });
    for (let dy = 60; dy >= -130; dy -= 10) await inOverlay(pw, ev('pointermove', X, Y - dy));
    await sleep(500);
    log('2 dragged down to +130px', { rate: await rate(), badge: await badge() });
    await inOverlay(pw, ev('pointerup', X, Y + 130));
    await sleep(700);
    log('2 released', { rate: await rate(), stored: pw.rate, paused: pw.state.paused });

    // 3. hold, drag up 30px (2.25... rounds to 2.25) and right 100px: lock; let go: speed stays
    await inOverlay(pw, ev('pointerdown', X, Y));
    await sleep(600);
    for (let i = 1; i <= 10; i++) await inOverlay(pw, ev('pointermove', X + i * 10, Y - i * 3));
    await sleep(300);
    log('3 lock ready', { badge: await badge() });
    shot(pw, 'hold-lock-ready');
    await inOverlay(pw, ev('pointerup', X + 100, Y - 30));
    await sleep(1500);
    log('3 locked after letting go', { rate: await rate(), stored: pw.rate, paused: pw.state.paused, badge: await badge() });
    shot(pw, 'hold-locked');

    // 4. a click unlocks (and doesn't pause)
    await inOverlay(pw, ev('pointerdown', X, Y));
    await sleep(100);
    await inOverlay(pw, ev('pointerup', X, Y));
    await sleep(800);
    log('4 click unlocked', { rate: await rate(), paused: pw.state.paused, badge: await badge() });

    // 5. lock again, then pick a speed with the slider's command: the lock ends, the new speed stays
    await inOverlay(pw, ev('pointerdown', X, Y));
    await sleep(600);
    for (let i = 1; i <= 10; i++) await inOverlay(pw, ev('pointermove', X + i * 10, Y));
    await inOverlay(pw, ev('pointerup', X + 100, Y));
    await sleep(500);
    pw.player('setRate', 1.5);
    await sleep(800);
    log('5 speed picked while locked', { rate: await rate(), stored: pw.rate, heldFrom: pw.heldFrom, badge: await badge() });

    // 6. quick click still pauses
    await inOverlay(pw, ev('pointerdown', X, Y));
    await sleep(100);
    await inOverlay(pw, ev('pointerup', X, Y));
    await sleep(800);
    log('6 quick click', { paused: pw.state.paused });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
