'use strict';
// Everything the overlay UI can ask the main process to do.
//   overlay:  pane.send('chat:toggle')            -> commands['chat:toggle'](window, payload, manager)
//   overlay:  await pane.ask('clipboard-link')    -> queries['clipboard-link'](window, payload, manager)
// Add a new entry here to give the UI a new ability.

const { app, shell } = require('electron');
const config = require('./config');
const drag = require('./native-drag');
const clip = require('./clipboard-watch');
const hotkeys = require('./hotkeys');
const history = require('./history');
const providers = require('./providers');
const menu = require('./menu');
const party = require('./party');
const friends = require('./friends');
const magnets = require('./magnets');

/** The slice of settings.json (plus app facts) the overlay needs. */
function publicConfig() {
  const cfg = config.get();
  const taken = new Set(hotkeys.failed());
  const globalHotkeys = {};
  for (const [action, keys] of Object.entries(cfg.globalHotkeys || {})) {
    if (Array.isArray(keys)) globalHotkeys[action] = keys.filter((k) => !taken.has(k));
  }
  return {
    playback: cfg.playback,
    ui: cfg.ui,
    globalHotkeys,
    version: app.getVersion(),
    magnets: { animation: Number(cfg.magnetAnimation) || 2, volume: Math.min(1, Math.max(0, Number(cfg.magnetVolume ?? 0.9))) },
    // domain is null for the providers with nothing to sign in to (files, other sites)
    providers: providers.list.map((p) => ({ name: p.name, label: p.label, empty: p.historyEmpty || null, domain: p.account ? p.account.domain : null, canSignInHere: !!(p.account && p.account.signInUrl) })),
  };
}

/** Every window of the party `pw` is in (just `pw` outside a party). */
const partyWindows = (pw) => (pw.party ? pw.party.windows() : [pw]);

