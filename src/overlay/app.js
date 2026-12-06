// Overlay entry point. Holds the UI state, decides when the controls are
// visible, and implements the pieces that aren't simple buttons (seek bar,
// menus, link box, toasts). Buttons live in controls.js, keys in shortcuts.js.

import { $, el, fmt, clamp, throttle, dragFraction } from './util.js';
import { icon } from './icons.js';
import { controls, RATE_MIN, RATE_MAX, RATE_STEP, rateText, VOLUME_MAX } from './controls.js';
import { keymap, comboOf, GLOBAL_LABELS } from './shortcuts.js';
import { createHistory } from './history.js';
import { createAccounts } from './accounts.js';
import { createParty } from './party.js';
import { createFriends } from './friends.js';
import { createDraw } from './draw.js';
import { createMagnetFx } from './magnet-fx.js';

const pane = window.pane;
const body = document.body;

const EMPTY_STATE = { source: false, captions: { available: false, on: false }, ad: { showing: false, skippable: false }, rates: [], qualities: [] };

/** Shared, read-mostly view of the world handed to controls and shortcuts. */
const ctx = {
  s: { ...EMPTY_STATE }, // player state (youtube/agent.js snapshot + source/loading)
  w: { pinned: false, maximized: false, fullscreen: false, focused: true, chatOpen: false },
  cfg: {
    playback: { seekStep: 5, seekStepLarge: 10, volumeStep: 0.05, wheelVolume: true },
    ui: { hideDelayMs: 2200 },
    globalHotkeys: {},
    version: '',
    providers: [], // [{name, label, domain, canSignInHere}]
  },
  accounts: {}, // provider name -> signed in?
  queue: [], // this window's queue: [{ title, thumb, provider }]
  party: { active: false }, // watch party (src/main/party.js view())
  get historyOpen() {
    return body.classList.contains('history-open');
  },
};

let stamp = performance.now(); // when ctx.s last arrived
let holds = 0; // things that keep the UI up (dragging a slider, an open menu)
let hoverChrome = false;
const scrub = { active: false, time: 0 };

const surface = $('#surface');
const seek = $('#seek');
const seekTip = $('.seek-tip');
const popover = $('#popover');
const sheet = $('#sheet');
const linkInput = $('#link');
const field = $('.field');
const tipBox = $('#tip');

// ---- time -----------------------------------------------------------------------

/** Current position, smoothly extrapolated between state updates. */
function now() {
  const s = ctx.s;
  if (scrub.active) return scrub.time;
  if (!s.ready || s.paused || s.buffering || s.ended || s.isLive) return s.time || 0;
  const t = (s.time || 0) + ((performance.now() - stamp) / 1000) * (s.rate || 1);
  return s.duration ? Math.min(t, s.duration) : t;
}

function range() {
  const s = ctx.s;
  return s.isLive ? { start: s.seekStart || 0, end: s.seekEnd || 0 } : { start: 0, end: s.duration || 0 };
}

const pct = (v) => `${Math.round(v * 100)}%`;
const canSeek = () => !!ctx.s.source && !!ctx.s.ready && !ctx.s.ad.showing;

// ---- actions available to controls and shortcuts ------------------------------------

const sendVolume = throttle((v) => pane.send('player', { name: 'setVolume', arg: v }), 50);
const sendRate = throttle((r) => pane.send('player', { name: 'setRate', arg: r }), 60);

// While the user drags the speed or volume slider, the player's own reports lag a step
// behind; showing them would make the slider jump back and forth. What the user set wins
// until the player has had time to catch up.
const userSet = { rate: null, volume: null };
const HOLD_MS = 900;
function holdUserValue(key, value) {
  userSet[key] = { value, until: performance.now() + HOLD_MS };
}
const sendSeek = throttle((t) => pane.send('player', { name: 'seek', arg: t }), 140);

