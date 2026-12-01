'use strict';
// Probe: report errors from the overlay page (module load failures etc.).
const { sleep, log, inOverlay } = require('./lib');
module.exports = async ({ app, manager }) => {
  const pw = manager.activeWindow();
  pw.overlay.webContents.on('console-message', (e, level, message, line, source) => log('console', { level, message, line, source }));
  pw.overlay.webContents.reload();
  await sleep(2500);
  log('body', await inOverlay(pw, `document.body.className`));
  pw.party = { fake: true };
  pw.setDrawTool({ on: true, color: 2 });
  await sleep(300);
  log('drawing?', await inOverlay(pw, `document.body.classList.contains('drawing') + ' ' + getComputedStyle(document.querySelector('#draw')).pointerEvents`));
  pw.party = null;
  app.quit();
};
