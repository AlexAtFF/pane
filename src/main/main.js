'use strict';
// App entry point: owns the set of video windows and everything app-wide
// (settings, global hotkeys, clipboard watching, accounts, watch history).

const { app, BrowserWindow, ipcMain, clipboard, nativeTheme, Menu, screen, dialog, protocol } = require('electron');
const fs = require('fs');
const path = require('path');

// User data lives in a fixed folder that updates never touch. Must run before
// anything else asks Electron for a path or a session. See store.js.
const store = require('./store');
store.pinDataDir();

// Media keys are handled by our own global hotkeys, so they always hit the
// window you used last instead of whichever video Chromium picks.
// Probes run off-screen (see QUIET in player-window.js); keep Chromium drawing a window nobody can see.
const offscreenProbe = !!process.env.PANE_PROBE && !process.env.PANE_PROBE_SHOW;
// A probe never makes a sound, whatever the page or the probe script does: the whole
// process's audio output is off. (PANE_PROBE_SOUND=1 is the only way to hear one.)
if (process.env.PANE_PROBE && !process.env.PANE_PROBE_SOUND) app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('disable-features', `HardwareMediaKeyHandling${offscreenProbe ? ',CalculateNativeWinOcclusion' : ''}`);

const config = require('./config');
const hotkeys = require('./hotkeys');
const clip = require('./clipboard-watch');
const accounts = require('./accounts');
const adblock = require('./adblock');
const priority = require('./priority');
const magnets = require('./magnets');
const updater = require('./updater');
const friends = require('./friends');
const media = require('./media');
const party = require('./party');
const history = require('./history');
const providers = require('./providers');
const { PlayerWindow } = require('./player-window');
const { commands, queries, publicConfig } = require('./commands');

const STATE_FILE = 'window-state.json';

// A link can arrive on the command line as it is ("Pane.exe <link>"), or wrapped in Pane's
// own link type, pane://open?url=<link>. The second is how the browser extension
// (extension/, "Open in Pane") hands a video over. Either way only links a provider
// recognises are ever opened; anything else in a pane:// address is ignored.
const LINK_SCHEME = 'pane';
function unwrap(arg) {
  if (typeof arg !== 'string' || !arg.toLowerCase().startsWith(`${LINK_SCHEME}:`)) return arg;
  try {
    return new URL(arg).searchParams.get('url') || '';
  } catch {
    return '';
  }
}
// Given as it is, an argument may also be a video file (a file dropped on Pane.exe, "Open with")
// or any web address; inside a pane:// address, which any web page can send, only the sites Pane
// knows by name.
const isPaneLink = (a) => typeof a === 'string' && a.toLowerCase().startsWith(`${LINK_SCHEME}:`);
const parseArg = (a) => (isPaneLink(a) ? providers.parse(unwrap(a), { remote: true, strict: true }) : providers.parse(a));
const linkFromArgs = (argv) => argv.map(parseArg).find(Boolean) || null;
// Every link on the command line (an update restarts Pane with the videos that were open).
const linksFromArgs = (argv) => argv.map(parseArg).filter(Boolean);

// The address Pane's own page for a video file is served under (media.js).
protocol.registerSchemesAsPrivileged([media.privileges]);
// pane://queue?url=<link> (the extension's "Add to Pane queue") adds instead of playing.
const wantsQueue = (argv) => argv.some((a) => typeof a === 'string' && /^pane:\/\/queue\b/i.test(a));