const api = {
  ctx,
  now,
  send: (type, payload) => pane.send(type, payload),
  player: (name, arg) => pane.send('player', { name, arg }),
  flash,
  toast: showToast,

  /** Keep the controls visible while something is in progress. Call with false when done. */
  hold(on) {
    holds = Math.max(0, holds + (on ? 1 : -1));
    wake();
  },

  togglePlay(showFlash) {
    const s = ctx.s;
    if (!s.source || s.loading || s.error) return;
    if (showFlash) flash(s.paused || s.ended ? 'play' : 'pause');
    api.player('toggle');
  },

  toggleMute(showFlash) {
    const s = ctx.s;
    if (!s.source) return;
    const muted = !s.muted;
    if (showFlash) flash(muted ? 'mute' : 'volume', muted ? 'Muted' : pct(s.volume));
    api.player('setMuted', muted);
  },

  setVolume(v) {
    v = clamp(v, 0, VOLUME_MAX);
    ctx.s.volume = v;
    ctx.s.muted = false;
    holdUserValue('volume', v);
    sendVolume(v);
    renderControls();
  },

  nudgeVolume(direction) {
    const s = ctx.s;
    if (!s.source) return;
    const base = s.muted ? 0 : s.volume || 0;
    const v = clamp(Math.round((base + direction * ctx.cfg.playback.volumeStep) * 100) / 100, 0, VOLUME_MAX);
    api.setVolume(v);
    flash(v === 0 ? 'mute' : 'volume', pct(v));
  },

  /** @param {boolean} [quiet] no centre flash (the button that was pressed is feedback enough) */
  seekBy(delta, quiet) {
    if (!canSeek()) return;
    if (!quiet) flash(delta < 0 ? 'back' : 'forward', `${Math.abs(delta)}s`);
    api.player('seekBy', delta);
  },

  seekFraction(f) {
    if (!canSeek() || ctx.s.isLive) return;
    api.player('seekFraction', f);
  },

  /** Any speed from RATE_MIN to RATE_MAX (the slider, the wheel, the keys, the speed number). */
  setRate(r) {
    const s = ctx.s;
    if (!s.source || !s.rates.length) return;
    const rate = clamp(Math.round(r / RATE_STEP) * RATE_STEP, RATE_MIN, RATE_MAX);
    ctx.s.rate = Number(rate.toFixed(2));
    holdUserValue('rate', ctx.s.rate);
    sendRate(ctx.s.rate);
    renderControls();
    return ctx.s.rate;
  },

  /** < and >: one 0.05 step slower or faster. */
  stepRate(direction) {
    const s = ctx.s;
    if (!canSeek() || !s.rates.length) return;
    const next = api.setRate((s.rate || 1) + direction * RATE_STEP);
    if (next) flash('speed', rateText(next));
  },

  toggleQueue,
  toggleParty,

  toggleCaptions() {
    const s = ctx.s;
    if (!s.captions.available) return;
    flash('captions', s.captions.on ? 'Off' : 'On');
    api.player('toggleCaptions');
  },

  togglePin() {
    flash('pin', ctx.w.pinned ? 'Not on top' : 'On top');
    pane.send('window:pin');
  },

  async pasteLink(newWindow) {
    const link = await pane.ask('clipboard-link');
    if (!link) return showToast({ kind: 'error', text: 'No link on the clipboard' });
    pane.send('open', { input: link.url, newWindow });
  },

  openPalette,
  /** Show the history page, or go back if it is already showing. */
  openHistory: () => (body.classList.contains('history-open') ? closePalette() : openPalette({ focusInput: false })),
  openAccounts: () => accounts.open(),
  toggleSettings,
  toggleSheet,

  escape() {
    if (closeTransient()) return;
    if (ctx.w.fullscreen) pane.send('window:exit-fullscreen');
  },
};

// ---- controls ---------------------------------------------------------------------

const mounted = [];

function mountControls() {
  for (const def of controls) {
    const slot = $(`[data-slot="${def.slot}"]`);
    if (!slot) continue;
    let node;
    if (def.mount) {
      node = def.mount(api);
    } else {
      node = el('button', `btn${def.className ? ` ${def.className}` : ''}`);
      node.type = 'button';
      node.tabIndex = -1;
      if (def.key) node.dataset.key = def.key;
      node.addEventListener('click', () => def.run(api, node));
    }
    node.dataset.control = def.id;
    slot.append(node);
    mounted.push({ def, el: node, icon: null });
  }
}

function renderControls() {
  const width = window.innerWidth;
  for (const m of mounted) {
    const { def } = m;
    const visible = (!def.show || def.show(ctx)) && !(def.hideBelow && width < def.hideBelow);
    m.el.hidden = !visible;
    if (!visible) continue;
    if (def.update) def.update(m.el, ctx);
    if (def.mount) continue;
    const name = typeof def.icon === 'function' ? def.icon(ctx) : def.icon;
    if (name !== m.icon) {
      m.icon = name;
      m.el.replaceChildren(icon(name));
    }
    m.el.dataset.tip = (typeof def.tip === 'function' ? def.tip(ctx) : def.tip) || '';
    m.el.classList.toggle('is-active', !!(def.active && def.active(ctx)));
  }
}

function renderProgress() {
  const { start, end } = range();
  const span = end - start;
  const played = span > 0 ? clamp((now() - start) / span, 0, 1) : 0;
  const buffered = span > 0 ? clamp(((ctx.s.buffered || 0) - start) / span, 0, 1) : 0;
  seek.style.setProperty('--played', played.toFixed(5));
  seek.style.setProperty('--buffered', buffered.toFixed(4));
  for (const m of mounted) if (m.def.tick && !m.el.hidden) m.def.tick(m.el, api);
}

function render() {
  const { s, w } = ctx;
  body.classList.toggle('is-empty', !s.source);
  // An ad the blocker is getting rid of looks like loading: covered, with the spinner.
  body.classList.toggle('is-loading', !!s.loading || !!s.ad.covered);
  body.classList.toggle('is-buffering', !!s.buffering && !s.loading);
  body.classList.toggle('has-error', !!(s.error || s.gate));
  body.classList.toggle('has-gate', !s.error && !!s.gate);
  body.classList.toggle('no-seek', !!s.isLive && !(s.seekEnd > s.seekStart));
  body.dataset.provider = s.provider || '';
  body.classList.toggle('is-ad', !!s.ad.showing && !s.ad.covered);
  body.classList.toggle('is-fullscreen', !!w.fullscreen);
  $('.message-text').textContent = s.error || s.gate || '';
  renderControls();
  renderProgress();
  if (!popover.hidden) renderPopover();
}

