'use strict';
// One video window. It is a frameless window holding up to three stacked views:
//
//   page     the video site's real page (YouTube watch page, Twitch player page),
//            restyled so only the <video> shows
//   overlay  Pane's own transparent UI (src/overlay), drawn on top, takes all input
//   side     the watch party panel (src/overlay/side.html), slides out on the right
//   chat     the site's live chat, docked on the right when open (right of the party panel)
//
// The site's page is never clicked or typed into; it is driven through the
// provider's agent.js and reports back through providers/preload.js. Everything
// site-specific comes from the provider (src/main/providers/<name>/).

const { BaseWindow, WebContentsView, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const drag = require('./native-drag');
const magnets = require('./magnets');
const providers = require('./providers');
const history = require('./history');
const adblock = require('./adblock');
const { PARTITION, getSession } = require('./accounts');

const OVERLAY_PRELOAD = path.join(__dirname, '..', 'overlay', 'preload.js');
const OVERLAY_HTML = path.join(__dirname, '..', 'overlay', 'index.html');
const SIDE_HTML = path.join(__dirname, '..', 'overlay', 'side.html');
const SIDE_WIDTH = 300;
const VOLUME_MAX = 1.5; // 150%: past 100% the page boosts the sound itself (agent-core.js)
const SLIDE_MS = 340; // the party panel / live chat sliding out from behind the video
// What the party panel hears besides the overlay (toOverlay forwards these).
const SIDE_CHANNELS = new Set(['party', 'party-chat', 'party-react', 'party-prefs', 'draw-tool', 'config', 'win']);
const ICON = path.join(__dirname, '..', '..', 'assets', 'icon.png');

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

const KINDS = ['video', 'live', 'channel', 'clip'];
// Playback speed the slider and keys allow.
const RATE_MIN = 0.25;
const RATE_MAX = 3;

// Development probes (PANE_PROBE) keep their windows off-screen and never take focus,
// so they can run while the PC is in use. PANE_PROBE_SHOW=1 puts them on screen again.
const QUIET = !!process.env.PANE_PROBE && !process.env.PANE_PROBE_SHOW;
const OFFSCREEN = { x: -9000, y: -9000 };

// Everything that arrives from the site's page is untrusted: copy field by field.
// A field the agent reports but this function doesn't copy never reaches the UI.
function sanitize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const captions = raw.captions || {};
  const ad = raw.ad || {};
  return {
    hasPlayer: !!raw.hasPlayer,
    ready: !!raw.ready,
    error: str(raw.error, 240) || null,
    gate: str(raw.gate, 160) || null,
    signedIn: typeof raw.signedIn === 'boolean' ? raw.signedIn : null,
    id: typeof raw.id === 'string' && /^[\w:.-]{1,140}$/.test(raw.id) ? raw.id : null,
    kind: KINDS.includes(raw.kind) ? raw.kind : 'video',
    title: str(raw.title, 200),
    subtitle: str(raw.subtitle, 200),
    isLive: !!raw.isLive,
    width: num(raw.width),
    height: num(raw.height),
    paused: !!raw.paused,
    ended: !!raw.ended,
    buffering: !!raw.buffering,
    time: num(raw.time),
    duration: num(raw.duration),
    buffered: num(raw.buffered),
    seekStart: num(raw.seekStart),
    seekEnd: num(raw.seekEnd),
    liveHead: !!raw.liveHead,
    volume: clamp(num(raw.volume, 1), 0, VOLUME_MAX),
    muted: !!raw.muted,
    rate: num(raw.rate, 1),
    rates: Array.isArray(raw.rates) ? raw.rates.slice(0, 24).map(Number).filter(Number.isFinite) : [],
    quality: str(raw.quality, 24),
    qualityLabel: str(raw.qualityLabel, 24),
    qualityPref: str(raw.qualityPref, 64) || 'auto',
    qualities: Array.isArray(raw.qualities)
      ? raw.qualities.slice(0, 32).map((q) => ({ key: str(q && q.key, 64), label: str(q && q.label, 32) }))
      : [],
    captions: { available: !!captions.available, on: !!captions.on },
    ad: { showing: !!ad.showing, skippable: !!ad.skippable, covered: false },
    chatAvailable: !!raw.chatAvailable,
    uptime: num(raw.uptime), // a live stream: seconds it has been on
    rewound: typeof raw.rewound === 'string' && /^\d{1,20}$/.test(raw.rewound) ? raw.rewound : '', // a live stream played from its recording: the recording's id
  };
}

class PlayerWindow {
  /**
   * @param {object} manager  the app-level window manager (main.js)
   * @param {{bounds?: Electron.Rectangle, size?: {width:number,height:number}}} [opts]
   */
  constructor(manager, opts = {}) {
    const cfg = config.get();
    getSession();
    this.manager = manager;
    this.destroyed = false;
    this.source = null; // what this window is playing: {provider, kind, id, url}
    this.provider = null; // the provider module for this.source
    this.hist = {}; // history bookkeeping for the current load
    this.state = { source: false };
    this.everReady = false;
    this.ratio = 16 / 9;
    this.title = 'Pane';
    this.page = null;
    this.chatView = null;
    this.chatOpen = false;
    this.chatUrl = null;
    this.chatWidth = clamp(num(cfg.chat.width, 340), 240, 640);
    // Watch party panel: its own view, right of the video (the window grows to make room).
    this.sideView = null;
    this.sideOpen = false;
    this.sideWidth = SIDE_WIDTH;
    this.shownPx = 0; // width of the panels as drawn right now (moves during a slide)
    this.slide = null; // the running slide animation
    this.drawTool = { on: false, color: '#ff4d4d', size: 0.005, kind: 'pen', fade: 0 }; // drawing tool, shared by overlay and panel
    this.partyPrefs = {}; // party member id -> { drawings: bool, cursor: bool } (what this window shows)
    this.audio = { volume: clamp(num(cfg.playback.startVolume, 1), 0, VOLUME_MAX), muted: !!cfg.playback.startMuted };
    this.quality = cfg.playback.quality || 'auto';
    this.rate = 1; // playback speed; kept for every video this window plays
    // Videos waiting to play in this window, oldest first: [{ source, title, thumb }]
    this.queue = [];
    this.endHandled = false;
    this.party = null; // the watch party this window is in (party.js), if any
    this.stateAt = 0; // when the last player state arrived
    this.loadTimer = null;

    const size = opts.bounds || opts.size || { width: cfg.window.width, height: cfg.window.height };
    const minWidth = clamp(num(cfg.window.minWidth, 240), 160, 800);
    this.minVideoWidth = minWidth;
    this.win = new BaseWindow({
      ...(opts.bounds || size),
      ...(QUIET ? OFFSCREEN : null),
      minWidth,
      minHeight: Math.round(minWidth / this.ratio),
      frame: false,
      show: false,
      backgroundColor: '#000000',
      title: 'Pane',
      icon: fs.existsSync(ICON) ? ICON : undefined,
    });

    this.overlay = new WebContentsView({
      webPreferences: { preload: OVERLAY_PRELOAD, sandbox: true, contextIsolation: true, transparent: true },
    });
    this.overlay.setBackgroundColor('#00000000');
    this.win.contentView.addChildView(this.overlay);
    const owc = this.overlay.webContents;
    owc.on('will-navigate', (e) => e.preventDefault()); // e.g. a link dropped on the window
    owc.setWindowOpenHandler(() => ({ action: 'deny' }));
    owc.once('did-finish-load', () => this.reveal());
    owc.loadFile(OVERLAY_HTML);
    setTimeout(() => this.reveal(), 1500);

    drag.styleWindow(this.win, { rounded: cfg.window.roundedCorners !== false });
    this.win.setContentSize(size.width, size.height);
    this.win.setAspectRatio(this.ratio);
    this.layout();
    this.bindWindowEvents();
    // Opened beside another window (manager.create): its place, in visible pixels, so the seam
    // is flush. Set now, and again once it is shown: a hidden window's border can't be measured.
    this.seat = opts.seat || null;
    if (this.seat) drag.setPixelBounds(this.win, this.seat);
  }

