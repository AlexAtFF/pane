'use strict';
// Probe: the right-click menu's "Check for updates" (updater.checkNow) and its message.
// Run with PANE_UPDATE_FROM=<old version> PANE_UPDATE_TARGET=<empty dir> to see "is out",
// with PANE_UPDATE_FROM=<newest version> for "up to date", and with neither for a copy run from source.
const { sleep, log } = require('./lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    const shown = [];
    const real = pw.toOverlay.bind(pw);
    pw.toOverlay = (ch, d) => {
      if (ch === 'toast') shown.push(d.text);
      return real(ch, d);
    };
    await sleep(1000);
    const item = require('electron').Menu.buildFromTemplate; // the menu itself needs a click; call what it calls
    void item;
    const result = await require('../src/main/updater').checkNow();
    pw.toOverlay('toast', result);
    await sleep(300);
    log('check for updates', { from: process.env.PANE_UPDATE_FROM || '(source copy)', result, toast: shown });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