function setState(s) {
  ctx.s = { ...EMPTY_STATE, ...(s || {}) };
  const t = performance.now();
  if (userSet.rate && t < userSet.rate.until && ctx.s.source) ctx.s.rate = userSet.rate.value;
  if (userSet.volume && t < userSet.volume.until && ctx.s.source) {
    ctx.s.volume = userSet.volume.value;
    ctx.s.muted = false;
  }
  if (!ctx.s.captions) ctx.s.captions = EMPTY_STATE.captions;
  if (!ctx.s.ad) ctx.s.ad = EMPTY_STATE.ad;
  stamp = performance.now();
}

// ---- showing and hiding the UI ---------------------------------------------------------

let hideTimer = 0;
let ticking = false;

function isSticky() {
  return holds > 0 || hoverChrome || !popover.hidden || !sheet.hidden || body.classList.contains('palette-open') || body.classList.contains('history-open');
}

function wake() {
  body.classList.add('ui');
  body.classList.remove('idle');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(rest, ctx.cfg.ui.hideDelayMs);
  if (!ticking) {
    ticking = true;
    requestAnimationFrame(tick);
  }
}

function rest() {
  clearTimeout(hideTimer);
  if (isSticky()) {
    hideTimer = setTimeout(rest, 500);
    return;
  }
  // A flash queued while the controls were up must not play now that they go (it was hidden
  // behind them; its animation would only start here, showing a stale pause icon / volume).
  $('#bezel').classList.remove('show');
  body.classList.remove('ui');
  body.classList.add('idle');
  hideTip();
}

function tick() {
  if (!body.classList.contains('ui') || !ctx.s.source) {
    ticking = false;
    return;
  }
  renderProgress();
  requestAnimationFrame(tick);
}

let lastX = -1;
let lastY = -1;
document.addEventListener('pointermove', (e) => {
  // Chromium also fires this when things move under a still cursor; ignore those.
  if (e.screenX === lastX && e.screenY === lastY) return;
  lastX = e.screenX;
  lastY = e.screenY;
  wake();
});

document.documentElement.addEventListener('pointerleave', () => {
  hoverChrome = false;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(rest, 220);
});

for (const node of [$('#top [data-slot="top-left"]'), $('#top [data-slot="top-right"]'), $('#bottom')]) {
  node.addEventListener('pointerenter', () => {
    hoverChrome = true;
  });
  node.addEventListener('pointerleave', () => {
    hoverChrome = false;
  });
}

// Buttons never take keyboard focus, so Space always means play/pause.
document.addEventListener('mousedown', (e) => {
  if (e.target.closest('button')) e.preventDefault();
});

// ---- the video surface: click, double-click, drag, wheel --------------------------------

let press = null;

// Click and hold the video: 2x for as long as the button is down (like YouTube's app).
// A hold is a press that stays put for HOLD_DELAY; moving first still drags the window.
// While holding: drag up for faster, down for slower (HOLD_STEP per HOLD_STEP_PX), and drag
// right past HOLD_LOCK_PX to lock: letting go then keeps that speed until the video is clicked.
const HOLD_DELAY = 400;
const HOLD_RATE = 2;
const HOLD_STEP = 0.25;
const HOLD_STEP_PX = 26;
const HOLD_LOCK_PX = 70;
let holding = false;
let hold = null; // { x, y, rate, lockReady } while the button is down
let locked = false; // a held speed kept after letting go

function canHold() {
  const s = ctx.s;
  return !!s.source && s.ready && !s.paused && !s.ended && !s.loading && !s.error && s.rates.length > 0 && !(s.ad && s.ad.showing) && !(s.isLive && s.liveHead);
}

function holdBadge(rate) {
  $('.hold-value').textContent = rateText(rate);
  body.classList.toggle('rate-lock-ready', !!(hold && hold.lockReady));
  body.classList.toggle('rate-locked', locked);
}

function startHold(p) {
  if (holding || !canHold()) return;
  if (locked) unlockHold(false);
  holding = true;
  hold = { x: p.x, y: p.y, rate: HOLD_RATE, lockReady: false };
  try {
    surface.setPointerCapture(p.pointerId); // keep the drag even if it leaves the picture
  } catch {}
  body.classList.add('rate-held');
  holdBadge(HOLD_RATE);
  pane.send('rate-hold', { on: true, rate: HOLD_RATE });
}

/** Up = faster, down = slower; right = lock. */
function moveHold(e) {
  const rate = clamp(HOLD_RATE + Math.round((hold.y - e.screenY) / HOLD_STEP_PX) * HOLD_STEP, RATE_MIN, RATE_MAX);
  hold.lockReady = e.screenX - hold.x > HOLD_LOCK_PX;
  if (rate !== hold.rate) {
    hold.rate = rate;
    pane.send('rate-hold', { on: true, rate });
  }
  holdBadge(rate);
}

function endHold() {
  if (!holding) return;
  holding = false;
  if (hold && hold.lockReady) {
    // Locked: the speed stays after letting go; a click on the video (or a new speed) ends it.
    const rate = hold.rate;
    locked = true;
    hold = null;
    holdBadge(rate);
    return;
  }
  hold = null;
  body.classList.remove('rate-held', 'rate-lock-ready');
  pane.send('rate-hold', { on: false });
}

