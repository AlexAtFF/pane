'use strict';
// Probe: closing the last window ends Pane, even while windows nobody sees are open (the
// friends page, and a stand-in for any other hidden page). Before 0.6.20 the friends page kept
// Pane running in the background with the media keys still taken.
// Checks: a hidden page is open; closing one of two windows doesn't quit; closing the last one
// does, by itself, within a few seconds. `PANE_QUIT_STUCK=1` adds a hidden page that refuses to
// close, to show the quit is not held up by it.
const { BrowserWindow } = require('electron');
const { sleep, log } = require('./lib');
const friends = require('../src/main/friends');

module.exports = async ({ app, manager }) => {
  try {
    const a = manager.activeWindow();
    const b = manager.create(null);
    friends.enable(); // opens the hidden friends page
    const extra = new BrowserWindow({ show: false });
    if (process.env.PANE_QUIT_STUCK) extra.on('close', (e) => e.preventDefault());
    await sleep(2500);
    log('hidden pages open', BrowserWindow.getAllWindows().filter((w) => !w.isVisible()).length);
    let quitting = false;
    app.on('will-quit', () => {
      quitting = true;
      log('quit by itself', true);
    });
    process.on('exit', () => log('process ended', true));
    b.win.close();
    await sleep(1500);
    log('one window left: still running', !quitting && !a.destroyed);
    const t0 = Date.now();
    setTimeout(() => {
      log('STILL RUNNING 9 s after the last window closed', Date.now() - t0);
      app.exit(1);
    }, 9000);
    a.win.close();
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
    app.quit();
  }
};