  reveal() {
    if (this.destroyed || this.win.isVisible()) return;
    if (QUIET) this.win.showInactive();
    else this.win.show();
    if (this.seat) {
      drag.setPixelBounds(this.win, this.seat);
      this.seat = null;
      this.layout();
      magnets.refreshSoon();
    }
  }

  bindWindowEvents() {
    const win = this.win;
    win.on('resize', () => this.layout());
    win.on('resized', () => {
      this.sizing = null;
      // a group resized as one (magnets.js) is left exactly as it was laid out
      if (!magnets.onResized(this) && !this.chatW()) this.tidyShape();
      this.manager.rememberSize(this.videoSize());
    });
    win.on('focus', () => {
      this.manager.setActive(this);
      magnets.onFocus(this); // the windows stuck to this one come to the front with it
      this.overlay.webContents.focus();
      this.sendWinState();
    });
    win.on('blur', () => {
      drag.stop(win);
      this.sendWinState();
    });
    for (const event of ['maximize', 'unmaximize', 'always-on-top-changed', 'restore']) {
      win.on(event, () => {
        this.layout();
        this.sendWinState();
        this.manager.refreshPriority();
      });
    }
    win.on('minimize', () => magnets.onMinimize(this)); // the windows stuck to it go down with it
    win.on('restore', () => magnets.onRestore(this)); // and come back with it
    for (const event of ['maximize', 'unmaximize', 'restore', 'minimize', 'show', 'hide', 'enter-full-screen', 'leave-full-screen', 'move', 'resize']) win.on(event, () => magnets.refreshSoon());
    win.on('enter-full-screen', () => {
      this.layout();
      this.sendWinState();
    });
    win.on('leave-full-screen', () => {
      this.applyAspectLock();
      this.layout();
      this.sendWinState();
    });
    // Resizing is done by hand so the window grows and shrinks around the point opposite
    // the one being dragged: drag a side and the middle of the other side stays put
    // (the window grows evenly both ways across); drag a corner and the opposite corner
    // stays put. It also keeps the *video area* in shape when the chat panel is open,
    // which the native aspect lock can't do.
    win.on('will-resize', (event, next, details) => {
      if (win.isFullScreen() || win.isMaximized()) return;
      const edge = (details && details.edge) || 'bottom-right';
      // Stuck to other Pane windows: the whole group resizes like one big window (magnets.js).
      if (magnets.onWillResize(this, event, edge)) return;
      event.preventDefault();
      const now = Date.now();
      // The shape the window had when this drag began ('resized' ends a drag).
      if (!this.sizing || this.sizing.edge !== edge || now - this.sizing.at > 1500) this.sizing = { edge, from: win.getBounds(), guard: magnets.resizeGuard(this) };
      this.sizing.at = now;
      const { from } = this.sizing;
      const f = this.frame();
      const cw = this.chatW();
      let vw = next.width - f.w - cw;
      if (edge === 'top' || edge === 'bottom') vw = Math.round((next.height - f.h) * this.ratio);
      vw = Math.max(vw, this.minVideoWidth);
      const place = (v) => {
        const width = v + cw + f.w;
        const height = Math.round(v / this.ratio) + f.h;
        let x = from.x + Math.round((from.width - width) / 2);
        let y = from.y + Math.round((from.height - height) / 2);
        if (edge.includes('left')) x = from.x + from.width - width;
        else if (edge.includes('right')) x = from.x;
        if (edge.includes('top')) y = from.y + from.height - height;
        else if (edge.includes('bottom')) y = from.y;
        return { x, y, width, height };
      };
      // Growing stops at the edge of the screen (magnets.js resizeGuard): the biggest size that fits.
      const guard = this.sizing.guard;
      const fits = (v) => {
        const r = place(v);
        return guard.fit(r, edge) ? r : null;
      };
      const startVw = from.width - f.w - cw;
      let to = guard && vw > startVw ? fits(vw) : place(vw);
      if (!to) {
        let lo = startVw;
        let hi = vw;
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (fits(mid)) lo = mid;
          else hi = mid;
        }
        to = fits(lo) || place(lo);
      }
      win.setBounds(to);
    });
    // Moving: the magnets between Pane windows (magnets.js) place a dragged window themselves.
    win.on('will-move', (event) => {
      if (win.isFullScreen() || win.isMaximized()) return;
      magnets.onWillMove(this, event);
    });
    win.on('moved', () => magnets.onMoved(this));
    win.on('closed', () => this.dispose());
  }

  // ---- magnets (magnets.js) --------------------------------------------------------------

  /**
   * Dropped against another Pane window: take its size (its height side by side, its width
   * stacked; the video keeps its own shape, so two 16:9 videos end up exactly the same), staying
   * flush with it. Animated, in pixels.
   */
  matchNeighbour(o, side, done, free) {
    const win = this.win;
    const mine = drag.pixelRect(win);
    const R = drag.pixelRect(o.win);
    if (!mine || !R || win.isFullScreen() || win.isMaximized()) return;
    const scale = screen.getDisplayMatching(win.getBounds()).scaleFactor || 1;
    const f = this.frame();
    const fw = Math.round(f.w * scale);
    const fh = Math.round(f.h * scale);
    const panels = Math.round(this.chatW() * scale);
    let W;
    let H;
    if (Math.abs(this.ratio - o.ratio) < 0.01 && this.chatW() === o.chatW()) {
      // same shape of video and the same panels: simply the same window, to the pixel
      W = R.width;
      H = R.height;
    } else if (side === 'right' || side === 'left') {
      H = R.height;
      W = Math.round((H - fh) * this.ratio) + panels + fw;
    } else {
      W = R.width;
      H = Math.round((W - fw - panels) / this.ratio) + fh;
    }
    let x = mine.x;
    let y = mine.y;
    if (side === 'right') x = R.x + R.width;
    if (side === 'left') x = R.x + 0 - W;
    if (side === 'below') y = R.y + R.height;
    if (side === 'above') y = R.y - H;
    if (side === 'right' || side === 'left') y = R.y;
    else x = R.x;
    const to = { x, y, width: W, height: H };
    if (free && !free(to)) return; // that place is taken: stay as dropped
    if (Math.abs(W - mine.width) <= 1 && Math.abs(H - mine.height) <= 1 && x === mine.x && y === mine.y) return;
    win.setAspectRatio(0);
    win.setMinimumSize(1, 1);
    const started = Date.now();
    const timer = setInterval(() => {
      if (this.destroyed) return clearInterval(timer);
      const k = Math.min(1, (Date.now() - started) / 180);
      const e = 1 - (1 - k) ** 3;
      const lerp = (a, z) => Math.round(a + (z - a) * e);
      drag.setPixelBounds(win, { x: lerp(mine.x, to.x), y: lerp(mine.y, to.y), width: lerp(mine.width, to.width), height: lerp(mine.height, to.height) });
      this.layout();
      if (k >= 1) {
        clearInterval(timer);
        this.applyAspectLock();
        // the lock may trim a pixel to its own idea of the video's shape; same size wins here
        drag.setPixelBounds(win, to);
        this.layout();
        this.manager.rememberSize(this.videoSize());
        if (done) done();
      }
      return undefined;
    }, 12);
  }

  dispose() {
    if (this.destroyed) return;
    magnets.forget(this);
    if (this.party) this.party.leave();
    this.destroyed = true;
    clearTimeout(this.loadTimer);
    if (this.slide) clearInterval(this.slide.timer);
    for (const view of [this.page, this.chatView, this.sideView, this.overlay]) {
      try {
        if (view && !view.webContents.isDestroyed()) view.webContents.close();
      } catch {}
    }
    this.manager.remove(this);
  }

  // ---- talking to the overlay -------------------------------------------------

  toOverlay(channel, data) {
    if (this.destroyed) return;
    const wc = this.overlay.webContents;
    if (!wc.isDestroyed()) wc.send(`pane:${channel}`, data);
    if (this.sideView && SIDE_CHANNELS.has(channel) && !this.sideView.webContents.isDestroyed()) this.sideView.webContents.send(`pane:${channel}`, data);
  }

  /** To the party panel's page only (what happens on the panel's own edges: magnets.js). */
  toSide(channel, data) {
    if (this.destroyed || !this.sideView || this.sideView.webContents.isDestroyed()) return;
    this.sideView.webContents.send(`pane:${channel}`, data);
  }

  winState() {
    const win = this.win;
    return {
      pinned: win.isAlwaysOnTop(),
      maximized: win.isMaximized(),
      fullscreen: win.isFullScreen(),
      focused: win.isFocused(),
      chatOpen: this.chatOpen,
      sideOpen: this.sideOpen,
    };
  }

  sendWinState() {
    if (!this.destroyed) this.toOverlay('win', this.winState());
  }

  // ---- loading a video --------------------------------------------------------

  /**
   * @param {{fromParty?: boolean}} [opts] fromParty: the watch party asked for it (don't tell the party again)
   * @returns {boolean} false if the text was not a link Pane can play
   */
  load(input, opts = {}) {
    const source = typeof input === 'string' ? providers.parse(input, { typed: true }) : input;
    const provider = source && providers.get(source.provider);
    if (!provider) {
      this.toOverlay('toast', { kind: 'error', text: "Pane can't open that" });
      return false;
    }
    if (provider.local && this.party) {
      // The others don't have the file, and Pane doesn't send it to them.
      this.toOverlay('toast', { kind: 'error', text: "A file on your PC can't be played in a watch party" });
      return false;
    }
    this.source = source;
    this.provider = provider;
    this.hist = {};
    this.everReady = false;
    this.accepting = false; // ignore reports from the page we are leaving
    this.stalled = null;
    this.endHandled = false;
    this.rewind = null;
    this.closeChat();
    this.ensurePage();
    this.state = { source: true, loading: true, provider: provider.name };
    this.toOverlay('state', this.state);
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => this.checkLoaded(), 25000);
    const page = this.page;
    this.coverAd(false);
    if (this.party && !opts.fromParty) this.party.localLoad(source);
    // The ad blocker has to be in place before the page starts loading.
    adblock.prepare(page.webContents).then(() => {
      if (this.destroyed || this.page !== page || this.source !== source) return;
      page.webContents.loadURL(source.url).catch(() => {});
    });
    return true;
  }

  /** @param {{keepTime?: boolean}} [opts] keepTime: come back at the current position, not the link's */
  reload(opts = {}) {
    if (!this.source) return;
    const s = this.state;
    // Behind live in a stream's recording: come back there, never at the live point.
    if (this.rewind && this.rewind.mode === 'vod' && s.ready && s.time > 0) return void this.rewindTo(s.time);
    if (opts.keepTime && this.provider && s.ready && s.id && !s.isLive && s.time > 5) {
      if (this.provider.own) return void this.load({ ...this.source, start: s.time });
      const resumed = providers.parse(this.provider.link(s.id, s.time) || '');
      if (resumed) return void this.load(resumed);
    }
    this.load(this.source);
  }

  /** While the ad blocker is on, an ad that gets through is never heard (and the overlay covers it). */
  coverAd(on) {
    if (on === !!this.adCovered || !this.page) return;
    this.adCovered = on;
    try {
      this.page.webContents.setAudioMuted(on);
    } catch {}
  }

  /** Stop what is playing and return this window to the start screen. */
  unload() {
    if (this.destroyed || !this.source) return;
    if (this.party) this.party.leave(); // Back = leave the watch party (the host's Back ends it)
    // Remember where playback was before letting go of the page.
    this.hist.savedAt = 0;
    this.trackHistory(this.state);
    clearTimeout(this.loadTimer);
    this.closeChat();
    this.source = null;
    this.provider = null;
    this.rewind = null;
    this.hist = {};
    this.everReady = false;
    this.accepting = false;
    this.stalled = null;
    if (this.page) {
      const page = this.page;
      this.page = null;
      this.adCovered = false;
      this.manager.unregisterPlayerContents(page.webContents);
      try {
        this.win.contentView.removeChildView(page);
        page.webContents.close();
      } catch {}
    }
    this.title = 'Pane';
    this.win.setTitle('Pane');
    this.state = { source: false };
    this.toOverlay('state', this.state);
    this.overlay.webContents.focus();
  }

  checkLoaded() {
    if (this.destroyed || this.everReady || this.state.error) return;
    const { messages } = this.provider;
    this.stalled = this.state.hasPlayer ? messages.stalled : messages.missing(this.source);
    this.setError(this.stalled);
  }

  setError(text) {
    this.state = { ...this.state, source: true, loading: false, error: text };
    this.toOverlay('state', this.state);
  }

  ensurePage() {
    if (this.page) return;
    this.page = new WebContentsView({
      webPreferences: {
        partition: PARTITION,
        preload: providers.preload,
        sandbox: true,
        contextIsolation: true,
        autoplayPolicy: 'no-user-gesture-required',
        backgroundThrottling: false,
        // the bridge in embedded frames too: on any other site the video is often in one (web/agent.js)
        nodeIntegrationInSubFrames: true,
      },
    });
    this.page.setBackgroundColor('#000000');
    // just underneath the overlay (the side panels sit lower still, behind the video)
    this.win.contentView.addChildView(this.page, Math.max(0, this.win.contentView.children.indexOf(this.overlay)));
    const wc = this.page.webContents;
    this.manager.registerPlayerContents(wc, this);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('did-navigate', () => {
      this.accepting = true;
    });
    // Put the provider's agent into the page (and, for a provider that wants it, into every
    // frame of the page). Running it again where it already runs does nothing.
    const inject = () => {
      const provider = this.provider;
      if (!provider || this.destroyed || wc.isDestroyed()) return;
      const start = (this.source && this.source.start) || 0;
      const setup = JSON.stringify({ ...this.audio, quality: this.quality, rate: this.rate, blockAds: adblock.enabled(), start, rewind: this.rewindSetup() });
      const script = `${providers.agentCore};${provider.agent};window.__paneAgent && window.__paneAgent.configure(${setup});0`;
      if (!provider.allFrames) return void wc.executeJavaScript(script, true).catch(() => {});
      try {
        for (const frame of wc.mainFrame.framesInSubtree) frame.executeJavaScript(script, true).catch(() => {});
      } catch {}
    };
    let loads = 0;
    wc.on('dom-ready', () => {
      const provider = this.provider;
      if (!provider) return;
      wc.insertCSS(provider.css, { cssOrigin: 'user' }).catch(() => {});
      inject();
      if (!provider.allFrames) return;
      // Frames arrive when they like (and many pages build them late): look again a few times.
      const mine = ++loads;
      for (const ms of [1200, 3000, 6000, 12000]) setTimeout(() => mine === loads && this.provider === provider && inject(), ms);
    });
    wc.on('did-frame-finish-load', (_e, isMainFrame) => {
      if (!isMainFrame && this.provider && this.provider.allFrames) inject();
    });
    wc.on('will-prevent-unload', (event) => event.preventDefault()); // a page's "Leave site?" never holds a window up
    wc.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) this.setError(`Couldn't reach ${this.provider && !this.provider.own ? this.provider.label : (this.source && this.source.host) || 'the site'} (${description || code}).`);
    });
    wc.on('render-process-gone', () => this.setError('The video stopped unexpectedly. Press Ctrl+R to reload.'));
    this.layout();
  }

  onAgentState(raw) {
    if (this.destroyed || !this.source || !this.accepting) return;
    const s = sanitize(raw);
    if (!s) return;
    if (this.provider.own) {
      // A file or another site's page: the id is Pane's (a hash), the name is the file's / the page's.
      s.id = this.source.id;
      s.title = this.source.title || this.pageTitle() || s.title || this.source.host || '';
      s.subtitle = this.source.host || '';
    }
    const firstPicture = s.ready && !this.everReady;
    if (s.ready) this.everReady = true;
    if (!this.everReady && !s.error && this.stalled) s.error = this.stalled;
    if (s.ready && s.width > 0 && s.height > 0 && !s.ad.showing) this.setRatio(s.width / s.height);
    if (firstPicture) this.tidyShape();
    const title = s.title || 'Pane';
    if (title !== this.title) {
      this.title = title;
      this.win.setTitle(title);
    }
    if (this.chatOpen && s.ready && this.provider.chatUrl(s) !== this.chatUrl) {
      // Another chat belongs to what plays now (a stream's live chat <-> its recording's replay): swap it.
      this.closeChat();
      if (this.provider.chatUrl(s)) this.openChat(s);
    }
    if (s.signedIn !== null) this.manager.noteSignedIn(this.provider.name, s.signedIn);
    s.ad.covered = s.ad.showing && adblock.enabled();
    this.coverAd(s.ad.covered);
    this.state = { ...s, source: true, provider: this.provider.name, loading: !this.everReady && !s.error };
    this.stateAt = Date.now();
    this.toOverlay('state', this.state);
    this.trackHistory(this.state);
    this.followRewind(this.state);
    if (!this.source) return;
    if (this.party) this.party.onState();
    // In a watch party only the host moves the shared queue on.
    const advances = !this.party || this.party.isHost;
    if (advances && s.ended && s.ready && !this.endHandled && this.queue.length) {
      this.endHandled = true;
      this.hist.savedAt = 0; // the finished video's history entry is written before moving on
      this.trackHistory(this.state);
      this.playNext();
    }
  }

  /** The page's own title, when it says something (not an address, not a notification count). */
  pageTitle() {
    let title = '';
    try {
      title = this.page.webContents.getTitle() || '';
    } catch {}
    title = title.replace(/^\(\d+\+?\)\s*/, '').trim();
    return /^(https?:|about:|[\w.-]+\.\w+(:\d+)?\/)/i.test(title) ? '' : title.slice(0, 200);
  }

  // ---- queue ------------------------------------------------------------------

  /** What the overlay shows of the queue. */
  queueState() {
    return this.queue.map((q) => ({ title: q.title, thumb: q.thumb, provider: q.source.provider }));
  }

  sendQueue() {
    this.toOverlay('queue', this.queueState());
    if (this.party && this.party.isHost) this.party.queueChanged();
  }

  /** In a watch party a guest's queue is the host's: changes go to the host. */
  partyQueue(op, extra = {}) {
    if (!this.party || this.party.isHost) return false;
    this.party.queueOp({ op, ...extra });
    return true;
  }

  /** Add a video to the end of this window's queue. With nothing playing, it plays now. */
  enqueue(input, opts = {}) {
    const source = typeof input === 'string' ? providers.parse(input, { typed: true }) : input;
    if (!source || !providers.get(source.provider)) {
      this.toOverlay('toast', { kind: 'error', text: "Pane can't open that" });
      return false;
    }
    if (providers.get(source.provider).local && this.party) {
      this.toOverlay('toast', { kind: 'error', text: "A file on your PC can't be played in a watch party" });
      return false;
    }
    if (!opts.fromParty && this.partyQueue('add', { link: source.url })) {
      this.toOverlay('toast', { kind: 'info', text: 'Added to the party queue' });
      return true;
    }
    if (!this.source) return this.load(source);
    const provider = providers.get(source.provider);
    const entry = { source, title: provider.queueLabel(source), thumb: provider.thumbnail({ id: source.id }) || null };
    this.queue.push(entry);
    this.sendQueue();
    this.toOverlay('toast', { kind: 'info', text: `Added to queue · ${this.queue.length} waiting` });
    // A better name for it, when the site will say (YouTube's public oEmbed; no sign-in needed).
    if (provider.fetchTitle) {
      provider
        .fetchTitle(source, getSession())
        .then((title) => {
          if (title && this.queue.includes(entry)) {
            entry.title = title.slice(0, 200);
            this.sendQueue();
          }
        })
        .catch(() => {});
    }
    return true;
  }

  /** Play the next queued video (or the one at `index`) in this window. */
  playNext(index = 0) {
    if (this.destroyed || index < 0 || index >= this.queue.length) return false;
    if (this.partyQueue(index === 0 ? 'next' : 'play', { index })) return true;
    const [entry] = this.queue.splice(index, 1);
    this.sendQueue();
    if (this.source) {
      this.hist.savedAt = 0;
      this.trackHistory(this.state);
    }
    return this.load(entry.source);
  }

  dequeue(index) {
    if (index < 0 || index >= this.queue.length) return;
    if (this.partyQueue('remove', { index })) return;
    this.queue.splice(index, 1);
    this.sendQueue();
  }

  clearQueue() {
    if (this.partyQueue('clear')) return;
    this.queue = [];
    this.sendQueue();
  }

  /** Keep this window's entry in the watch history fresh (position, title, thumbnail). */
  trackHistory(s) {
    const cfg = config.get().history;
    if (!cfg.enabled || !s.ready || !s.id || s.error || s.ad.showing) return;
    const now = Date.now();
    const h = this.hist;
    if (h.id !== s.id) Object.assign(h, { id: s.id, startedAt: now, savedAt: 0, thumbAt: 0, bumped: false });
    const provider = this.provider;
    const needsFrame = !provider.thumbnail(s) && !h.thumbAt;
    if (h.bumped && now - h.savedAt < (needsFrame ? 2500 : 10000)) return;
    h.savedAt = now;
    const info = {
      id: s.id,
      kind: s.kind,
      title: s.title,
      subtitle: s.subtitle,
      live: s.isLive,
      duration: s.isLive ? 0 : Math.round(s.duration),
      position: s.isLive ? 0 : Math.round(s.time),
    };
    const remote = provider.thumbnail(s);
    if (remote) info.thumb = remote;
    if (provider.own && this.source && this.source.link) info.link = this.source.link; // to open it again
    history.touch(provider.name, info, { bump: !h.bumped });
    h.bumped = true;
    // Sites without a thumbnail address get a frame from the player, refreshed now and then.
    if (!remote && !s.paused && now - h.startedAt > 2500 && now - h.thumbAt > 5 * 60 * 1000) {
      h.thumbAt = now;
      const id = s.id;
      this.page.webContents
        .capturePage()
        .then((image) => history.saveThumb(provider.name, id, image))
        .catch(() => {});
    }
  }

  /** Run a command from the provider's agent.js `commands`. */
  player(name, arg, opts = {}) {
    if (this.destroyed || !this.page) return;
    if (name === 'setVolume') {
      this.audio.volume = clamp(num(arg, 1), 0, VOLUME_MAX);
      if (this.audio.volume > 0) this.audio.muted = false;
    } else if (name === 'setMuted') {
      this.audio.muted = !!arg;
    } else if (name === 'setQuality') {
      this.quality = String(arg || 'auto');
    } else if (name === 'setRate') {
      arg = clamp(Math.round(num(arg, 1) * 1000) / 1000, RATE_MIN, RATE_MAX);
      if (!opts.transient) {
        this.rate = arg; // transient: the watch party catching up or a held speed, not the user's speed
        if (this.heldFrom !== undefined && this.heldFrom !== null && !opts.fromParty) {
          // The user picked a speed while one was held / locked: that wins, the hold is over.
          this.heldFrom = null;
          this.toOverlay('rate-unlocked');
        }
      }
    }
    if (opts.flash) {
      let icon = opts.flash;
      if (name === 'toggle') icon = this.state.paused ? 'play' : 'pause';
      this.toOverlay('flash', { icon });
    }
    // In a watch party, play/pause/seek/speed are shared: the party runs them (party.js).
    if (this.party && !opts.fromParty && this.party.localAction(name, arg)) return;
    if (this.rewindCommand(name, arg)) return;
    const js = `window.__paneAgent && window.__paneAgent.cmd(${JSON.stringify(String(name))}, ${JSON.stringify(arg === undefined ? null : arg)});0`;
    this.page.webContents.executeJavaScript(js, true).catch(() => {});
  }

  // ---- rewinding a live stream (a provider's `rewind`; see providers/twitch/rewind.js) --------

  /** What the page's agent is told: the recording of the broadcast that is live, if there is one. */
  rewindSetup() {
    const r = this.rewind;
    return r && r.vod ? { vod: r.vod, login: r.login, mode: r.mode } : null;
  }

  /** Called with every state: look for the recording once, and go live again when the recording runs out. */
  followRewind(s) {
    const tool = this.provider && this.provider.rewind;
    if (!tool || !s.ready || !s.isLive) return;
    const r = this.rewind;
    if (this.party) {
      // Not in a watch party (rewind.js says why): back to plain live.
      if (!r || !r.vod) return;
      if (r.mode === 'vod') return void this.rewindLive();
      this.rewind = null;
      this.configureAgent({ rewind: null });
      return;
    }
    if (r && r.vod && r.mode === 'vod') {
      // Caught up with the stream (a faster speed, or the recording stopped growing): live again.
      if (s.rewound && s.seekEnd > 0 && s.seekEnd - s.time < tool.HEAD * 0.6) this.rewindLive();
      return;
    }
    const login = tool.login(s.id);
    if (!login || !(s.uptime > 0)) return;
    const now = Date.now();
    if (r && (r.vod || r.looking || r.login !== login || now < r.retryAt)) return;
    // A stream that has only just started has no recording listed yet: look again later, a few times.
    const tries = r ? r.tries + 1 : 1;
    if (tries > 4) return;
    const mine = (this.rewind = { login, vod: null, mode: 'live', looking: true, tries, retryAt: 0 });
    tool.find(login, s.uptime, PARTITION).then((vod) => {
      if (this.rewind !== mine) return;
      mine.looking = false;
      mine.retryAt = Date.now() + 4 * 60 * 1000;
      if (!vod || this.destroyed || this.party) return;
      mine.vod = vod;
      this.configureAgent({ rewind: this.rewindSetup() });
    });
  }

  configureAgent(opts) {
    if (!this.page) return;
    this.page.webContents.executeJavaScript(`window.__paneAgent && window.__paneAgent.configure(${JSON.stringify(opts)});0`, true).catch(() => {});
  }

  /**
   * Seeking in a live stream that has a recording. Live page: going back loads the recording
   * there (and so does resuming after a pause: you carry on where you stopped, not at the live
   * point). Recording: going to the end loads the live page. True when the command was taken.
   */
  rewindCommand(name, arg) {
    const r = this.rewind;
    const tool = this.provider && this.provider.rewind;
    const s = this.state;
    if (!tool || !r || !r.vod || !s.ready || !s.isLive) return false;
    const end = s.seekEnd;
    let target = null;
    if (name === 'seek') target = num(arg, NaN);
    else if (name === 'seekBy') target = s.time + num(arg, NaN);
    else if (name === 'seekFraction') target = end * clamp(num(arg, NaN), 0, 1);
    if (r.mode === 'live') {
      if (target !== null) {
        // The recording trails the stream, so the nearest place to land is a little behind live.
        if (Number.isFinite(target) && target < end - 1) this.rewindTo(Math.max(0, Math.min(target, end - tool.HEAD - 5)));
        return true; // forward from live: there is nothing there
      }
      if ((name === 'play' || name === 'toggle') && s.paused && end - s.time > tool.HEAD) {
        this.rewindTo(s.time);
        return true;
      }
      return false;
    }
    if (name === 'goLive' || (target !== null && Number.isFinite(target) && target > end - tool.HEAD)) {
      this.rewindLive();
      return true;
    }
    return false;
  }

  /** Play the live stream's recording from `time` seconds into the broadcast. */
  rewindTo(time) {
    const r = this.rewind;
    if (!r || !r.vod || !this.page) return;
    r.mode = 'vod';
    this.swapPage(this.provider.rewind.url(r.vod, time));
  }

  /** Back to the live stream itself. */
  rewindLive() {
    const r = this.rewind;
    if (!r || !this.page || !this.source) return;
    r.mode = 'live';
    this.swapPage(this.source.url);
  }

  /** Another page for the same source (a stream <-> its recording): the spinner shows until it plays. */
  swapPage(url) {
    const page = this.page;
    const source = this.source;
    this.everReady = false;
    this.accepting = false;
    this.stalled = null;
    this.state = { ...this.state, ready: false, loading: true, error: null };
    this.toOverlay('state', this.state);
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => this.checkLoaded(), 25000);
    this.coverAd(false);
    adblock.prepare(page.webContents).then(() => {
      if (this.destroyed || this.page !== page || this.source !== source) return;
      page.webContents.loadURL(url).catch(() => {});
    });
  }

  /**
   * Click and hold on the video: 2x while held, then back to the window's own speed.
   * (In a watch party this is a speed change like any other, so everyone goes 2x.)
   */
  /** Click and hold: a temporary speed (2x, or what the drag up/down chose); off = back to the window's own. */
  holdRate(on, rate) {
    if (on) {
      const r = clamp(num(rate, 2), RATE_MIN, RATE_MAX);
      if (this.heldFrom === undefined || this.heldFrom === null) this.heldFrom = this.rate || 1;
      this.player('setRate', r, { transient: true });
    } else if (this.heldFrom !== undefined && this.heldFrom !== null) {
      const back = this.heldFrom;
      this.heldFrom = null;
      this.player('setRate', back);
    }
  }

  toggleMute(opts = {}) {
    const muted = !this.state.muted;
    if (opts.flash) this.toOverlay('flash', { icon: muted ? 'mute' : 'volume' });
    this.player('setMuted', muted);
  }

  // ---- size & shape -----------------------------------------------------------

  /** Width of everything right of the video: the party panel and the live chat. */
  chatW() {
    return (this.sideOpen ? this.sideWidth : 0) + (this.chatOpen ? this.chatWidth : 0);
  }

  /** Windows keeps a hairline of non-client frame even on frameless windows. */
  frame() {
    const b = this.win.getBounds();
    const c = this.win.getContentBounds();
    return { w: Math.max(0, b.width - c.width), h: Math.max(0, b.height - c.height) };
  }

  /** Size of the picture itself (window minus the panels). */
  videoSize() {
    const c = this.win.getContentBounds();
    return { width: c.width - this.shownPx, height: c.height };
  }

  layout() {
    if (this.destroyed) return;
    const { width, height } = this.win.getContentBounds();
    // During a slide shownPx moves between the old and new panel width; the panels keep their
    // full width and the window's edge uncovers them, so they slide out from behind the video.
    const cw = Math.min(this.shownPx, Math.max(0, width - 160));
    // While a panel slides the picture stays exactly as wide as it was (no 1px wobble).
    const vw = this.slide && this.slide.videoW && this.slide.videoW < width ? this.slide.videoW : Math.max(1, width - cw);
    const area = { x: 0, y: 0, width: vw, height: Math.max(1, height) };
    if (this.page) this.page.setBounds(area);
    this.overlay.setBounds(area);
    // The panels always keep their full width (so nothing in them reflows). While one slides,
    // the part not yet uncovered is pushed left, under the video, which sits above the panels:
    // it looks like the panel was tucked behind the video and slides out from there.
    const sliding = this.slide ? this.slide.panel : null;
    const sideOn = !!this.sideView && (this.sideOpen || sliding === 'side');
    const chatOn = !!this.chatView;
    const full = (sideOn ? this.sideWidth : 0) + (chatOn ? this.chatWidth : 0);
    let hidden = Math.max(0, full - cw); // how much of the panels is still behind the video
    let x = vw;
    const place = (view, w, slidingThis) => {
      const tuck = slidingThis || !sliding ? Math.min(w, hidden) : 0;
      hidden -= tuck;
      view.setBounds({ x: x - tuck, y: 0, width: w, height });
      x += w - tuck;
    };
    // the one sliding takes the tuck first, so the other stays put
    if (sideOn && sliding === 'side') place(this.sideView, this.sideWidth, true);
    else if (sideOn && !(chatOn && sliding === 'chat')) place(this.sideView, this.sideWidth, false);
    else if (sideOn) {
      this.sideView.setBounds({ x, y: 0, width: this.sideWidth, height });
      x += this.sideWidth;
    }
    if (chatOn) place(this.chatView, this.chatWidth, sliding === 'chat');
    if (this.sideView && !sideOn) this.sideView.setBounds({ x: vw - this.sideWidth, y: 0, width: this.sideWidth, height });
  }

  applyAspectLock() {
    const win = this.win;
    const cw = this.chatW();
    const f = this.frame();
    win.setMinimumSize(this.minVideoWidth + cw + f.w, Math.round(this.minVideoWidth / this.ratio) + f.h);
    win.setAspectRatio(cw || win.isFullScreen() ? 0 : this.ratio);
  }

  setRatio(ratio) {
    if (!Number.isFinite(ratio) || ratio < 0.3 || ratio > 4) return;
    if (Math.abs(ratio - this.ratio) < 0.004) return;
    this.ratio = ratio;
    this.fitToRatio();
  }

  /**
   * Nudge the window the last pixel or two so the picture area is exactly the
   * video's shape. Only corrects small rounding drift; a shape the user chose
   * on purpose (snapped, maximised) is left alone.
   */
  tidyShape() {
    if (this.destroyed) return;
    const size = this.videoSize();
    if (size.height < 1) return;
    const drift = Math.abs(size.width / size.height / this.ratio - 1);
    if (drift > 0.002 && drift < 0.02) this.fitToRatio();
  }

  /** Reshape the window so the video area matches the video exactly (no bars). */
  fitToRatio() {
    const win = this.win;
    this.applyAspectLock();
    if (win.isFullScreen() || win.isMaximized() || win.isMinimized()) return;
    const b = win.getBounds();
    const f = this.frame();
    const cw = this.chatW();
    const area = screen.getDisplayMatching(b).workArea;
    let vw = Math.max(this.minVideoWidth, b.width - f.w - cw);
    let vh = Math.round(vw / this.ratio);
    if (vh + f.h > area.height) {
      vh = area.height - f.h;
      vw = Math.round(vh * this.ratio);
    }
    if (vw + cw + f.w > area.width) {
      vw = area.width - cw - f.w;
      vh = Math.round(vw / this.ratio);
    }
    this.placeWithin({ x: b.x, y: b.y, width: vw + cw + f.w, height: vh + f.h }, area);
  }

  placeWithin(bounds, area) {
    const x = clamp(bounds.x, area.x, Math.max(area.x, area.x + area.width - bounds.width));
    const y = clamp(bounds.y, area.y, Math.max(area.y, area.y + area.height - bounds.height));
    this.win.setBounds(QUIET ? bounds : { ...bounds, x, y }); // a probe's window stays off-screen
    this.layout();
  }

  toggleFullScreen() {
    const win = this.win;
    if (!win.isFullScreen()) win.setAspectRatio(0);
    win.setFullScreen(!win.isFullScreen());
  }

  toggleMaximize() {
    const win = this.win;
    if (win.isFullScreen()) return win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  }

  /**
   * A pin belongs to the whole magnet group: windows stuck to a pinned one are kept on top with
   * it (magnets.syncPins), or other apps' windows would show through the middle of the group.
   * `pinOwn` is the window the pin was put on; the others only have it while they are stuck to
   * it. The button shows on top / not on top for all of them, and taking it off anywhere takes
   * it off the group.
   */
  togglePin() {
    const next = !this.win.isAlwaysOnTop();
    for (const m of magnets.groupOf(this)) m.pinOwn = false;
    this.pinOwn = next;
    magnets.syncPins();
    return next;
  }

  /** Put the window on top of everything, or back among the other apps' windows. */
  setOnTop(next) {
    if (this.destroyed || this.win.isAlwaysOnTop() === next) return;
    // 'screen-saver', not Electron's default level: the default keeps the window just BELOW
    // the taskbar and puts it back there every time it is clicked. While another app is
    // full screen Windows drops the taskbar behind that app, so a click on a pinned Pane
    // sent it behind the full-screen app too. This level is plain "on top of everything".
    this.win.setAlwaysOnTop(next, 'screen-saver');
    this.sendWinState();
    this.manager.refreshPriority();
  }

  // ---- live chat --------------------------------------------------------------

  toggleChat() {
    if (this.chatOpen) this.closeChat();
    else this.openChat();
  }

  openChat(state = this.state) {
    const url = this.provider ? this.provider.chatUrl(state) : null;
    if (this.destroyed || this.chatOpen || !url) return;
    if (this.chatView) {
      // still sliding away from a close: drop it now
      try {
        this.win.contentView.removeChildView(this.chatView);
        this.chatView.webContents.close();
      } catch {}
      this.chatView = null;
    }
    const pattern = this.provider.chatPattern;
    const view = new WebContentsView({
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true },
    });
    view.setBackgroundColor('#0f0f0f');
    const wc = view.webContents;
    const external = (target) => {
      if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    };
    wc.setWindowOpenHandler(({ url: target }) => {
      external(target);
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, target) => {
      if (pattern.test(target)) return;
      event.preventDefault();
      external(target);
    });
    const replay = this.provider.chatReplay && this.provider.chatReplay.test(url) ? this.provider.chatReplay : null;
    if (replay) this.followReplay(view, replay);
    (replay ? adblock.prepare(wc) : Promise.resolve()).then(() => {
      if (!wc.isDestroyed()) wc.loadURL(url).catch(() => {});
    });
    this.chatView = view;
    this.chatUrl = url;
    this.chatOpen = true;
    this.win.contentView.addChildView(view, 0); // behind the video: it slides out from under it
    this.fitPanels(null, 'chat');
    this.sendWinState();
  }

  /**
   * A recording's chat replay (a provider's `chatReplay`, see twitch/replay.js): the chat panel
   * holds the site's own page for the recording, whose player is kept where ours is, once a
   * second, so its chat shows what was said at this point. That page is never heard.
   */
  followReplay(view, replay) {
    const wc = view.webContents;
    wc.setAudioMuted(true);
    wc.on('dom-ready', () => wc.insertCSS(replay.css).catch(() => {}));
    const timer = setInterval(() => {
      if (this.destroyed || wc.isDestroyed() || this.chatView !== view) return void clearInterval(timer);
      const s = this.state;
      if (!s.ready || wc.isLoading()) return;
      const held = s.paused || s.buffering || (s.ad && s.ad.showing);
      const time = s.time + (held ? 0 : ((Date.now() - this.stateAt) / 1000) * (s.rate || 1));
      wc.executeJavaScript(replay.script({ time, paused: !!held, rate: s.rate || 1 }), true)
        .then((got) => {
          this.replayState = got;
        })
        .catch(() => {});
    }, 1000);
  }

  closeChat() {
    if (!this.chatOpen) return;
    const view = this.chatView;
    this.chatOpen = false;
    this.chatUrl = null;
    if (this.destroyed) return;
    // It slides back behind the video first (still laid out while chatView is set), then goes.
    this.fitPanels(() => {
      if (this.chatOpen || this.chatView !== view) return;
      this.chatView = null;
      try {
        this.win.contentView.removeChildView(view);
        view.webContents.close();
      } catch {}
      this.layout();
    }, 'chat');
    this.sendWinState();
    this.overlay.webContents.focus();
  }

  // ---- panels on the right (party panel, live chat) -----------------------------------

  /**
   * Grow or shrink the window on its right edge so the open panels fit, keeping the video
   * exactly where it is and the size it is (unless the screen runs out: then the window moves
   * left / the video gets smaller, as little as needed). Animated: the panel slides out.
   */
  fitPanels(done, panel = 'side') {
    const win = this.win;
    if (this.slide) {
      clearInterval(this.slide.timer);
      this.slide = null;
    }
    const total = this.chatW();
    const finish = () => {
      this.slide = null;
      this.shownPx = total;
      this.applyAspectLock();
      this.layout();
      if (done) done();
    };
    if (this.destroyed || win.isFullScreen() || win.isMaximized() || win.isMinimized()) return finish();
    const b = win.getBounds();
    const f = this.frame();
    const area = screen.getDisplayMatching(b).workArea;
    // Only the panels' width changes; the picture keeps its exact size...
    const to = { x: b.x, y: b.y, width: b.width + total - this.shownPx, height: b.height };
    // Opening from nothing: remember the exact window, and go back to exactly that when every
    // panel is closed again (if the window wasn't resized meanwhile), so rounding between
    // screen and window pixels never makes the video creep.
    const px = drag.pixelRect(win); // the same window in screen pixels (null without the native helper)
    let basePx = null;
    if (!this.shownPx && total) this.panelBase = { width: b.width, height: b.height, shown: total, px };
    else if (!total && this.panelBase) {
      const base = this.panelBase;
      if (Math.abs(b.width - this.shownPx - base.width) <= 4 && Math.abs(b.height - base.height) <= 4) {
        to.width = base.width;
        to.height = base.height;
        if (base.px && px && base.px.height === px.height) basePx = base.px.width;
      }
      this.panelBase = null;
    }
    if (!QUIET && to.width > area.width) {
      // ...unless the screen is too narrow for both: then the picture gets smaller.
      const vw = Math.max(this.minVideoWidth, area.width - total - f.w);
      to.width = vw + total + f.w;
      to.height = Math.round(vw / this.ratio) + f.h;
    }
    if (!QUIET && to.x + to.width > area.x + area.width) to.x = Math.max(area.x, area.x + area.width - to.width);
    const from = { ...b, shown: this.shownPx };
    // No aspect lock or minimum size in the way while the width changes.
    win.setAspectRatio(0);
    win.setMinimumSize(1, 1);
    // Only the width changes (the usual case): animate it in screen pixels with the window's
    // position pinned by Windows. Going through setBounds every frame re-rounds the whole
    // rectangle at fractional display scales (175%), which shook the window by a pixel.
    const pixelSlide = !!px && to.x === b.x && to.y === b.y && to.height === b.height;
    const scale = screen.getDisplayMatching(b).scaleFactor || 1;
    const pxTo = pixelSlide ? basePx || px.width + Math.round((total - from.shown) * scale) : 0;
    const started = Date.now();
    // The picture keeps the width it has now for the whole slide (see layout()).
    const slide = { videoW: Math.max(1, win.getContentBounds().width - from.shown), panel };
    let pixels = pixelSlide;
    // Pane windows stuck to this one on its right make room: they slide along with its edge.
    const followers = pixelSlide ? magnets.rightOf(this) : [];
    const step = () => {
      if (this.destroyed || this.slide !== slide) return;
      const k = Math.min(1, (Date.now() - started) / SLIDE_MS);
      const e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2; // ease in and out
      const lerp = (a, z) => Math.round(a + (z - a) * e);
      this.shownPx = lerp(from.shown, total);
      if (pixels) {
        const w = lerp(px.width, pxTo);
        pixels = drag.setPixelSize(win, w, px.height);
        if (pixels && followers.length) drag.setPixelBoundsMany(followers.filter((f) => !f.pw.destroyed).map((f) => ({ win: f.pw.win, x: f.rect.x + w - px.width, y: f.rect.y })));
      }
      if (!pixels) win.setBounds({ x: lerp(from.x, to.x), y: lerp(from.y, to.y), width: lerp(from.width, to.width), height: lerp(from.height, to.height) });
      this.layout();
      if (k >= 1) {
        clearInterval(slide.timer);
        finish();
        if (pixels) {
          // the shape lock may nudge the width by a pixel as it is put back; the exact size wins
          drag.setPixelSize(win, pxTo, px.height);
          this.layout();
        }
      }
    };
    this.slide = slide;
    slide.timer = setInterval(step, 12);
    step();
    return undefined;
  }

  /** The watch party panel (src/overlay/side.html): open, close or toggle. */
  toggleSide(force) {
    // A further window of a party: the party panel belongs to the party's first window.
    if (this.party && this.party.parent) return void (this.party.parent.pw.destroyed || this.party.parent.pw.toggleSide(force));
    const open = typeof force === 'boolean' ? force : !this.sideOpen;
    if (open && !this.party) return;
    if (open === this.sideOpen) return;
    if (open) {
      if (!this.sideView) this.createSide();
      this.sideOpen = true;
      this.fitPanels();
    } else {
      this.sideOpen = false;
      this.fitPanels();
      this.overlay.webContents.focus();
    }
    this.sendWinState();
  }

  createSide() {
    const view = new WebContentsView({
      webPreferences: { preload: OVERLAY_PRELOAD, sandbox: true, contextIsolation: true },
    });
    view.setBackgroundColor('#141417');
    const wc = view.webContents;
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.loadFile(SIDE_HTML);
    this.sideView = view;
    this.manager.overlays.set(wc.id, this); // its commands are handled like the overlay's
    // At the very bottom, behind the video (and the live chat): it slides out from under them.
    this.win.contentView.addChildView(view, 0);
  }

  /** The party is over: close the panel and drop its page. */
  dropSide() {
    this.setDrawTool({ on: false });
    this.setPartyPrefs({});
    if (!this.sideView) return;
    const view = this.sideView;
    const remove = () => {
      if (this.sideOpen || this.sideView !== view) return;
      this.sideView = null;
      this.manager.overlays.delete(view.webContents.id);
      try {
        this.win.contentView.removeChildView(view);
        view.webContents.close();
      } catch {}
      this.layout();
    };
    if (this.sideOpen) {
      this.sideOpen = false;
      this.fitPanels(remove);
      this.sendWinState();
    } else remove();
  }

  /** Whose drawings and mouse pointer this window shows (party panel, a click on a name). */
  setPartyPrefs(prefs) {
    const next = {};
    for (const [id, p] of Object.entries(prefs || {}).slice(0, 20)) {
      if (typeof id === 'string' && id.length <= 64 && p && typeof p === 'object') next[id] = { drawings: p.drawings !== false, cursor: !!p.cursor };
    }
    this.partyPrefs = next;
    this.toOverlay('party-prefs', next);
  }

  /** The drawing tool (on/off, pen / highlighter / eraser, colour, size, fading); the overlay
   *  draws with it, the panel shows it. */
  setDrawTool(next = {}) {
    const cur = this.drawTool;
    const on = !!next.on && !!this.party;
    const color = typeof next.color === 'string' && /^#[0-9a-f]{6}$/i.test(next.color) ? next.color.toLowerCase() : cur.color;
    const size = typeof next.size === 'number' && Number.isFinite(next.size) ? clamp(next.size, 0.001, 0.16) : cur.size;
    const kind = ['pen', 'marker', 'eraser', 'line', 'arrow', 'box', 'circle', 'laser', 'liquify'].includes(next.kind) ? next.kind : cur.kind;
    const fade = typeof next.fade === 'number' && Number.isFinite(next.fade) ? clamp(next.fade, 0, 30) : cur.fade; // seconds, 0 = lines stay
    this.drawTool = { on, color, size, kind, fade };
    this.toOverlay('draw-tool', this.drawTool);
  }
}

module.exports = { PlayerWindow };