/** Leave the locked speed: back to the window's own speed (tell = ask the main process). */
function unlockHold(tell = true) {
  if (!locked) return;
  locked = false;
  body.classList.remove('rate-held', 'rate-locked', 'rate-lock-ready');
  if (tell) pane.send('rate-hold', { on: false });
}

surface.addEventListener('pointerdown', (e) => {
  // In a watch party a middle-click (the wheel pressed) picks up the drawing tool; pressed
  // again over the drawing it puts it down (draw.js).
  if (e.button === 1 && ctx.party && ctx.party.active) {
    e.preventDefault();
    pane.send('draw:tool', { on: true });
    return;
  }
  if (e.button !== 0) return;
  press = { x: e.screenX, y: e.screenY, pointerId: e.pointerId, dragging: false, dismissed: closeTransient(), held: false };
  const p = press;
  if (locked) {
    // A click while a speed is locked just unlocks it (no pause, no hold).
    unlockHold();
    p.dismissed = true;
    return;
  }
  p.timer = setTimeout(() => {
    if (press !== p || p.dragging || p.dismissed) return;
    p.held = canHold();
    startHold(p);
  }, HOLD_DELAY);
  wake(); // a click counts as "I'm here", same as moving the mouse
});

surface.addEventListener('pointermove', (e) => {
  if (holding && hold && e.buttons & 1) return moveHold(e);
  if (!press || press.dragging || press.held || !(e.buttons & 1)) return;
  if (Math.hypot(e.screenX - press.x, e.screenY - press.y) > 4) {
    clearTimeout(press.timer);
    press.dragging = true;
    pane.send('window:drag'); // the system takes over the move from here
  }
});

window.addEventListener('pointerup', () => {
  if (press) clearTimeout(press.timer);
  if (press && press.dragging) pane.send('window:drag-end');
  endHold();
});
// Let go anywhere, or lose the window, and the hold ends too.
window.addEventListener('pointercancel', endHold);
window.addEventListener('blur', endHold);
// The main process says the user picked a speed (slider, keys): a locked hold is over.
pane.on('rate-unlocked', () => unlockHold(false));
document.documentElement.addEventListener('pointerleave', (e) => {
  if (!(e.buttons & 1)) endHold();
});

surface.addEventListener('click', (e) => {
  const p = press;
  press = null;
  if (!p || p.dragging || p.dismissed || p.held) return; // a hold isn't a click
  // First click toggles; the second click of a double-click toggles back.
  if (e.detail <= 2) api.togglePlay(e.detail === 1);
});

surface.addEventListener('dblclick', () => pane.send('window:fullscreen'));

surface.addEventListener(
  'wheel',
  (e) => {
    if (!ctx.cfg.playback.wheelVolume || !ctx.s.source || e.ctrlKey) return;
    api.nudgeVolume(e.deltaY < 0 ? 1 : -1);
  },
  { passive: true },
);

window.addEventListener('contextmenu', (e) => {
  if (e.target === linkInput) return;
  e.preventDefault();
  // right-click on the X: its own short menu (close this one / the others / all of them)
  if (e.target.closest && e.target.closest('[data-control="close"]')) return void pane.send('menu:close');
  // right-click on back / forward N seconds: how far they jump (5 s to 1 minute, both at once)
  if (e.target.closest && e.target.closest('[data-control="step-back"], [data-control="step-forward"]')) return void pane.send('menu:step');
  pane.send('menu');
});

// ---- seek bar ---------------------------------------------------------------------------

function timeAt(f) {
  const { start, end } = range();
  return start + f * (end - start);
}

function showSeekTip(f) {
  const s = ctx.s;
  const t = timeAt(f);
  seekTip.textContent = s.isLive ? (f > 0.995 ? 'Live' : `-${fmt(s.seekEnd - t)}`) : fmt(t);
  const w = seek.clientWidth;
  const half = seekTip.offsetWidth / 2;
  seekTip.style.transform = `translateX(${clamp(f * w, half, w - half) - half}px)`;
}

const seekFraction = dragFraction(seek, {
  start: () => {
    if (!canSeek()) return;
    scrub.active = true;
    api.hold(true);
  },
  move: (f) => {
    if (!scrub.active) return;
    scrub.time = timeAt(f);
    sendSeek(scrub.time);
    renderProgress();
    showSeekTip(f);
  },
  end: (f) => {
    if (!scrub.active) return;
    const t = timeAt(f);
    if (ctx.s.isLive && f > 0.995) api.player('goLive');
    else sendSeek(t);
    ctx.s.time = t;
    stamp = performance.now();
    scrub.active = false;
    api.hold(false);
  },
});

seek.addEventListener('pointermove', (e) => showSeekTip(seekFraction(e)));

// ---- centre feedback --------------------------------------------------------------------

const BEZEL_ICONS = { back: 'back10', forward: 'forward10', pin: 'pinOn' };

function flash(name, text) {
  const bezel = $('#bezel');
  // While the hover controls are up they are the feedback and the flash is hidden (styles.css);
  // queuing it would make it play later, when the mouse leaves.
  if (getComputedStyle(bezel).display === 'none') {
    bezel.classList.remove('show');
    return;
  }
  $('.bezel-icon').replaceChildren(icon(BEZEL_ICONS[name] || name));
  $('.bezel-text').textContent = text || '';
  bezel.classList.toggle('has-text', !!text);
  bezel.classList.remove('show');
  void bezel.offsetWidth; // restart the animation
  bezel.classList.add('show');
}

