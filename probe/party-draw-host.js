'use strict';
// Probe, host side: the party panel slides out beside the video (the video keeps its place and
// size) and drawing on the video reaches the other Pane. Run party-draw-guest.js alongside with
// the same PANE_PARTY_DIR and its own PANE_DATA_DIR / PANE_PROBE_OUT (start this one first).
const { sleep, log, waitFor } = require('./lib');
const P = require('./party-lib');
const D = require('./party-draw-lib');

const A = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=60s';

module.exports = async ({ app, manager }) => {
  let n = 0;
  const ask = async (c, ms = 15000) => {
    n += 1;
    P.write('cmd.json', { n, ...c });
    await waitFor(() => (P.read('ack.json') || {}).n >= n, ms, 150);
    return (P.read('ack.json') || {}).result;
  };
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    pw.load(A);
    await waitFor(() => pw.state.ready && !pw.state.paused && pw.state.time > 60, 45000);
    await sleep(800);
    const before = D.geometry(pw);
    log('before party', before);

    // Watch the window in screen pixels while the panel slides out: only the width may change.
    const drag = require('../src/main/native-drag');
    const frames = [];
    const watch = setInterval(() => frames.push(drag.pixelRect(pw.win)), 4);
    manager.startParty(pw, 'Host');
    await sleep(80);
    log('mid-slide', D.geometry(pw));
    await sleep(400);
    clearInterval(watch);
    const uniq = (k) => [...new Set(frames.filter(Boolean).map((f) => f[k]))];
    log('slide in pixels', { frames: frames.length, x: uniq('x'), y: uniq('y'), height: uniq('height'), widths: uniq('width').length });
    const opened = D.geometry(pw);
    log('panel open', opened, {
      videoSame: opened.video.w === before.video.w && opened.video.h === before.video.h,
      xSame: opened.win.x === before.win.x && opened.win.y === before.win.y,
      grewBy: opened.win.w - before.win.w,
    });
    await waitFor(() => pw.party && pw.party.connected, 30000);
    P.write('invite.json', { invite: pw.party.invite() });
    const joined = await ask({ op: 'wait-joined' }, 90000);
    log('guest joined', joined);
    await waitFor(() => pw.party.memberList.length === 2, 10000);
    await sleep(1500);

    // pick the pen from the tool drop-down, draw a line across the upper left
    const pickTool = async (i) => {
      await D.inSide(pw, `document.querySelector('#tb-tool').click()`);
      await sleep(150);
      const rows = await D.inSide(pw, `[...document.querySelectorAll('#dd .dd-row')].map((r) => r.textContent).join(' / ')`);
      await D.inSide(pw, `document.querySelectorAll('#dd .dd-row')[${i}].click()`);
      await sleep(250);
      return rows;
    };
    const setSize = async (v) => {
      await D.inSide(pw, `document.querySelector('#tb-size').click()`);
      await sleep(150);
      await D.inSide(pw, `(() => { const s = document.querySelector('#dd .dd-slider'); s.value = '${v}'; s.dispatchEvent(new Event('input')); return 0; })()`);
      await sleep(300);
      await D.inSide(pw, `document.querySelector('#tb-size').click()`);
    };
    const toolRows = await pickTool(0);
    log('pen from drop-down', { rows: toolRows }, pw.drawTool, { bodyDrawing: await require('./lib').inOverlay(pw, `document.body.classList.contains('drawing')`) });
    await D.stroke(pw, [0.1, 0.2], [0.4, 0.3]);
    await sleep(600);
    log('host ink', await D.inked(pw));
    log('guest ink after host stroke', await ask({ op: 'inked' }));

    // the guest draws in yellow at the lower right
    await ask({ op: 'draw', color: '#ffd43b', from: [0.6, 0.7], to: [0.9, 0.8] });
    await sleep(800);
    log('host ink after guest stroke', await D.inked(pw));

    // chat from the panel's box
    // Shift+Enter makes a new line in the box; Enter sends both lines
    pw.sideView.webContents.focus();
    await D.inSide(pw, `document.querySelector('#say').focus()`);
    for (const ch of 'look at') pw.sideView.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    pw.sideView.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return', modifiers: ['shift'] });
    pw.sideView.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers: ['shift'] });
    pw.sideView.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return', modifiers: ['shift'] });
    for (const ch of 'this') pw.sideView.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    await sleep(200);
    log('box before Enter', JSON.stringify(await D.inSide(pw, `document.querySelector('#say').value`)), 'height', await D.inSide(pw, `document.querySelector('#say').offsetHeight`));
    pw.sideView.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    pw.sideView.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    pw.sideView.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await sleep(800);
    log('guest panel chat', JSON.stringify(await ask({ op: 'chat-text' })), 'box after', JSON.stringify(await D.inSide(pw, `document.querySelector('#say').value`)));
    await D.composite(pw, 'draw-host');
    await sleep(500);

    // ---- eraser: wipe across the middle of the red line ----
    await pickTool(2);
    log('eraser tool', pw.drawTool);
    const redBefore = await D.inked(pw);
    await D.stroke(pw, [0.25, 0.15], [0.25, 0.35]);
    await sleep(700);
    log('after erasing', { host: await D.inked(pw), guest: await ask({ op: 'inked' }), before: redBefore.n });

    // ---- thick highlighter, then the thinnest pen ----
    await pickTool(1);
    await setSize(1000);
    log('marker tool, huge', pw.drawTool);
    const m0 = await ask({ op: 'inked' });
    await D.stroke(pw, [0.1, 0.9], [0.4, 0.9]);
    await sleep(700);
    const m1 = await ask({ op: 'inked' });
    log('highlighter on guest', { addedAlpha: m1.alphaSum - m0.alphaSum, addedSolid: m1.n - m0.n });
    // the huge one wipes most of the picture with the eraser at full size, then undo brings it back
    await pickTool(2);
    await D.stroke(pw, [0.05, 0.5], [0.95, 0.5]);
    await sleep(600);
    log('huge eraser across the middle', { guest: await ask({ op: 'inked' }) });
    pw.toOverlay('draw-undo');
    await sleep(600);
    log('after undoing it', { guest: await ask({ op: 'inked' }) });

    // ---- fading line: there, then gone by itself after ~3.7 s, on both ----
    await pickTool(0);
    await setSize(0);
    await D.inSide(pw, `document.querySelector('#tb-fade').click()`);
    await sleep(150);
    const fadeRows = await D.inSide(pw, `[...document.querySelectorAll('#dd .dd-row')].map((r) => r.textContent).join(' / ')`);
    await D.inSide(pw, `document.querySelectorAll('#dd .dd-row')[3].click()`);
    await sleep(300);
    log('fade on', { rows: fadeRows }, pw.drawTool, { button: await D.inSide(pw, `document.querySelector('#tb-fade').textContent`) });
    const f0 = { host: (await D.inked(pw)).n, guest: (await ask({ op: 'inked' })).n };
    await D.stroke(pw, [0.6, 0.1], [0.9, 0.2]);
    await sleep(300);
    const f1 = { host: (await D.inked(pw)).n, guest: (await ask({ op: 'inked' })).n };
    await sleep(4300);
    const f2 = { host: (await D.inked(pw)).n, guest: (await ask({ op: 'inked' })).n };
    log('fading line', { before: f0, drawn: f1, after4s: f2 });
    await D.inSide(pw, `document.querySelector('#tb-fade').click()`);
    await sleep(150);
    await D.inSide(pw, `document.querySelectorAll('#dd .dd-row')[0].click()`);

    // ---- colour: double-click the square, pick in the picker ----
    await D.inSide(pw, `document.querySelector('#tb-colour').click()`);
    await sleep(200);
    const pickerOpen = await D.inSide(pw, `!document.querySelector('#cpick').hidden`);
    await D.inSide(pw, `(() => { const f = document.querySelector('#cp-hex'); f.focus(); f.value = '#00c8ff'; f.dispatchEvent(new Event('input')); return 0; })()`);
    await sleep(300);
    // drag on the hue bar to about a third (green)
    await D.inSide(pw, `(() => { const h = document.querySelector('.cp-hue'); const r = h.getBoundingClientRect(); h.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + r.width / 3, clientY: r.top + 5, pointerId: 9 })); return 0; })()`);
    await sleep(300);
    const colourAfterHue = pw.drawTool.color;
    await D.inSide(pw, `document.querySelector('#cp-done').click()`);
    await D.stroke(pw, [0.3, 0.6], [0.5, 0.65]);
    await sleep(600);
    log('colour picker', { pickerOpen, afterHex: '#00c8ff', afterHue: colourAfterHue, square: await D.inSide(pw, `getComputedStyle(document.querySelector('#tb-colour')).backgroundColor`), guestInk: await ask({ op: 'inked' }) });
    await D.composite(pw, 'toolbar');
    await D.inSide(pw, `document.querySelector('#tb-tool').click()`);
    await sleep(200);
    await D.composite(pw, 'toolbar-tool-menu');
    await D.inSide(pw, `document.querySelector('#tb-tool').click()`);
    await D.inSide(pw, `document.querySelector('#tb-size').click()`);
    await sleep(200);
    await D.composite(pw, 'toolbar-size');
    await D.inSide(pw, `document.querySelector('#tb-size').click()`);
    await D.inSide(pw, `document.querySelector('#tb-fade').click()`);
    await sleep(200);
    await D.composite(pw, 'toolbar-fade');
    await D.inSide(pw, `document.querySelector('#tb-fade').click()`);
    await D.inSide(pw, `document.querySelector('#tb-colour').click()`);
    await sleep(200);
    await D.composite(pw, 'toolbar-colour');
    await D.inSide(pw, `document.querySelector('#cp-done').click()`);

    // ---- hover controls hidden while drawing ----
    const { inOverlay } = require('./lib');
    log('controls while drawing', JSON.parse(await inOverlay(pw, `(() => { document.body.classList.add('ui'); const o = (sel) => getComputedStyle(document.querySelector(sel)).opacity; return JSON.stringify({ drawing: document.body.classList.contains('drawing'), center: o('#center'), bottom: o('#bottom'), top: o('#top') }); })()`)));

    // ---- the new tools: each draws on both Panes ----
    await D.inSide(pw, `document.querySelector('#clear').click()`);
    await sleep(400);
    await setSize(320); // a medium line
    const tools = {};
    const shapes = [['line', 3, [0.1, 0.1], [0.3, 0.3]], ['arrow', 4, [0.4, 0.1], [0.6, 0.3]], ['box', 5, [0.7, 0.1], [0.9, 0.3]], ['circle', 6, [0.1, 0.5], [0.3, 0.8]]];
    for (const [name, i, a, b] of shapes) {
      await pickTool(i);
      const g0 = (await ask({ op: 'inked' })).n || 0;
      await D.stroke(pw, a, b, 16);
      await sleep(600);
      const g1 = await ask({ op: 'inked' });
      tools[name] = { kind: pw.drawTool.kind, guestAdded: g1.n - g0, hostCentre: (await D.inked(pw)).x };
    }
    // laser: there, then gone by itself within ~1.5 s
    await pickTool(7);
    const l0 = (await ask({ op: 'inked' })).alphaSum;
    await D.stroke(pw, [0.4, 0.5], [0.6, 0.6], 16);
    await sleep(150);
    const l1 = (await ask({ op: 'inked' })).alphaSum;
    await sleep(1700);
    const l2 = (await ask({ op: 'inked' })).alphaSum;
    tools.laser = { kind: pw.drawTool.kind, before: l0, drawn: l1, after1_8s: l2 };
    log('new tools', tools);
    await D.composite(pw, 'tools');

    // ---- liquify: a vertical pen line at x = 0.8 (y 0.45..0.9), pushed right through its middle ----
    await pickTool(0);
    await D.stroke(pw, [0.8, 0.45], [0.8, 0.9], 24);
    await sleep(500);
    const lineOnly = async () => JSON.parse(await inOverlay(pw, `(() => { const c = document.querySelector('#draw'); const d = c.getContext('2d').getImageData(Math.round(c.width * 0.7), Math.round(c.height * 0.62), Math.round(c.width * 0.3), Math.round(c.height * 0.1)).data; let n = 0, sx = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { n++; sx += (i / 4) % Math.round(c.width * 0.3); } return JSON.stringify({ n, x: n ? +(0.7 + sx / n / c.width).toFixed(3) : null }); })()`));
    const guestLineOnly = () => ask({ op: 'band' });
    const beforeL = { host: await lineOnly(), guest: await guestLineOnly() };
    await pickTool(8);
    await setSize(800); // a big brush
    log('liquify tool', pw.drawTool, { hint: await inOverlay(pw, `document.querySelector('#draw-hint').textContent`) });
    await D.stroke(pw, [0.76, 0.67], [0.88, 0.67], 20);
    await sleep(700);
    const afterL = { host: await lineOnly(), guest: await guestLineOnly() };
    await D.composite(pw, 'liquify');
    pw.toOverlay('draw-undo'); // take the push back
    await sleep(700);
    const undoneL = { host: await lineOnly(), guest: await guestLineOnly() };
    log('liquify (middle of the line, x)', { before: beforeL, afterPush: afterL, afterUndo: undoneL });
    await D.inSide(pw, `document.querySelector('#clear').click()`);
    await sleep(400);

    // ---- emoji: picker reaction (search), quick row follows; emoji into the message ----
    await D.inSide(pw, `document.querySelector('#more-emoji').click()`);
    await sleep(300);
    const pk = await D.inSide(pw, `JSON.stringify({ open: !document.querySelector('#picker').hidden, count: document.querySelectorAll('.pk-emoji').length, groups: document.querySelectorAll('.pk-group').length })`);
    await D.inSide(pw, `(() => { const s = document.querySelector('#pk-search'); s.value = 'pizza'; s.dispatchEvent(new Event('input')); return 0; })()`);
    await sleep(200);
    const found = await D.inSide(pw, `[...document.querySelectorAll('.pk-emoji')].map((b) => b.textContent).join('')`);
    for (let i = 0; i < 3; i++) await D.inSide(pw, `document.querySelector('.pk-emoji').click()`);
    await sleep(800);
    log('picker', JSON.parse(pk), { pizzaSearch: found, guestSaw: (await ask({ op: 'reacts' })).map((r) => r.emoji).join(' '), quickRow: await D.inSide(pw, `document.querySelector('.quick').textContent`) });
    await D.inSide(pw, `document.querySelector('#pk-close').click()`);
    await D.inSide(pw, `document.querySelector('#say-emoji').click()`);
    await sleep(200);
    await D.inSide(pw, `(() => { const s = document.querySelector('#pk-search'); s.value = 'thumbs up'; s.dispatchEvent(new Event('input')); document.querySelector('.pk-emoji').click(); return 0; })()`);
    await sleep(300);
    log('emoji into message', { box: JSON.stringify(await D.inSide(pw, `document.querySelector('#say').value`)), pickerClosed: await D.inSide(pw, `document.querySelector('#picker').hidden`) });
    await D.inSide(pw, `document.querySelector('#say').value = ''`);

    // ---- the guest renames themself by double-clicking their name ----
    log('guest rename', await ask({ op: 'rename', name: 'Sam', colourIndex: 4 }));
    await sleep(500);
    log('host sees', { members: pw.party.memberList.map((m) => `${m.name} ${m.color}`), note: pw.party.note && pw.party.note.text, chatNameColour: await D.inSide(pw, `[...document.querySelectorAll('.msg .from')].map((f) => f.textContent + ' ' + f.style.color).join(' | ')`) });

    // ---- click the guest's name: their card; tick "See mouse"; they move their mouse ----
    await D.inSide(pw, `[...document.querySelectorAll('.member .name')].find((n) => n.textContent === 'Sam').click()`);
    await sleep(250);
    const friendCard = await D.inSide(pw, `JSON.stringify({ open: !document.querySelector('#who').hidden, title: document.querySelector('#who .who-title').textContent, boxes: [...document.querySelectorAll('#who .who-check')].map((r) => r.textContent + '=' + r.querySelector('input').checked) })`);
    await ask({ op: 'mouse', path: [[0.2, 0.2], [0.4, 0.3]] });
    const beforeTick = await inOverlay(pw, `document.querySelectorAll('.party-pointer').length`);
    await D.inSide(pw, `[...document.querySelectorAll('#who .who-check input')][1].click()`);
    await sleep(300);
    await ask({ op: 'mouse', path: [[0.3, 0.4], [0.5, 0.5], [0.6, 0.55]] });
    const pointer = await inOverlay(pw, `JSON.stringify([...document.querySelectorAll('.party-pointer')].map((p) => { const r = p.getBoundingClientRect(); return { name: p.textContent, x: +(r.left / innerWidth).toFixed(2), y: +(r.top / innerHeight).toFixed(2), colour: getComputedStyle(p.querySelector('.pp-name')).backgroundColor }; }))`);
    log('friend card', JSON.parse(friendCard), { pointersBeforeTicking: beforeTick, pointersAfter: JSON.parse(pointer), prefs: pw.partyPrefs });
    await D.composite(pw, 'friend-pointer');

    // ---- untick "See drawings": the guest's new lines don't show here; tick again: they do ----
    await D.inSide(pw, `[...document.querySelectorAll('#who .who-check input')][0].click()`);
    await sleep(300);
    const inkBefore = (await D.inked(pw)).alphaSum || 0;
    await ask({ op: 'draw', color: '#3fcf8e', from: [0.1, 0.85], to: [0.5, 0.85] });
    await sleep(700);
    const inkHidden = (await D.inked(pw)).alphaSum || 0;
    await D.inSide(pw, `[...document.querySelectorAll('#who .who-check input')][0].click()`);
    await sleep(500);
    const inkShown = (await D.inked(pw)).alphaSum || 0;
    log('see drawings', { before: inkBefore, whileHidden: inkHidden, afterTickingAgain: inkShown, tags: await D.inSide(pw, `[...document.querySelectorAll('.member .tag')].map((t) => t.textContent).join(' | ')`) });
    await D.inSide(pw, `document.querySelector('.chat-list').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);


    // guest undoes their line; then the host clears everything
    await ask({ op: 'undo' });
    await sleep(800);
    log('host ink after guest undo', await D.inked(pw));
    await D.inSide(pw, `document.querySelector('#clear').click()`);
    await sleep(800);
    log('after clear', { host: await D.inked(pw), guest: await ask({ op: 'inked' }) });

    // Esc puts the pen down
    pw.overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    await sleep(400);
    log('pen after Esc', pw.drawTool);

    // close the panel: back to the old window, video untouched
    pw.toggleSide(false);
    await sleep(500);
    const closed = D.geometry(pw);
    log('panel closed', closed, { sameAsBefore: closed.win.w === before.win.w && closed.video.w === before.video.w && closed.win.x === before.win.x });
    pw.toggleSide(true);
    await sleep(500);
    log('reopened', D.geometry(pw));

    // ending the party takes the panel away
    await ask({ op: 'quit' }, 5000);
    pw.party.leave();
    await sleep(1200);
    log('after end', D.geometry(pw), { party: !!pw.party, sideView: !!pw.sideView });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