const manager = {
  windows: new Set(),
  overlays: new Map(), // overlay webContents id -> PlayerWindow
  players: new Map(), // site page webContents id -> PlayerWindow
  active: null,
  accounts: {}, // provider name -> signed in?
  lastSize: null,
  historyTab: providers.names[0],

  /** Open a new video window. `input` may be a link, a parsed source, or nothing (start screen). */
  create(input, opts = {}) {
    const near = opts.near && !opts.near.destroyed ? opts.near : this.activeWindow();
    const options = {};
    if (near && !near.win.isFullScreen() && !near.win.isMaximized() && !near.win.isMinimized()) {
      // Cascade from the window you were just using, at the same size.
      const b = near.win.getBounds();
      const size = near.videoSize();
      const area = screen.getDisplayMatching(b).workArea;
      let x = b.x + 40;
      let y = b.y + 40;
      if (x + size.width > area.x + area.width) x = area.x + 24;
      if (y + size.height > area.y + area.height) y = area.y + 24;
      options.bounds = { x, y, ...size };
    } else if (this.lastSize) {
      options.size = this.lastSize;
    }
    // A new window opens stuck to the right side of the one it was opened from (magnets.seatBeside).
    options.seat = near ? magnets.seatBeside(near) : null;
    const pw = new PlayerWindow(this, options);
    this.windows.add(pw);
    this.overlays.set(pw.overlay.webContents.id, pw);
    magnets.refreshSoon(); // a new window may open flush against another
    this.active = pw;
    if (input) pw.load(input);
    return pw;
  },

  registerPlayerContents(wc, pw) {
    this.players.set(wc.id, pw);
  },

  unregisterPlayerContents(wc) {
    this.players.delete(wc.id);
  },

  // ---- watch party (party.js) -------------------------------------------------------

  /** Start a watch party in this window; it becomes the host. */
  startParty(pw, name) {
    // A file on this PC can't be the party's video: the others don't have it.
    if (pw.provider && pw.provider.local) return void pw.toOverlay('toast', { kind: 'error', text: "A file on your PC can't be played in a watch party" });
    const clean = this.rememberPartyName(name);
    if (pw.party) pw.party.end(null);
    pw.party = new party.Party(pw, { role: 'host', name: clean });
    pw.toggleSide(true);
  },

  /** Join the party an invite points to, in this window. */
  joinParty(pw, invite, name) {
    const hostId = party.parseInvite(invite);
    if (!hostId) return pw.toOverlay('toast', { kind: 'error', text: "That isn't a watch party invite" });
    if (pw.party && pw.party.hostId === hostId) return pw.toOverlay('toast', { kind: 'info', text: "You're already in this watch party" });
    const clean = this.rememberPartyName(name);
    if (pw.party) pw.party.end(null);
    pw.pendingInvite = null;
    pw.party = new party.Party(pw, { role: 'guest', name: clean, hostId });
    pw.toggleSide(true);
    return undefined;
  },

  /** The party one of this PC's windows is in, that another window could be added to. */
  openParty() {
    const all = [this.active, ...this.windows].filter((w) => w && !w.destroyed && w.party && !w.party.closed);
    const found = all.find((w) => w.party.root.connected);
    return found ? found.party.root : null;
  },

  /** Make this window a further panel of the watch party another window is in. */
  addToParty(pw) {
    const root = this.openParty();
    if (!root || pw.party) return;
    if (pw.provider && pw.provider.local) return void pw.toOverlay('toast', { kind: 'error', text: "A file on your PC can't be played in a watch party" });
    root.addWindow(pw);
  },

  /** The name people see you as; kept in settings so it's asked only once. */
  rememberPartyName(name) {
    const clean = String(name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 24) || party.savedName() || 'Guest';
    if (clean !== party.savedName()) config.set('party', { ...(config.get().party || {}), name: clean });
    return clean;
  },

  /** An invite arrived (pane:// link, link box): join with the saved name, or ask for one first. */
  openInvite(pw, invite) {
    if (party.savedName()) this.joinParty(pw, invite, party.savedName());
    else {
      pw.pendingInvite = invite;
      pw.toOverlay('ui', { action: 'party-join', invite });
    }
  },

  // ---- friends (friends.js) -----------------------------------------------------------

  /** Invite a friend to the watch party this window is in; with no party yet, one is started here first. */
  inviteFriend(pw, id) {
    const who = (friends.view().friends.find((f) => f.id === id) || {}).name || 'Your friend';
    const send = (root) => {
      const ok = friends.invite(id, root.invite());
      if (!pw.destroyed) pw.toOverlay('toast', { kind: ok ? 'info' : 'error', text: ok ? `Invited ${who}` : `${who} isn't online` });
    };
    const ready = () => {
      const root = pw.party && !pw.party.closed ? pw.party.root : this.openParty();
      return root && root.connected ? root : null;
    };
    if (ready()) return send(ready());
    if (!pw.party) this.startParty(pw, party.savedName());
    const until = Date.now() + 20000;
    const wait = setInterval(() => {
      if (pw.destroyed || !pw.party || Date.now() > until) return clearInterval(wait);
      if (!ready()) return undefined;
      clearInterval(wait);
      return send(ready());
    }, 250);
    return undefined;
  },

  /** Join the party a friend invited us to: in an idle window if there is one, else a new one. */
  joinFriendInvite(pw, invite) {
    const idle = [pw, this.activeWindow(), ...this.windows].find((w) => w && !w.destroyed && !w.source && !w.party);
    const target = idle || this.create(null, { near: pw });
    this.joinParty(target, invite, party.savedName());
    if (!process.env.PANE_PROBE) {
      if (target.win.isMinimized()) target.win.restore();
      target.win.focus();
    }
    return target;
  },

  /** A pane://friend/ link: the Friends box, with that code ready to add. */
  openFriendCode(code) {
    const pw = this.activeWindow() || this.create(null);
    pw.pendingFriend = code;
    pw.toOverlay('ui', { action: 'friends', code });
    if (pw.win.isMinimized()) pw.win.restore();
    pw.win.focus();
  },

  /** A pinned window gets the PC's attention ahead of whatever it is sitting on (priority.js). */
  refreshPriority() {
    priority.set([...this.windows].some((pw) => !pw.destroyed && pw.win.isAlwaysOnTop()));
  },

  remove(pw) {
    this.windows.delete(pw);
    for (const map of [this.overlays, this.players]) {
      for (const [id, owner] of map) if (owner === pw) map.delete(id);
    }
    if (this.active === pw) this.active = [...this.windows].pop() || null;
    this.refreshPriority();
    quitWhenNothingShown();
  },

  setActive(pw) {
    this.active = pw;
  },

  activeWindow() {
    if (this.active && !this.active.destroyed) return this.active;
    return [...this.windows].pop() || null;
  },

  withActive(fn) {
    const pw = this.activeWindow();
    if (pw) fn(pw);
  },

  broadcast(channel, data) {
    for (const pw of this.windows) pw.toOverlay(channel, data);
  },

  toggleMuteAll() {
    const playing = [...this.windows].filter((pw) => pw.source);
    const muteAll = playing.some((pw) => !pw.state.muted);
    for (const pw of playing) {
      pw.toOverlay('flash', { icon: muteAll ? 'mute' : 'volume' });
      pw.player('setMuted', muteAll);
    }
  },

  // ---- links ------------------------------------------------------------------

  openClipboardLink() {
    const link = clip.readLink();
    const current = this.activeWindow();
    if (!link) {
      if (current) current.toOverlay('toast', { kind: 'error', text: 'No link on the clipboard' });
      return;
    }
    const pw = current && !current.source ? current : this.create(null);
    pw.load(link);
    pw.win.show();
    pw.win.focus();
  },

  offerCopiedLink(link) {
    const pw = this.activeWindow();
    if (!pw) return;
    if (pw.source && pw.source.provider === link.provider && link.id && (pw.state.id === link.id || pw.source.id === link.id)) return;
    pw.toOverlay('toast', { kind: 'link', url: link.url, site: providers.get(link.provider).label });
  },

  // ---- updates ------------------------------------------------------------------

  /** Install the waiting update; Pane restarts with the videos that are open now. */
  installUpdate() {
    const reopen = [];
    for (const pw of this.windows) {
      const s = pw.state;
      if (pw.destroyed || !pw.source || !pw.provider || !s.id) continue;
      // A stream that can be rewound might be watched behind live: reloading it would jump to
      // the live point (spoilers), so it is left out. Twitch live can't be rewound anyway.
      if (s.isLive && s.seekEnd > s.seekStart) continue;
      const at = s.isLive || s.kind === 'clip' ? 0 : Math.floor(s.time || 0);
      let link = pw.provider.own ? pw.source.link : pw.provider.link(s.id, at);
      // a file's path may have spaces: quoted, so it reaches the new Pane as one argument
      if (link && pw.provider.local) link = `"${link}"`;
      if (link) reopen.push(link);
    }
    return updater.install({ reopen, quit: () => app.quit() });
  },

  copyLink(pw, atTime) {
    const s = pw.state;
    if (!s.id || !pw.provider) return;
    const text = pw.provider.shareLink(s.id, atTime && !s.isLive ? Math.floor(s.time || 0) : 0, pw.source);
    if (!text) return;
    clip.ignore(text);
    clipboard.writeText(text);
    pw.toOverlay('toast', { kind: 'info', text: 'Link copied' });
  },

  // ---- history ------------------------------------------------------------------

  openFromHistory(pw, providerName, id, newWindow) {
    const provider = providers.get(providerName);
    const entry = provider && history.find(providerName, id);
    if (!entry) return;
    const { resume } = config.get().history;
    // Pick a recording back up where it was left, unless it had barely started or was nearly over.
    const canResume = resume && !entry.live && entry.duration > 60 && entry.position > 15 && entry.position < entry.duration - 20;
    const source = provider.parse(provider.link(id, canResume ? entry.position : 0, entry) || '', { typed: true });
    if (!source) {
      if (provider.local) pw.toOverlay('toast', { kind: 'error', text: "That file isn't there any more" });
      return;
    }
    if (provider.own && canResume) source.start = entry.position; // its address has no place for a time
    if (newWindow) this.create(source, { near: pw });
    else pw.load(source);
  },

  async clearHistory(pw, providerName) {
    const provider = providers.get(providerName);
    if (!provider) return;
    const { response } = await dialog.showMessageBox(pw.win, {
      type: 'question',
      buttons: ['Clear', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Clear your ${provider.label} history in Pane?`,
      detail: 'This only removes the list kept by this app.',
    });
    if (response === 0) history.clear(providerName);
  },

  /** "Open file…": pick video files from this PC. The first plays here, the rest are queued. */
  async openFile(pw) {
    const picked = await dialog.showOpenDialog(pw.win, {
      title: 'Open a video',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Videos', extensions: providers.get('file').EXTENSIONS }, { name: 'All files', extensions: ['*'] }],
    });
    if (picked.canceled || pw.destroyed) return;
    const sources = picked.filePaths.map((f) => providers.parse(f)).filter(Boolean);
    if (!sources.length) return void pw.toOverlay('toast', { kind: 'error', text: "Pane can't open that" });
    if (pw.load(sources[0])) for (const source of sources.slice(1)) pw.enqueue(source);
  },

  setHistoryTab(name) {
    if (!providers.get(name) || name === this.historyTab) return;
    this.historyTab = name;
    this.saveState();
  },

  // ---- accounts -----------------------------------------------------------------

  async refreshAccounts() {
    for (const provider of providers.list) if (provider.account) this.accounts[provider.name] = await accounts.isSignedIn(provider);
    this.broadcast('account', { ...this.accounts });
    return this.accounts;
  },

  /** The site's own page told us whether it considers the user signed in. */
  noteSignedIn(name, flag) {
    if (this.accounts[name] === flag) return;
    const was = this.accounts[name];
    this.accounts[name] = flag;
    this.broadcast('account', { ...this.accounts });
    this.logAccount(name, flag ? 'site-says-signed-in' : 'site-says-signed-out');
    // The site dropped a sign-in the user didn't ask to end: say so, instead of quietly showing ads.
    if (was && !flag && !this.signingOut) {
      const provider = providers.get(name);
      const pw = this.activeWindow();
      if (pw && provider) pw.toOverlay('toast', { kind: 'notice', text: `${provider.label} signed Pane out`, action: 'accounts', actionLabel: 'Accounts' });
    }
  },

  /** A small local record of sign-in events (no secrets), to make "why am I signed out?" answerable. */
  logAccount(name, event, detail) {
    const log = store.readJson('account-log.json', []);
    const list = Array.isArray(log) ? log : [];
    list.push({ at: new Date().toISOString(), version: app.getVersion(), site: name, event, ...(detail || {}) });
    store.writeJson('account-log.json', list.slice(-200));
  },

  reloadProvider(name) {
    for (const pw of this.windows) if (pw.source && pw.source.provider === name) pw.reload();
  },

  async signIn(name) {
    const provider = providers.get(name);
    if (!provider || !provider.account) return;
    const before = this.accounts[name];
    await accounts.signIn(provider);
    await this.refreshAccounts();
    if (this.accounts[name] && !before) this.reloadProvider(name);
  },

  async importSignIn(name, text) {
    const provider = providers.get(name);
    if (!provider || !provider.account) return { ok: false, count: 0, signedIn: false, error: 'Unknown site.' };
    const result = await accounts.importCookies(provider, text);
    this.logAccount(name, 'import', { cookies: result.count, signedIn: !!result.signedIn });
    await this.refreshAccounts();
    if (provider.account.verify) this.noteSignedIn(name, !!result.signedIn);
    if (result.signedIn) this.reloadProvider(name);
    return result;
  },

  async importSignInFile(pw, name) {
    const picked = await dialog.showOpenDialog(pw.win, {
      title: 'Choose an exported cookies file',
      properties: ['openFile'],
      filters: [{ name: 'Cookie exports', extensions: ['txt', 'json'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    let text = '';
    try {
      const stat = fs.statSync(picked.filePaths[0]);
      if (stat.size > 2_000_000) return { ok: false, count: 0, signedIn: false, error: 'That file is too large to be a cookie export.' };
      text = fs.readFileSync(picked.filePaths[0], 'utf8');
    } catch {
      return { ok: false, count: 0, signedIn: false, error: 'Could not read that file.' };
    }
    return this.importSignIn(name, text);
  },

  async signOut(pw, name) {
    const provider = providers.get(name);
    if (!provider || !provider.account) return;
    const { response } = await dialog.showMessageBox(pw.win, {
      type: 'question',
      buttons: ['Sign out', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Sign out of ${provider.label} in Pane?`,
      detail: 'This clears the sign-in saved in this app only. Your browser is not affected.',
    });
    if (response !== 0) return;
    this.signingOut = true;
    this.logAccount(name, 'user-signed-out');
    await accounts.signOut(provider);
    await this.refreshAccounts();
    this.reloadProvider(name);
    setTimeout(() => {
      this.signingOut = false;
    }, 15000);
  },

  // ---- small things remembered between runs ---------------------------------------

  rememberSize(size) {
    if (!size || size.width < 200) return;
    this.lastSize = { width: size.width, height: size.height };
    this.saveState();
  },

  saveState() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      store.writeJson(STATE_FILE, { lastSize: this.lastSize, historyTab: this.historyTab, appVersion: app.getVersion() });
    }, 400);
  },

  restoreState() {
    const saved = store.readJson(STATE_FILE, {}) || {};
    const s = saved.lastSize;
    if (s && s.width >= 200 && s.height >= 100 && s.width < 8000) this.lastSize = { width: s.width, height: s.height };
    if (providers.get(saved.historyTab)) this.historyTab = saved.historyTab;
    if (saved.appVersion !== app.getVersion()) this.saveState();
  },
};