// ---- tooltips ---------------------------------------------------------------------------

let tipTarget = null;
let tipTimer = 0;

function hideTip() {
  clearTimeout(tipTimer);
  tipBox.hidden = true;
}

function showTip(target) {
  if (!target.isConnected || !target.dataset.tip) return;
  tipBox.replaceChildren(document.createTextNode(target.dataset.tip));
  if (target.dataset.key) tipBox.append(el('kbd', '', target.dataset.key));
  tipBox.hidden = false;
  const r = target.getBoundingClientRect();
  const t = tipBox.getBoundingClientRect();
  const x = clamp(r.left + r.width / 2 - t.width / 2, 6, Math.max(6, window.innerWidth - t.width - 6));
  const y = r.top > window.innerHeight / 2 ? r.top - t.height - 8 : r.bottom + 8;
  tipBox.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

document.addEventListener('pointerover', (e) => {
  const target = e.target.closest && e.target.closest('[data-tip]');
  if (!target || target === tipTarget) return;
  tipTarget = target;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => showTip(target), tipBox.hidden ? 450 : 60);
});

document.addEventListener('pointerout', (e) => {
  if (tipTarget && !tipTarget.contains(e.relatedTarget)) {
    tipTarget = null;
    hideTip();
  }
});

document.addEventListener('pointerdown', hideTip, true);

// ---- quality / speed menu ---------------------------------------------------------------

const menu = { view: 'root', anchor: null };

function menuRow({ label, value, checked, chevron, head, onClick }) {
  const row = el('button', `menu-row${checked ? ' checked' : ''}${head ? ' head' : ''}`);
  row.type = 'button';
  row.tabIndex = -1;
  if (head) row.append(icon('back'));
  else if (checked !== undefined) {
    const mark = icon('check');
    mark.classList.add('check');
    row.append(mark);
  }
  row.append(el('span', 'label', label));
  if (value) row.append(el('span', 'value', value));
  if (chevron) row.append(icon('chevron'));
  row.addEventListener('click', onClick);
  return row;
}

function qualityText(s) {
  if (s.qualityPref === 'auto' || !s.qualityPref) return s.qualityLabel ? `Auto · ${s.qualityLabel}` : 'Auto';
  const base = s.qualityPref.split('|')[0];
  const chosen = s.qualities.find((q) => q.key === s.qualityPref) || s.qualities.find((q) => q.key.split('|')[0] === base);
  return chosen ? chosen.label : s.qualityLabel || 'Auto';
}

const speedText = (rate) => (Math.abs((rate || 1) - 1) < 0.001 ? 'Normal' : rateText(rate));