const commands = {
  // Player commands are defined in each provider's agent.js.
  player: (pw, { name, arg }) => pw.player(name, arg),
  mute: (pw) => pw.toggleMute(),
  open(pw, { input, newWindow }, manager) {
    if (party.parseInvite(String(input || '')) && /pane:\/\/party\//i.test(String(input))) return manager.openInvite(pw, String(input).trim());
    const source = providers.parse(String(input || ''), { typed: true }); // a link, any web address, or a video file's path
    if (!source) return pw.toOverlay('toast', { kind: 'error', text: "Pane can't open that" });
    if (newWindow) manager.create(source, { near: pw });
    else pw.load(source);
  },
  'open-file': (pw, _payload, manager) => manager.openFile(pw),
  reload: (pw) => pw.reload(),
  'update:install': (_pw, _payload, manager) => manager.installUpdate(),
  'rate-hold': (pw, { on, rate }) => pw.holdRate(!!on, rate),
  'queue:add': (pw, { input }) => pw.enqueue(String(input || '')),
  'party:start': (pw, { name }, manager) => manager.startParty(pw, String(name || '')),
  'party:join': (pw, { invite, name }, manager) => manager.joinParty(pw, String(invite || ''), String(name || '')),
  'party:leave': (pw) => pw.party && pw.party.leave(),
  'party:chat': (pw, { text }) => pw.party && pw.party.say(String(text || '')),
  'party:react': (pw, { emoji }) => pw.party && pw.party.react(String(emoji || '')),
  'party:rename': (pw, { name, color }) => pw.party && pw.party.rename(String(name || ''), color),
  'party:cursor': (pw, msg) => pw.party && pw.party.cursor(msg),
  // Per window: whose drawings / pointer to show ({ id: { drawings, cursor } }); kept until the party ends.
  'party:prefs': (pw, prefs) => partyWindows(pw).forEach((w) => w.setPartyPrefs(prefs)),
  'party:add-window': (pw, _payload, manager) => manager.addToParty(pw),
  // An emoji put into a chat message from the picker counts towards the favourites too.
  'party:emoji-used': (pw, { emoji }) => {
    if (party.isEmoji(String(emoji || ''))) party.rememberEmoji(String(emoji));
    if (pw.party) pw.party.push();
  },
  // The party panel (src/overlay/side.html) and drawing on the video.
  'side:toggle': (pw, { open }) => pw.toggleSide(typeof open === 'boolean' ? open : undefined),
  // One drawing tool for every window of the party: pick it in the panel, draw on any of them.
  'draw:tool': (pw, tool) => {
    const next = { ...pw.drawTool, ...tool };
    partyWindows(pw).forEach((w) => w.setDrawTool(next));
  },
  draw: (pw, msg) => {
    if (!pw.party) return;
    if (msg && msg.op === 'clear') {
      // the panel's button: every window of the party is cleared, here too
      for (const w of partyWindows(pw)) {
        w.toOverlay('party-draw', { op: 'clear' });
        if (w.party) w.party.draw(msg);
      }
      return;
    }
    pw.party.root.lastDrawn = pw;
    pw.party.draw(msg);
  },
  // Undo takes back your last line in the window you last drew in.
  'draw:undo': (pw) => {
    const last = pw.party && pw.party.root.lastDrawn;
    (last && !last.destroyed && last.party ? last : pw).toOverlay('draw-undo');
  },
  // Friends (src/main/friends.js; the box is src/overlay/friends.js).
  'friends:answer': (_pw, { id, yes }) => friends.answer(String(id || ''), !!yes),
  'friends:remove': (_pw, { id }) => friends.remove(String(id || '')),
  'friends:invite': (pw, { id }, manager) => manager.inviteFriend(pw, String(id || '')),
  'friends:copy': () => require('electron').clipboard.writeText(friends.enable().code),
  'friends:name': (_pw, { name }, manager) => {
    manager.rememberPartyName(String(name || ''));
    manager.broadcast('friends', friends.view());
  },
  // Join / Not now on a friend's invite: only an invite that really arrived from a friend counts.
  'friends:join': (pw, { invite }, manager) => {
    const link = friends.takeInvite(invite, true);
    if (link) manager.joinFriendInvite(pw, link);
  },
  'friends:decline': (_pw, { invite }) => void friends.takeInvite(invite, false),
  'party:copy': (pw) => {
    if (!pw.party) return;
    require('electron').clipboard.writeText(pw.party.invite());
    pw.toOverlay('toast', { kind: 'info', text: 'Invite link copied' });
  },
  'queue:next': (pw) => pw.playNext(0),
  'queue:play': (pw, { index }) => pw.playNext(Number(index)),
  'queue:remove': (pw, { index }) => pw.dequeue(Number(index)),
  'queue:clear': (pw) => pw.clearQueue(),
  back: (pw) => pw.unload(),
  'chat:toggle': (pw) => pw.toggleChat(),

  'history:open': (pw, { provider, id, newWindow }, manager) => manager.openFromHistory(pw, String(provider), String(id), !!newWindow),
  'history:remove': (_pw, { provider, id }) => history.remove(String(provider), String(id)),
  'history:clear': (pw, { provider }, manager) => manager.clearHistory(pw, String(provider)),
  'history:tab': (_pw, { provider }, manager) => manager.setHistoryTab(String(provider)),

  signin: (_pw, { provider }, manager) => manager.signIn(String(provider)),
  signout: (pw, { provider }, manager) => manager.signOut(pw, String(provider)),

  'window:new': (pw, _payload, manager) => manager.create(null, { near: pw }),
  'window:close': (pw) => pw.win.close(),
  'window:minimize': (pw) => pw.win.minimize(),
  'window:maximize': (pw) => pw.toggleMaximize(),
  'window:fullscreen': (pw) => pw.toggleFullScreen(),
  'window:exit-fullscreen': (pw) => pw.win.isFullScreen() && pw.win.setFullScreen(false),
  'window:pin': (pw) => pw.togglePin(),
  // Dragging by the video: the magnets between Pane windows decide how (src/main/magnets.js).
  // by the video: a window by itself moves; one stuck to others takes the whole group along
  'window:drag': (pw) => magnets.startVideoDrag(pw),
  'window:drag-end': (pw) => {
    drag.stop(pw.win);
    magnets.pointerUp(pw);
  },
  // Dragging a whole group of stuck-together windows by one of its seams.
  // by the grip on a seam: this window is pulled off the ones it is stuck to (it takes force)
  'group:drag': (pw) => magnets.startDrag(pw),

  menu: (pw, _payload, manager) => menu.show(pw, manager),
  'menu:close': (pw, _payload, manager) => menu.showClose(pw, manager),
  'menu:step': (pw) => menu.showStep(pw),
  'copy-link': (pw, { atTime }, manager) => manager.copyLink(pw, !!atTime),
  settings: () => shell.openPath(config.path()),
  devtools: (pw) => pw.overlay.webContents.openDevTools({ mode: 'detach' }),
  quit: () => app.quit(),
};

const queries = {
  init: (pw, _payload, manager) => ({
    config: publicConfig(),
    win: pw.winState(),
    state: pw.state,
    queue: pw.queueState(),
    party: pw.party ? pw.party.view() : { active: false },
    pendingInvite: pw.pendingInvite || null,
    pendingFriend: pw.pendingFriend || null,
    update: require('./updater').view(),
    drawTool: pw.drawTool,
    partyPrefs: pw.partyPrefs,
    seams: magnets.seamsFor(pw),
    accounts: { ...manager.accounts },
    historyTab: manager.historyTab,
  }),
  'clipboard-link': () => {
    const link = clip.readLink();
    return link ? { url: link.url, provider: link.provider } : null;
  },
  // For the start/join box: the saved name, and an invite if one is on the clipboard.
  'party:info': () => {
    let text = '';
    try {
      text = String(require('electron').clipboard.readText() || '').trim();
    } catch {}
    return { name: party.savedName(), invite: party.parseInvite(text) && /^pane:\/\/party\//i.test(text) ? text : null };
  },
  // Opening the Friends box is what switches friends on (friends.js enable()).
  'friends:open': (pw) => {
    pw.pendingFriend = null;
    return friends.enable();
  },
  'friends:add': (_pw, { code }) => friends.add(String(code || '')),
  'side:init': (pw) => ({ seams: magnets.seamsFor(pw, true), party: pw.party ? pw.party.view() : { active: false }, drawTool: pw.drawTool, prefs: pw.partyPrefs, config: publicConfig() }),
  history: (_pw, { provider }) => (providers.get(provider) ? history.list(provider) : []),
  // Sign-in brought over from the user's browser (see accounts.js importCookies).
  'import-signin': (_pw, { provider, text }, manager) => manager.importSignIn(String(provider), String(text || '')),
  'import-signin-file': (pw, { provider }, manager) => manager.importSignInFile(pw, String(provider)),
};

module.exports = { commands, queries, publicConfig };
