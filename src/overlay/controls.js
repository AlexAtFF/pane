// The buttons that appear on hover. This list IS the UI: to add a control,
// add an entry. Nothing here is visible unless the mouse is over the window.
//
// A control:
//   id         unique name
//   slot       'top-left' | 'top-right' | 'center' | 'left' | 'right'  (left/right = bottom bar)
//   icon       icon name (icons.js), or (ctx) => name
//   tip        tooltip text, or (ctx) => text;   key: shortcut shown in the tooltip
//   show       (ctx) => boolean, hide the control when false
//   active     (ctx) => boolean, draws the "on" marker
//   hideBelow  hide when the window is narrower than this many pixels
//   run        (api, element) => void, the click action
// Controls that aren't a plain icon button supply mount(api) -> element and
// update(element, ctx); `tick(element, api)` runs every frame while the UI is visible.
//
// ctx = { s: player state (a provider agent.js snapshot), w: window state, cfg, accounts, queue, party, update }

import { el, fmt, dragFraction } from './util.js';
import { icon } from './icons.js';

const hasVideo = ({ s }) => !!s.source && !s.loading && !s.error;

// Speed slider range (the main process enforces the same limits).
export const RATE_MIN = 0.25;
export const RATE_MAX = 3;
export const RATE_STEP = 0.05;
// Volume goes to 150% (like VLC). Past the mark at 100% the whole bar changes colour with it,
// like a fighting game's damage percentage: white, yellow, orange, red at 150%.
export const VOLUME_MAX = 1.5;
const HEAT = [
  [0, [255, 255, 255]],
  [0.35, [255, 222, 64]],
  [0.7, [255, 140, 26]],
  [1, [255, 42, 32]],
];
/** 0 (100%) .. 1 (150%) -> an rgb() colour along white, yellow, orange, red. */
function heat(t) {
  let i = 1;
  while (i < HEAT.length - 1 && t > HEAT[i][0]) i++;
  const [t0, a] = HEAT[i - 1];
  const [t1, b] = HEAT[i];
  const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
  return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * k)).join(', ')})`;
}
const fractionOf = (rate) => (Math.min(Math.max(rate, RATE_MIN), RATE_MAX) - RATE_MIN) / (RATE_MAX - RATE_MIN);
/** Slider position to speed: whole 0.05 steps, and a little pull towards 1x so it is easy to find. */
function rateAt(f) {
  const raw = RATE_MIN + f * (RATE_MAX - RATE_MIN);
  if (Math.abs(raw - 1) < 0.035) return 1;
  return Math.round(raw / RATE_STEP) * RATE_STEP;
}
export const rateText = (rate) => `${Number((rate || 1).toFixed(2))}×`;
// Live Twitch can't be rewound, and an ad can't be skipped by seeking.
const canStep = ({ s }) => !!s.ready && !(s.ad && s.ad.showing) && !(s.isLive && !(s.seekEnd > s.seekStart));

export const stepText = (seconds) => (Number(seconds) === 60 ? '1 minute' : `${seconds} seconds`);

/** Centre button that jumps `playback.seekStep` seconds; the number in the icon is that setting. */
function stepButton(direction) {
  const back = direction < 0;
  return {
    id: back ? 'step-back' : 'step-forward',
    slot: 'center',
    hideBelow: 300,
    show: (ctx) => hasVideo(ctx) && canStep(ctx),
    mount(api) {
      const button = el('button', 'btn step');
      button.type = 'button';
      button.tabIndex = -1;
      button.dataset.key = back ? '←' : '→';
      button.append(icon(back ? 'back10' : 'forward10'), el('span', 'step-num'));
      button.addEventListener('click', () => api.seekBy(direction * api.ctx.cfg.playback.seekStep, true));
      return button;
    },
    update(button, { cfg }) {
      const seconds = String(cfg.playback.seekStep);
      if (button.lastChild.textContent !== seconds) button.lastChild.textContent = seconds;
      button.dataset.tip = `${back ? 'Back' : 'Forward'} ${stepText(cfg.playback.seekStep)} (right-click to change)`;
    },
  };
}

export const controls = [
  // ---- centre -----------------------------------------------------------------
  stepButton(-1),
  {
    id: 'play-center',
    slot: 'center',
    className: 'big',
    icon: ({ s }) => (s.ended ? 'replay' : s.paused ? 'play' : 'pause'),
    tip: ({ s }) => (s.ended ? 'Replay' : s.paused ? 'Play' : 'Pause'),
    key: 'Space',
    show: hasVideo,
    run: (api) => api.togglePlay(false),
  },
  stepButton(1),

  // ---- top left ---------------------------------------------------------------
  // While a video plays: Back, then New window. History and accounts live on the
  // start screen (and stay reachable by shortcut and the right-click menu).
  {
    id: 'back',
    slot: 'top-left',
    icon: 'arrowLeft',
    tip: 'Back',
    key: 'Backspace',
    show: ({ s }) => !!s.source,
    run: (api) => api.send('back'),
  },
  {
    id: 'new',
    slot: 'top-left',
    icon: 'plus',
    tip: 'New window',
    key: 'Ctrl+N',
    run: (api) => api.send('window:new'),
  },
  {
    id: 'history',
    slot: 'top-left',
    icon: 'history',
    tip: ({ historyOpen }) => (historyOpen ? 'Close history' : 'History'),
    key: 'Ctrl+H',
    show: ({ s }) => !s.source,
    active: ({ historyOpen }) => historyOpen,
    run: (api) => api.openHistory(),
  },
  {
    id: 'accounts',
    slot: 'top-left',
    icon: 'user',
    tip: 'Accounts',
    show: ({ s }) => !s.source,
    run: (api) => api.openAccounts(),
  },

  // ---- top right --------------------------------------------------------------
  // A newer Pane is on GitHub (src/main/updater.js): one click downloads it, swaps it in and
  // restarts with the same videos. Only there while an update is waiting.
  {
    id: 'update',
    slot: 'top-right',
    show: ({ update }) => !!update && update.status !== 'none',
    mount(api) {
      const button = el('button', 'update-btn');
      button.type = 'button';
      button.tabIndex = -1;
      button.append(icon('download'), el('span', 'update-label', 'Update'));
      button.addEventListener('click', () => api.send('update:install'));
      return button;
    },
    update(button, { update }) {
      const busy = update.status === 'downloading' || update.status === 'installing';
      button.classList.toggle('is-busy', busy);
      button.classList.toggle('has-error', !!update.error);
      button.style.setProperty('--p', String(update.status === 'downloading' ? update.progress || 0 : update.status === 'installing' ? 1 : 0));
      button.querySelector('.update-label').textContent =
        update.status === 'downloading' ? `${Math.floor((update.progress || 0) * 100)}%` : update.status === 'installing' ? 'Installing…' : 'Update';
      button.dataset.tip = update.error
        ? `${update.error}. Click to try again`
        : busy
          ? `Getting Pane ${update.version}…`
          : `Pane ${update.version} is out: install and restart (open videos come back)`;
    },
  },
  {
    id: 'pin',
    slot: 'top-right',
    icon: ({ w }) => (w.pinned ? 'pinOn' : 'pin'),
    tip: ({ w }) => (w.pinned ? 'Stop keeping on top' : 'Keep on top'),
    key: 'T',
    active: ({ w }) => w.pinned,
    hideBelow: 300,
    show: ({ w }) => !w.fullscreen,
    run: (api) => api.send('window:pin'),
  },
  {
    id: 'minimize',
    slot: 'top-right',
    icon: 'minimize',
    tip: 'Minimize',
    hideBelow: 280,
    run: (api) => api.send('window:minimize'),
  },
  {
    id: 'maximize',
    slot: 'top-right',
    icon: ({ w }) => (w.maximized || w.fullscreen ? 'restore' : 'maximize'),
    tip: ({ w }) => (w.maximized || w.fullscreen ? 'Restore' : 'Maximize'),
    hideBelow: 380,
    run: (api) => api.send('window:maximize'),
  },
  {
    id: 'close',
    slot: 'top-right',
    icon: 'close',
    tip: 'Close',
    key: 'Ctrl+W',
    className: 'danger',
    run: (api) => api.send('window:close'),
  },

  // ---- bottom left ------------------------------------------------------------
  {
    id: 'play',
    slot: 'left',
    icon: ({ s }) => (s.ended ? 'replay' : s.paused ? 'play' : 'pause'),
    tip: ({ s }) => (s.ended ? 'Replay' : s.paused ? 'Play' : 'Pause'),
    key: 'Space',
    run: (api) => api.togglePlay(false),
  },
  {
    id: 'next',
    slot: 'left',
    icon: 'next',
    tip: ({ queue }) => `Next in queue (${queue.length})`,
    key: 'Shift+N',
    show: ({ s, queue }) => !!s.source && queue.length > 0,
    run: (api) => api.send('queue:next'),
  },
  {
    id: 'volume',
    slot: 'left',
    mount(api) {
      const root = el('div', 'volume');
      const button = el('button', 'btn');
      button.type = 'button';
      button.tabIndex = -1;
      button.dataset.key = 'M';
      button.addEventListener('click', () => api.toggleMute(false));
      const slider = el('div', 'vol-slider');
      slider.append(el('div', 'vol-track'), el('div', 'vol-mark'), el('div', 'vol-thumb'));
      slider.firstChild.append(el('div', 'vol-fill'));
      dragFraction(slider, {
        start: () => api.hold(true),
        // a little pull towards the 100% mark, so it is easy to land on
        move: (f) => api.setVolume(Math.abs(f * VOLUME_MAX - 1) < 0.02 ? 1 : Math.round(f * VOLUME_MAX * 100) / 100),
        end: () => api.hold(false),
      });
      root.append(button, slider);
      return root;
    },
    update(root, { s }) {
      const level = s.muted ? 0 : s.volume || 0;
      root.style.setProperty('--vol', String(Math.min(level, VOLUME_MAX) / VOLUME_MAX)); // where the thumb is (0..1 of the bar)
      const over = Math.max(0, Math.min(1, (level - 1) / (VOLUME_MAX - 1))); // 0 at 100%, 1 at 150%
      root.style.setProperty('--vol-colour', heat(over));
      root.classList.toggle('is-over', level > 1.001);
      const name = level === 0 ? 'mute' : level < 0.5 ? 'volumeLow' : 'volume';
      const button = root.firstChild;
      if (button.dataset.icon !== name) {
        button.dataset.icon = name;
        button.replaceChildren(icon(name));
      }
      button.dataset.tip = s.muted ? 'Unmute' : 'Mute';
    },
  },
  {
    id: 'time',
    slot: 'left',
    hideBelow: 430,
    show: ({ s }) => !s.isLive || !s.liveHead,
    mount() {
      const root = el('div', 'time');
      root.append(el('span', 'time-now'), el('span', 'time-total'));
      return root;
    },
    tick(root, api) {
      const { s } = api.ctx;
      let now;
      let total;
      if (s.ad && s.ad.showing) {
        now = 'Ad';
        total = s.duration ? ` · ${fmt(Math.max(0, s.duration - api.now()))}` : '';
      } else if (s.isLive) {
        now = `-${fmt(Math.max(0, s.seekEnd - api.now()))}`;
        total = '';
      } else {
        now = fmt(api.now());
        total = s.duration ? ` / ${fmt(s.duration)}` : '';
      }
      if (root.firstChild.textContent !== now) root.firstChild.textContent = now;
      if (root.lastChild.textContent !== total) root.lastChild.textContent = total;
    },
  },
  {
    // "Sam paused", for a few seconds after someone in the watch party does something.
    id: 'party-note',
    slot: 'left',
    hideBelow: 520,
    show: ({ party }) => !!(party && party.active && party.note && performance.now() - (party.noteAt || 0) < 6000),
    mount() {
      return el('span', 'party-note');
    },
    update(node, { party }) {
      if (node.textContent !== party.note) node.textContent = party.note;
    },
  },
  {
    id: 'live',
    slot: 'left',
    show: ({ s }) => !!s.isLive && !(s.ad && s.ad.showing),
    mount(api) {
      const button = el('button', 'live', 'LIVE');
      button.type = 'button';
      button.tabIndex = -1;
      button.addEventListener('click', () => api.player('goLive'));
      return button;
    },
    update(button, { s }) {
      button.classList.toggle('behind', !s.liveHead);
      button.dataset.tip = s.liveHead ? 'You are watching live' : 'Jump to live';
    },
  },
  {
    id: 'skip-ad',
    slot: 'left',
    show: ({ s }) => !!(s.ad && s.ad.skippable),
    mount(api) {
      const button = el('button', 'pill-btn', 'Skip ad');
      button.type = 'button';
      button.tabIndex = -1;
      button.addEventListener('click', () => api.player('skipAd'));
      return button;
    },
  },

  // ---- bottom right -----------------------------------------------------------
  {
    // Speed, always out on the bar: the number is the speed (click it for 1x), the
    // slider sets any speed from RATE_MIN to RATE_MAX in RATE_STEP steps, so is the wheel.
    id: 'speed',
    slot: 'right',
    hideBelow: 680,
    show: (ctx) => hasVideo(ctx) && ctx.s.rates.length > 0 && !(ctx.s.ad && ctx.s.ad.showing),
    mount(api) {
      const root = el('div', 'speed');
      const value = el('button', 'speed-value');
      value.type = 'button';
      value.tabIndex = -1;
      value.dataset.tip = 'Normal speed';
      value.addEventListener('click', () => api.setRate(1));
      const slider = el('div', 'speed-slider');
      slider.dataset.tip = 'Speed';
      slider.dataset.key = '< >';
      const track = el('div', 'speed-track');
      track.append(el('div', 'speed-one'), el('div', 'speed-fill'));
      slider.append(track, el('div', 'speed-thumb'));
      dragFraction(slider, {
        start: () => api.hold(true),
        move: (f) => api.setRate(rateAt(f)),
        end: () => api.hold(false),
      });
      slider.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          e.stopPropagation();
          api.setRate((api.ctx.s.rate || 1) + (e.deltaY < 0 ? RATE_STEP : -RATE_STEP));
        },
        { passive: false },
      );
      root.append(value, slider);
      root.style.setProperty('--one', String(fractionOf(1)));
      return root;
    },
    update(root, { s }) {
      const rate = s.rate || 1;
      root.style.setProperty('--rate', String(fractionOf(rate)));
      const text = rateText(rate);
      if (root.firstChild.textContent !== text) root.firstChild.textContent = text;
      root.classList.toggle('is-normal', Math.abs(rate - 1) < 0.001);
    },
  },
  {
    id: 'party',
    slot: 'right',
    icon: 'party',
    tip: ({ party, w }) => (w.sideOpen ? 'Hide the party panel' : party.connecting ? 'Watch party (connecting…)' : `Watch party (${party.members.length}): chat, drawing`),
    show: ({ party }) => !!(party && party.active),
    active: ({ w }) => !!w.sideOpen,
    run: (api, element) => api.toggleParty(element),
    update(button, { party }) {
      button.dataset.count = String((party.members || []).length || '…');
    },
  },
  {
    id: 'queue',
    slot: 'right',
    icon: 'queue',
    tip: ({ queue }) => `Queue (${queue.length})`,
    show: ({ s, queue }) => !!s.source && queue.length > 0,
    hideBelow: 300,
    run: (api, element) => api.toggleQueue(element),
    update(button, { queue }) {
      button.dataset.count = String(queue.length);
    },
  },
  {
    id: 'captions',
    slot: 'right',
    icon: 'captions',
    tip: ({ s }) => (s.captions.on ? 'Turn captions off' : 'Captions'),
    key: 'C',
    show: (ctx) => hasVideo(ctx) && !!ctx.s.captions && ctx.s.captions.available,
    active: ({ s }) => s.captions.on,
    hideBelow: 380,
    run: (api) => api.player('toggleCaptions'),
  },
  {
    id: 'chat',
    slot: 'right',
    icon: 'chat',
    tip: ({ s, w }) => (s.isLive ? (w.chatOpen ? 'Hide live chat' : 'Live chat') : w.chatOpen ? 'Hide chat replay' : 'Chat replay'),
    key: 'H',
    show: ({ s, w }) => !!s.chatAvailable || !!w.chatOpen,
    active: ({ w }) => w.chatOpen,
    hideBelow: 340,
    run: (api) => api.send('chat:toggle'),
  },
  {
    id: 'settings',
    slot: 'right',
    icon: 'settings',
    tip: 'Quality and speed',
    show: hasVideo,
    hideBelow: 300,
    run: (api, element) => api.toggleSettings(element),
  },
  {
    id: 'fullscreen',
    slot: 'right',
    icon: ({ w }) => (w.fullscreen ? 'fullscreenExit' : 'fullscreen'),
    tip: ({ w }) => (w.fullscreen ? 'Exit full screen' : 'Full screen'),
    key: 'F',
    run: (api) => api.send('window:fullscreen'),
  },
];