function renderPopover() {
  const s = ctx.s;
  const rows = [];
  const show = (view) => () => {
    menu.view = view;
    renderPopover();
  };
  const choose = (name, arg) => () => {
    api.player(name, arg);
    closePopover();
  };
  if (menu.view === 'quality') {
    rows.push(menuRow({ label: 'Quality', head: true, onClick: show('root') }));
    rows.push(menuRow({ label: 'Auto', checked: s.qualityPref === 'auto', onClick: choose('setQuality', 'auto') }));
    for (const q of s.qualities) {
      const checked = s.qualityPref !== 'auto' && (q.key === s.qualityPref || q.key.split('|')[0] === s.qualityPref.split('|')[0]);
      rows.push(menuRow({ label: q.label, checked, onClick: choose('setQuality', q.key) }));
    }
  } else if (menu.view === 'queue') {
    rows.push(menuRow({ label: `Up next · ${ctx.queue.length}`, head: true, onClick: closePopover }));
    ctx.queue.forEach((q, index) => rows.push(queueRow(q, index)));
    rows.push(menuRow({ label: 'Clear queue', onClick: () => { pane.send('queue:clear'); closePopover(); } }));
  } else if (menu.view === 'speed') {
    rows.push(menuRow({ label: 'Speed', head: true, onClick: show('root') }));
    const rates = s.rates.length ? s.rates : [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    for (const r of rates) {
      rows.push(menuRow({ label: speedText(r), checked: Math.abs(r - (s.rate || 1)) < 0.001, onClick: choose('setRate', r) }));
    }
  } else {
    rows.push(menuRow({ label: 'Quality', value: qualityText(s), chevron: true, onClick: show('quality') }));
    if (!s.isLive) rows.push(menuRow({ label: 'Speed', value: speedText(s.rate), chevron: true, onClick: show('speed') }));
  }
  const scroll = popover.scrollTop;
  popover.replaceChildren(...rows);
  popover.hidden = false;
  const anchor = menu.anchor && menu.anchor.isConnected ? menu.anchor.getBoundingClientRect() : null;
  const right = anchor ? window.innerWidth - anchor.right : 10;
  const bottom = anchor ? window.innerHeight - anchor.top + 10 : 56;
  popover.style.right = `${Math.max(8, right)}px`;
  popover.style.bottom = `${bottom}px`;
  popover.scrollTop = scroll;
}

/** One queued video: click plays it now, the cross takes it out. */
function queueRow(q, index) {
  const row = el('div', 'menu-row queue-row');
  const thumb = el('div', 'queue-thumb');
  if (q.thumb) {
    const img = el('img');
    img.src = q.thumb;
    img.alt = '';
    thumb.append(img);
  } else thumb.append(icon('play'));
  const label = el('span', 'queue-title', q.title || 'Video');
  label.title = q.title || '';
  const remove = el('button', 'btn queue-remove');
  remove.type = 'button';
  remove.tabIndex = -1;
  remove.dataset.tip = 'Remove';
  remove.append(icon('close'));
  remove.addEventListener('click', (e) => {
    e.stopPropagation();
    pane.send('queue:remove', { index });
  });
  row.append(el('span', 'queue-index', String(index + 1)), thumb, label, remove);
  row.addEventListener('click', () => {
    pane.send('queue:play', { index });
    closePopover();
  });
  return row;
}

/** The party button: slide the party panel out beside the video, or back in. */
function toggleParty() {
  party.toggleChat();
}

function toggleQueue(anchor) {
  if (!popover.hidden && menu.view === 'queue') return closePopover();
  menu.view = 'queue';
  menu.anchor = anchor;
  renderPopover();
  wake();
}

function toggleSettings(anchor) {
  if (!popover.hidden) return closePopover();
  menu.view = 'root';
  menu.anchor = anchor;
  renderPopover();
  wake();
}

function closePopover() {
  if (popover.hidden) return false;
  popover.hidden = true;
  return true;
}

document.addEventListener(
  'pointerdown',
  (e) => {
    if (popover.hidden || popover.contains(e.target) || (menu.anchor && menu.anchor.contains(e.target))) return;
    if (e.target === surface) return; // the surface handler closes it and swallows the click
    closePopover();
  },
  true,
);

// ---- link box (start screen and Ctrl+L) -------------------------------------------------

async function fillFromClipboard(force) {
  const link = await pane.ask('clipboard-link');
  if (link && (force || !linkInput.value || linkInput.dataset.auto === linkInput.value)) {
    linkInput.value = link.url;
    linkInput.dataset.auto = link.url;
    linkInput.select();
  }
  field.classList.toggle('has-value', !!linkInput.value.trim());
}

/** Opens the home panel: the link box with the watch history underneath. */
function openPalette({ focusInput = true } = {}) {
  closePopover();
  // Two faces of the same panel: the link box, or the history page. Never both.
  body.classList.toggle('history-open', !focusInput);
  body.classList.toggle('palette-open', focusInput && !!ctx.s.source);
  if (!focusInput) history.refresh();
  renderControls();
  if (focusInput) {
    linkInput.value = '';
    linkInput.focus();
    fillFromClipboard(true);
  }
  wake();
}

function closePalette() {
  if (!body.classList.contains('palette-open') && !body.classList.contains('history-open')) return false;
  body.classList.remove('palette-open', 'history-open');
  renderControls();
  if (ctx.s.source) linkInput.blur();
  else linkInput.focus(); // back on the start screen
  return true;
}

/** Enter plays here, Shift+Enter adds to this window's queue, Ctrl+Enter opens a new window. */
function submitLink(how) {
  const input = linkInput.value.trim();
  if (!input) return;
  if (how === 'queue') pane.send('queue:add', { input });
  else pane.send('open', { input, newWindow: how === 'window' });
  linkInput.value = '';
  field.classList.remove('has-value');
  closePalette();
}

linkInput.addEventListener('input', () => field.classList.toggle('has-value', !!linkInput.value.trim()));
linkInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitLink(e.ctrlKey ? 'window' : e.shiftKey ? 'queue' : 'here');
  } else if (e.key === 'Escape') {
    e.preventDefault();
    if (!closePalette()) linkInput.blur();
  }
});
$('#go').addEventListener('click', (e) => submitLink(e.ctrlKey ? 'window' : e.shiftKey ? 'queue' : 'here'));
$('#start').addEventListener('pointerdown', (e) => {
  if (e.target.id === 'start') closePalette(); // clicked the dimmed backdrop
});

// ---- toasts -------------------------------------------------------------------------------

let toastTimer = 0;

