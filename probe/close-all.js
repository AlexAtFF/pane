'use strict';
// Probe: right-click on the X asks for its own menu (not the big one), and that menu's items
// close the other windows / all of them. The menu itself is never popped up here (it would show
// on the real screen): the command is replaced by a recorder and the items are clicked directly.
const { sleep, log, inOverlay } = require('./lib');
const { commands } = require('../src/main/commands');
const menu = require('../src/main/menu');

module.exports = async ({ app, manager }) => {
  try {
    const a = manager.activeWindow();
    const b = manager.create(null);
    const c = manager.create(null);
    const d = manager.create(null);
    await sleep(1800);
    const asked = [];
    const real = { close: commands['menu:close'], menu: commands.menu };
    commands['menu:close'] = () => asked.push('menu:close');
    commands.menu = () => asked.push('menu');
    const rightClick = (sel) => inOverlay(a, `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n) return 'missing'; const r = n.getBoundingClientRect(); (n.firstElementChild || n).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + 4, button: 2 })); return 'ok'; })()`);
    log('right-click the X', await rightClick('[data-control="close"]'));
    log('right-click elsewhere', await rightClick('[data-control="maximize"]'));
    await sleep(200);
    commands['menu:close'] = real.close;
    commands.menu = real.menu;
    log('asked for', asked);

    const items = menu.closeTemplate(a, manager);
    log('items', items.map((i) => `${i.label}${i.enabled === false ? ' (off)' : ''}`));
    items[1].click(); // close other windows
    await sleep(600);
    log('after "Close other windows"', { open: [...manager.windows].filter((w) => !w.destroyed).length, thisOneOpen: !a.destroyed, others: [b, c, d].map((w) => w.destroyed) });
    log('items with one window', menu.closeTemplate(a, manager).map((i) => `${i.label}${i.enabled === false ? ' (off)' : ''}`));
    manager.create(null);
    await sleep(800);
    setTimeout(() => app.quit(), 4000); // in case closing everything doesn't end the app by itself
    app.on('will-quit', () => log('all closed: Pane quit by itself', true));
    menu.closeTemplate(a, manager)[2].click(); // close all
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
    app.quit();
  }
};