let blockingAds = null;

function applyConfig(cfg) {
  // Ad blocking is set up as a page loads, so a change means loading again (at the same spot).
  const blocking = adblock.enabled();
  if (blockingAds !== null && blocking !== blockingAds) {
    for (const pw of manager.windows) if (pw.source) pw.reload({ keepTime: true });
  }
  blockingAds = blocking;
  manager.refreshPriority();
  hotkeys.register(manager, cfg);
  if (cfg.clipboardWatch) clip.start((link) => manager.offerCopiedLink(link));
  else clip.stop();
  manager.broadcast('config', publicConfig());
  magnets.refreshSoon(); // magnets may have been switched on or off
}

function wireIpc() {
  ipcMain.on('pane:player-state', (event, raw) => {
    const pw = manager.players.get(event.sender.id);
    if (pw) pw.onAgentState(raw);
  });
  ipcMain.on('pane:cmd', (event, type, payload) => {
    const pw = manager.overlays.get(event.sender.id);
    const run = Object.prototype.hasOwnProperty.call(commands, type) ? commands[type] : null;
    if (pw && !pw.destroyed && run) run(pw, payload || {}, manager);
  });
  ipcMain.handle('pane:ask', (event, type, payload) => {
    const pw = manager.overlays.get(event.sender.id);
    const run = Object.prototype.hasOwnProperty.call(queries, type) ? queries[type] : null;
    return pw && run ? run(pw, payload || {}, manager) : null;
  });
}