function showToast(t) {
  const box = $('#toasts');
  clearTimeout(toastTimer);
  const node = el('div', `toast ${t.kind || 'info'}`);
  const dismiss = () => {
    node.classList.remove('in');
    setTimeout(() => node.remove(), 250);
  };
  if (t.kind === 'link') {
    node.append(el('span', 'toast-text', `${t.site || 'Video'} link copied`));
    const here = el('button', 'pill-btn primary', 'Play here');
    const fresh = el('button', 'pill-btn', 'New window');
    const close = el('button', 'btn');
    close.append(icon('close'));
    for (const b of [here, fresh, close]) {
      b.type = 'button';
      b.tabIndex = -1;
    }
    here.addEventListener('click', () => {
      pane.send('open', { input: t.url, newWindow: false });
      dismiss();
    });
    fresh.addEventListener('click', () => {
      pane.send('open', { input: t.url, newWindow: true });
      dismiss();
    });
    close.addEventListener('click', dismiss);
    node.append(here, fresh, close);
    if (!ctx.s.source) fillFromClipboard(true);
  } else {
    node.append(el('span', 'toast-text', t.text || ''));
    // Buttons the main process asked for (a friend's invite: Join / Not now): each sends one
    // command, or opens one of our boxes.
    for (const b of Array.isArray(t.buttons) ? t.buttons.slice(0, 3) : []) {
      const go = el('button', `pill-btn${b.primary ? ' primary' : ''}`, String(b.label || ''));
      go.type = 'button';
      go.tabIndex = -1;
      go.addEventListener('click', () => {
        if (Array.isArray(b.send)) pane.send(String(b.send[0]), b.send[1] || {});
        if (b.ui === 'friends') friends.open();
        dismiss();
      });
      node.append(go);
    }
    if (t.action === 'accounts') {
      // A notice with something to do about it (e.g. "YouTube signed Pane out").
      const go = el('button', 'pill-btn primary', t.actionLabel || 'Open');
      go.type = 'button';
      go.tabIndex = -1;
      go.addEventListener('click', () => {
        accounts.open();
        dismiss();
      });
      node.append(go);
    }
  }
  box.replaceChildren(node);
  requestAnimationFrame(() => node.classList.add('in'));
  toastTimer = setTimeout(dismiss, Number(t.ms) > 0 ? Number(t.ms) : t.kind === 'link' ? 9000 : t.kind === 'notice' ? 15000 : 2600);
}

// ---- shortcuts sheet ----------------------------------------------------------------------

/** One centred card over the video, shared by the shortcuts sheet and the accounts panel. */
const modal = {
  open(kind, nodes) {
    const card = $('.sheet-card');
    card.className = `sheet-card ${kind}`;
    card.replaceChildren(...nodes);
    sheet.dataset.kind = kind;
    sheet.hidden = false;
    closePopover();
  },
  close() {
    if (sheet.hidden) return false;
    sheet.hidden = true;
    $('.sheet-card').replaceChildren();
    return true;
  },
  kind: () => (sheet.hidden ? null : sheet.dataset.kind),
};

function buildSheet() {
  const groups = new Map();
  for (const k of keymap) {
    if (!k.desc) continue;
    if (!groups.has(k.group)) groups.set(k.group, []);
    groups.get(k.group).push([typeof k.desc === 'function' ? k.desc(ctx.cfg) : k.desc, k.label]);
  }
  const globals = [];
  for (const [action, keys] of Object.entries(ctx.cfg.globalHotkeys || {})) {
    if (!Array.isArray(keys) || !keys.length) continue;
    const shown = keys.map((k) => k.replace(/^Media(PlayPause|NextTrack|PreviousTrack|Stop)$/, 'Media key').replace(/\+/g, ' '));
    globals.push([GLOBAL_LABELS[action] || action, shown.join('  or  ')]);
  }
  if (globals.length) groups.set('Anywhere in Windows', globals);

  // Two columns, each new group going to whichever is shorter so far.
  const columns = [el('div', 'sheet-col'), el('div', 'sheet-col')];
  const heights = [0, 0];
  for (const [name, rows] of groups) {
    const target = heights[1] < heights[0] ? 1 : 0;
    heights[target] += rows.length + 2;
    const group = el('div', 'sheet-group');
    group.append(el('h3', '', name));
    for (const [desc, keys] of rows) {
      const row = el('div', 'sheet-row');
      row.append(el('span', '', desc), el('kbd', '', keys));
      group.append(row);
    }
    if (name === 'Anywhere in Windows') {
      group.append(el('p', 'sheet-note', 'These act on the window you used last. Change them in settings (right-click, Edit settings).'));
    }
    columns[target].append(group);
  }
  return columns;
}

function toggleSheet(force) {
  const open = force === undefined ? modal.kind() !== 'shortcuts' : force;
  if (open) modal.open('shortcuts', buildSheet());
  else modal.close();
}

sheet.addEventListener('pointerdown', (e) => {
  if (e.target === sheet) modal.close();
});

/** Closes whatever panel is open. Returns true if something was closed. */
function closeTransient() {
  return modal.close() || closePopover() || closePalette();
}

// ---- drag and drop --------------------------------------------------------------------------

let dragDepth = 0;
let dragSeen = null;
const endDrag = () => {
  dragDepth = 0;
  clearTimeout(dragSeen);
  body.classList.remove('dropping');
};

window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth += 1;
  body.classList.add('dropping');
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  // "dragover" keeps coming while something is held over the window. If the drag ends
  // somewhere else and its "dragleave" is missed, the hint must not stay up.
  clearTimeout(dragSeen);
  dragSeen = setTimeout(endDrag, 1500);
});
window.addEventListener('dragleave', () => {
  dragDepth -= 1;
  if (dragDepth <= 0) endDrag();
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  endDrag();
  // Video files from this PC, or a link dragged out of a browser. The first one plays (Ctrl:
  // in a new window; Shift: it is queued instead, like in the link box), the rest are queued.
  const files = [...(e.dataTransfer.files || [])].map((f) => pane.pathOf(f)).filter(Boolean);
  const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
  const links = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  const all = files.length ? files : links.slice(0, 1);
  if (!all.length) return;
  closeTransient();
  all.slice(0, 50).forEach((input, i) => {
    if (i === 0 && !e.shiftKey) pane.send('open', { input, newWindow: e.ctrlKey });
    else pane.send('queue:add', { input });
  });
});

// ---- keyboard ---------------------------------------------------------------------------------

