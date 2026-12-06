'use strict';
// The right-click menu. Add an item to the template to expose a new action.

const { Menu, shell, app } = require('electron');
const config = require('./config');
const clip = require('./clipboard-watch');
const adblock = require('./adblock');

function show(pw, manager) {
  const s = pw.state;
  const w = pw.winState();
  const provider = pw.provider;
  const site = provider ? provider.label : 'site';
  const pageLink = provider && s.id ? provider.link(s.id, 0, pw.source) : null;
  const isFile = !!(provider && provider.local);
  const copied = clip.readLink();
  const hint = (accelerator) => ({ accelerator, registerAccelerator: false });
  const update = require('./updater').view();
  const root = pw.party ? pw.party.root : null; // the party of the party's first window
  const joinable = pw.party ? null : manager.openParty(); // a party in another window this one could be added to
  const online = require('./friends').view().friends.filter((f) => f.online);

  const template = [
    { label: 'Back to start', enabled: !!pw.source, ...hint('Backspace'), click: () => pw.unload() },
    { label: 'Open link…', ...hint('Ctrl+L'), click: () => pw.toOverlay('ui', { action: 'palette' }) },
    { label: 'Open file…', ...hint('Ctrl+O'), click: () => manager.openFile(pw) },
    { label: 'History', ...hint('Ctrl+H'), click: () => pw.toOverlay('ui', { action: 'history' }) },
    { label: 'Play copied link', ...hint('Ctrl+V'), enabled: !!copied, click: () => pw.load(copied) },
    {
      label: 'Play copied link in new window',
      ...hint('Ctrl+Shift+V'),
      enabled: !!copied,
      click: () => manager.create(copied, { near: pw }),
    },
    { label: 'Queue copied link', enabled: !!copied, click: () => pw.enqueue(copied) },
    { label: `Play next in queue (${pw.queue.length})`, visible: pw.queue.length > 0, ...hint('Shift+N'), click: () => pw.playNext(0) },
    { label: 'Clear queue', visible: pw.queue.length > 0, click: () => pw.clearQueue() },
    { label: 'New window', ...hint('Ctrl+N'), click: () => manager.create(null, { near: pw }) },
    { type: 'separator' },
    { label: 'Start watch party…', visible: !pw.party, click: () => pw.toOverlay('ui', { action: 'party-start' }) },
    { label: 'Join watch party…', visible: !pw.party, click: () => pw.toOverlay('ui', { action: 'party-join' }) },
    { label: 'Friends…', click: () => pw.toOverlay('ui', { action: 'friends' }) },
    {
      label: pw.party ? 'Invite a friend' : 'Invite a friend to a watch party',
      visible: online.length > 0,
      submenu: online.slice(0, 30).map((f) => ({ label: f.name, click: () => manager.inviteFriend(pw, f.id) })),
    },
    { label: 'Copy party invite', visible: !!pw.party, click: () => require('./commands').commands['party:copy'](pw) },
    { label: 'Add this window to the watch party', visible: !!joinable, click: () => manager.addToParty(pw) },
    { label: 'Party panel (chat, drawing)', type: 'checkbox', checked: root ? root.pw.sideOpen : false, visible: !!pw.party, click: () => pw.toggleSide() },
    { label: 'Take this window out of the party', visible: !!(pw.party && pw.party.parent), click: () => pw.party && pw.party.leave() },
    { label: pw.party && pw.party.isHost ? 'End watch party' : 'Leave watch party', visible: !!pw.party, click: () => pw.party && pw.party.root.leave() },
    { type: 'separator' },
    { label: 'Always on top', type: 'checkbox', checked: w.pinned, ...hint('T'), click: () => pw.togglePin() },
    { label: 'Full screen', type: 'checkbox', checked: w.fullscreen, ...hint('F'), click: () => pw.toggleFullScreen() },
    {
      label: s.isLive ? 'Live chat' : 'Chat replay',
      type: 'checkbox',
      checked: w.chatOpen,
      visible: !!s.chatAvailable || w.chatOpen,
      ...hint('H'),
      click: () => pw.toggleChat(),
    },
    { type: 'separator' },
    { label: isFile ? 'Copy file path' : 'Copy link', enabled: !!pageLink, ...hint('Ctrl+C'), click: () => manager.copyLink(pw, false) },
    { label: 'Copy link at current time', visible: !(provider && provider.own), enabled: !!pageLink && !s.isLive && s.kind !== 'clip', click: () => manager.copyLink(pw, true) },
    { label: 'Show in folder', visible: isFile, enabled: !!pageLink, click: () => shell.showItemInFolder(pageLink) },
    { label: provider && provider.own ? 'Open in browser' : `Open on ${site}`, visible: !isFile, enabled: !!pageLink, click: () => /^https?:/i.test(pageLink) && shell.openExternal(pageLink) },
    { label: 'Reload', enabled: !!pw.source, ...hint('Ctrl+R'), click: () => pw.reload() },
    { type: 'separator' },
    {
      label: 'Block ads',
      type: 'checkbox',
      checked: adblock.enabled(),
      click: () => config.set('blockAds', !adblock.enabled()), // main.js reloads what is playing
    },
    { label: `Install update (Pane ${update.version})…`, visible: update.status === 'available', click: () => manager.installUpdate() },
    { label: 'Accounts…', click: () => pw.toOverlay('ui', { action: 'accounts' }) },
    { label: 'Keyboard shortcuts', ...hint('?'), click: () => pw.toOverlay('ui', { action: 'shortcuts' }) },
    { label: 'Edit settings…', click: () => shell.openPath(config.path()) },
    { type: 'separator' },
    { label: 'Close window', ...hint('Ctrl+W'), click: () => pw.win.close() },
    { label: 'Quit Pane', ...hint('Ctrl+Q'), click: () => app.quit() },
    { type: 'separator' },
    {
      label: 'Check for updates',
      click: async () => {
        const result = await require('./updater').checkNow();
        if (!pw.destroyed) pw.toOverlay('toast', result);
      },
    },
    { label: `Pane ${app.getVersion()}`, enabled: false },
  ];

  Menu.buildFromTemplate(template).popup({ window: pw.win });
}

/** The items of the X button's own right-click menu. */
function closeTemplate(pw, manager) {
  const all = () => [...manager.windows].filter((o) => !o.destroyed);
  const count = all().length;
  return [
    { label: 'Close window', click: () => pw.win.close() },
    { label: 'Close other windows', enabled: count > 1, click: () => all().forEach((o) => o !== pw && o.win.close()) },
    { label: count > 1 ? `Close all ${count} windows` : 'Close all windows', click: () => all().forEach((o) => o.win.close()) },
  ];
}

/** Right-click on the X. */
function showClose(pw, manager) {
  Menu.buildFromTemplate(closeTemplate(pw, manager)).popup({ window: pw.win });
}

/** How far the step buttons (and the arrow keys) jump: the choices of their right-click menu. */
const STEPS = [5, 10, 15, 30, 60];
const stepLabel = (seconds) => (seconds === 60 ? '1 minute' : `${seconds} seconds`);

function stepTemplate() {
  const now = Number(config.get().playback.seekStep) || 5;
  return STEPS.map((seconds) => ({
    label: stepLabel(seconds),
    type: 'radio',
    checked: seconds === now,
    click: () => config.set('playback', { ...config.get().playback, seekStep: seconds }), // one setting: both buttons, every window
  }));
}

/** Right-click on back / forward N seconds. */
function showStep(pw) {
  Menu.buildFromTemplate(stepTemplate()).popup({ window: pw.win });
}

module.exports = { show, showClose, closeTemplate, showStep, stepTemplate };