// Pane has no tray icon and nothing to do in the background: when its last window is gone, so
// is Pane. Electron's 'window-all-closed' can't be relied on for that, because the windows
// nobody sees (the friends page, a watch party's page, the look-up for a Twitch recording)
// count as windows too: with the friends page open it never fired, and Pane stayed running
// with its hotkeys (the media keys) still taken. So this counts the windows a person can see:
// player windows, plus any other window that is shown (the sign-in window).
let leaving = false;
function quitWhenNothingShown() {
  if (leaving) return;
  setImmediate(() => {
    if (leaving) return;
    if ([...manager.windows].some((pw) => !pw.destroyed)) return;
    if (BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible())) return;
    app.quit();
  });
}
app.on('browser-window-created', (_event, win) => win.on('closed', quitWhenNothingShown));
app.on('before-quit', () => {
  if (leaving) return;
  leaving = true;
  // Nothing may hold the quit up: a hidden page that won't close is left behind by force.
  setTimeout(() => {
    try {
      history.flush();
    } catch {}
    app.exit(0);
  }, 4000).unref();
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Launching Pane again (optionally with a link) opens another window in the running app.
  app.on('second-instance', (_event, argv) => {
    const friendCode = argv.slice(1).find((a) => typeof a === 'string' && /^pane:\/\/friend\//i.test(a) && friends.parseCode(a));
    if (friendCode) return void manager.openFriendCode(friendCode);
    const invite = argv.slice(1).find((a) => typeof a === 'string' && party.parseInvite(a) && /^pane:\/\/party\//i.test(a));
    if (invite) {
      const idle = [manager.activeWindow(), ...manager.windows].find((w) => w && !w.destroyed && !w.source && !w.party);
      const target = idle || manager.create(null);
      manager.openInvite(target, invite);
      if (target.win.isMinimized()) target.win.restore();
      target.win.focus();
      return;
    }
    const link = linkFromArgs(argv.slice(1));
    // A pane:// address with nothing playable in it (any web page can send one) does nothing.
    if (!link && argv.some((a) => typeof a === 'string' && a.toLowerCase().startsWith(`${LINK_SCHEME}:`))) return;
    if (wantsQueue(argv)) {
      // Into the queue of the window you used last that is playing something; nothing is
      // focused, so the browser stays in front. With nothing playing anywhere it just plays.
      const playing = [manager.activeWindow(), ...[...manager.windows].reverse()].find((w) => w && !w.destroyed && w.source);
      if (playing) {
        playing.enqueue(link);
        return;
      }
    }
    // A link goes to a window that is sitting on the start screen, if there is one.
    const idle = link ? [manager.activeWindow(), ...manager.windows].find((w) => w && !w.destroyed && !w.source) : null;
    if (idle) idle.load(link);
    const pw = idle || manager.create(link);
    if (pw.win.isMinimized()) pw.win.restore();
    pw.win.focus();
  });

  app.whenReady().then(async () => {
    nativeTheme.themeSource = 'dark';
    Menu.setApplicationMenu(null);
    // Before any file is rewritten by this version, keep a copy of the previous version's.
    store.snapshotOnUpgrade(['settings.json', 'history.json', STATE_FILE, friends.FILE]);
    const cfg = config.load();
    // Tell Windows that pane:// links belong to this app (per user; only the installed copy claims them).
    if (app.isPackaged) app.setAsDefaultProtocolClient(LINK_SCHEME);
    adblock.install(accounts.getSession());
    media.install(accounts.getSession());
    manager.restoreState();
    history.load();
    history.onChange((provider) => manager.broadcast('history', { provider }));
    wireIpc();
    magnets.init(manager);
    friends.init(manager);
    await manager.refreshAccounts();
    applyConfig(cfg);
    config.onChange(applyConfig);
    const links = linksFromArgs(process.argv.slice(1));
    manager.create(links[0] || null);
    for (const link of links.slice(1)) manager.create(link);
    const friendCode = process.argv.slice(1).find((a) => typeof a === 'string' && /^pane:\/\/friend\//i.test(a) && friends.parseCode(a));
    if (friendCode) manager.activeWindow().pendingFriend = friendCode; // the overlay opens the box when it has loaded
    if (cfg.checkForUpdates !== false) updater.start((view) => manager.broadcast('update', view));

    // Development hook: PANE_PROBE=<script> runs a script with access to the app (see probe/).
    if (process.env.PANE_PROBE) {
      try {
        require(path.resolve(process.env.PANE_PROBE))({ app, manager });
      } catch (err) {
        console.error('[probe]', err);
      }
    }
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    hotkeys.unregisterAll();
    friends.stop();
    media.stop();
    clip.stop();
    history.flush();
  });
}