window.addEventListener('keydown', (e) => {
  if (e.target === linkInput) return; // the link box handles its own keys
  if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) {
    if (e.key === 'Escape') modal.close();
    return; // typing in a panel
  }
  const combo = comboOf(e);
  const hit = keymap.find((k) => k.keys.includes(combo));
  if (!hit) return;
  e.preventDefault();
  hit.run(api, e);
});

// ---- wiring -------------------------------------------------------------------------------------

$('.field-icon').append(icon('link'));
$('#go').append(icon('arrow'));
$('#retry').addEventListener('click', () => pane.send('reload'));
$('#gate').addEventListener('click', () => api.player('acceptGate'));
$('#history-back').append(icon('back'));
$('#history-back').addEventListener('click', () => closePalette());

const history = createHistory({ pane, ctx, onOpen: closePalette });
const accounts = createAccounts({ pane, ctx, modal, toast: showToast });
const party = createParty({ pane, ctx, modal, onChange: () => render() });
const friends = createFriends({ pane, modal, toast: showToast });
const draw = createDraw({ pane });
const magnetFx = createMagnetFx({ pane, ctx });
$('.hold-arrows').append(icon('next'));
$('.hold-lock').append(icon('lock'));
let lastNote = null;

window.addEventListener('resize', () => {
  renderControls();
  closePopover();
  hideTip();
});

window.addEventListener('focus', () => {
  if (body.classList.contains('history-open')) history.refresh();
  else if (!ctx.s.source) {
    linkInput.focus();
    fillFromClipboard(false);
  }
});

pane.on('state', (s) => {
  const wasEmpty = !ctx.s.source;
  const wasId = ctx.s.id;
  setState(s);
  if (locked && ctx.s.id !== wasId) unlockHold(); // a locked speed is for the video it was set on
  if (wasEmpty && ctx.s.source) closePalette();
  if (!wasEmpty && !ctx.s.source) {
    // "Back": the video is gone, this is the start screen again.
    closeTransient();
    linkInput.value = '';
    field.classList.remove('has-value');
    linkInput.focus();
  }
  render();
});
pane.on('win', (w) => {
  ctx.w = w;
  render();
});
pane.on('party', (view) => {
  const next = view || { active: false };
  if (next.note && next.note !== lastNote) {
    next.noteAt = performance.now();
    setTimeout(render, 6100);
  } else next.noteAt = ctx.party.noteAt;
  lastNote = next.note || null;
  party.set(next);
});
pane.on('party-chat', (m) => party.onChat(m));
pane.on('party-react', (r) => party.onReact(r));
pane.on('party-draw', (d) => draw.onRemote(d));
pane.on('party-cursor', (c) => party.onCursor(c));
pane.on('party-prefs', (p) => {
  party.setPrefs(p);
  draw.setPrefs(p);
});
pane.on('magnet', (hit) => magnetFx.snap(hit));
pane.on('magnet-tension', (t) => magnetFx.tension(t));
pane.on('magnet-seams', (list) => magnetFx.seams(list));
pane.on('draw-tool', (t) => draw.setTool(t));
pane.on('draw-undo', () => draw.undo());
pane.on('queue', (queue) => {
  ctx.queue = Array.isArray(queue) ? queue : [];
  if (!popover.hidden && menu.view === 'queue') {
    if (ctx.queue.length) renderPopover();
    else closePopover();
  }
  render();
});
pane.on('update', (update) => {
  ctx.update = update;
  render();
});
pane.on('config', (cfg) => {
  ctx.cfg = cfg;
});
pane.on('account', (a) => {
  ctx.accounts = a || {};
  accounts.refresh();
});
pane.on('history', ({ provider }) => {
  // Only redraw while the list is actually on screen.
  if (body.classList.contains('history-open')) history.changed(provider);
});
pane.on('flash', (f) => flash(f.icon, f.text));
pane.on('toast', showToast);
pane.on('friends', (view) => friends.set(view));
pane.on('ui', ({ action, invite, code }) => {
  if (action === 'friends') return void friends.open(code);
  if (action === 'palette') openPalette();
  else if (action === 'history') openPalette({ focusInput: false });
  else if (action === 'accounts') accounts.open();
  else if (action === 'shortcuts') toggleSheet(true);
  else if (action === 'party-start') party.openBox('start');
  else if (action === 'party-join') party.openBox('join', invite);
  else if (action === 'party-chat') party.toggleChat(true);
});

async function boot() {
  mountControls();
  render();
  const init = await pane.ask('init');
  if (init) {
    ctx.cfg = init.config;
    ctx.w = init.win;
    ctx.accounts = init.accounts || {};
    ctx.queue = init.queue || [];
    ctx.update = init.update || null;
    draw.setTool(init.drawTool);
    party.setPrefs(init.partyPrefs);
    draw.setPrefs(init.partyPrefs);
    magnetFx.seams(init.seams);
    party.set(init.party);
    if (init.pendingInvite) party.openBox('join', init.pendingInvite);
    if (init.pendingFriend) friends.open(init.pendingFriend);
    setState(init.state);
    history.setTab(init.historyTab, { remember: false });
  }
  render();
  if (!ctx.s.source) {
    linkInput.focus();
    fillFromClipboard(false);
  }
}

boot();
