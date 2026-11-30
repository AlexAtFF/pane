'use strict';
// Probe: dragging the speed slider is smooth. Drags it across and back at 60 steps a second
// (as a hand would), in a watch party (so the "X set speed" note is live too), and records on
// every frame: where the slider sits, where its thumb is against the pointer, and the number.
// Smooth = the slider never moves sideways, the thumb stays under the pointer, the number
// never jumps back, and the party hears only where the drag ended.
const { sleep, log, waitFor, hover, inOverlay } = require('./lib');

const DRAG = `(async () => {
  const slider = document.querySelector('.speed-slider');
  slider.setPointerCapture = () => {};
  const value = document.querySelector('.speed-value');
  const one = document.querySelector('.speed-one');
  const thumb = document.querySelector('.speed-thumb');
  const right = document.querySelector('[data-slot="right"]');
  const frames = [];
  const fire = (type, x) => {
    const r = slider.getBoundingClientRect();
    slider.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: r.top + r.height / 2, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 7 }));
  };
  const r0 = slider.getBoundingClientRect();
  const path = [];
  for (let i = 0; i <= 90; i++) path.push(r0.left + r0.width * (0.15 + 0.7 * (i / 90))); // across...
  for (let i = 90; i >= 0; i--) path.push(r0.left + r0.width * (0.15 + 0.7 * (i / 90))); // ...and back
  fire('pointerdown', path[0]);
  for (const x of path) {
    fire('pointermove', x);
    await new Promise((res) => requestAnimationFrame(() => res()));
    const s = slider.getBoundingClientRect();
    const t = thumb.getBoundingClientRect();
    frames.push({ x: Math.round(x), sliderLeft: Math.round(s.left * 10) / 10, oneLeft: Math.round(one.getBoundingClientRect().left * 10) / 10, thumbOff: Math.round((t.left + t.width / 2 - x) * 10) / 10, label: value.textContent, rightEdge: Math.round(right.getBoundingClientRect().right) });
    await new Promise((res) => setTimeout(res, 16));
  }
  fire('pointerup', path[path.length - 1]);
  return frames;
})()`;

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    const w = Number(process.env.PANE_DRAG_WIDTH) || 1600;
    pw.win.setContentSize(w, Math.round((w * 9) / 16));
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=60s');
    await waitFor(() => pw.state.ready && !pw.state.paused && !(pw.state.ad && pw.state.ad.showing) && pw.state.time > 60, 45000);
    manager.startParty(pw, 'Jordan');
    await waitFor(() => pw.party && pw.party.connected, 30000);
    pw.party.members.set('pane-test', { name: 'Sam', stuckSince: 0 });
    pw.party.refreshMembers();
    // count what the party sends about speed
    const sent = [];
    const realSend = pw.party.send.bind(pw.party);
    pw.party.send = (to, msg, except) => {
      if (msg && (msg.type === 'note' || (msg.type === 'state' && sent.length && sent[sent.length - 1].rate !== msg.rate) || (msg.type === 'state' && !sent.length))) sent.push({ type: msg.type, text: msg.text, rate: msg.rate });
      return realSend(to, msg, except);
    };
    await sleep(1500);
    await hover(pw, true);
    await inOverlay(pw, `document.body.classList.add('ui'); 0`);
    const frames = await inOverlay(pw, DRAG);
    await sleep(1500);
    const uniq = (k) => [...new Set(frames.map((f) => f[k]))];
    const num = (l) => parseFloat(String(l));
    let backJumps = 0;
    for (let i = 2; i < frames.length; i++) {
      const forward = i < frames.length / 2;
      const d = num(frames[i].label) - num(frames[i - 1].label);
      if ((forward && d < -0.001) || (!forward && d > 0.001)) backJumps += 1;
    }
    const offs = frames.map((f) => Math.abs(f.thumbOff));
    log('drag', {
      frames: frames.length,
      sliderPositions: uniq('sliderLeft'),
      oneMarkPositions: uniq('oneLeft'),
      rightEdges: uniq('rightEdge'),
      thumbVsPointer: { max: Math.max(...offs), avg: Math.round((offs.reduce((a, b) => a + b, 0) / offs.length) * 10) / 10 },
      numberJumpsBack: backJumps,
      labels: `${frames[0].label} ... ${frames[Math.floor(frames.length / 2)].label} ... ${frames[frames.length - 1].label}`,
      finalRate: { player: pw.state.rate, stored: pw.rate },
      partyMessages: sent.filter((m) => m.type === 'note').map((m) => m.text),
    });
    pw.party.leave();
    await sleep(500);
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
