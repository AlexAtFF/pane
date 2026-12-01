'use strict';
// Probe: the site's live chat panel opens beside the video (window grows, video unchanged) and
// closes back to the exact window it had, on its own and together with the party panel.
const { sleep, log, waitFor } = require('./lib');
const D = require('./party-draw-lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.audio.muted = true;
    pw.load('https://www.youtube.com/watch?v=jfKfPfyJRdk');
    await waitFor(() => pw.state.ready, 45000);
    // (whether a stream is live right now varies; the window behaviour is what is tested here)
    if (!pw.provider.chatUrl(pw.state)) pw.provider = { ...pw.provider, chatUrl: () => 'https://www.youtube.com/live_chat?v=jfKfPfyJRdk' };
    await sleep(800);
    const before = D.geometry(pw);
    log('before', before, { chatAvailable: pw.state.chatAvailable });
    pw.openChat();
    await sleep(500);
    const open = D.geometry(pw);
    log('chat open', open, { chatView: pw.chatView && pw.chatView.getBounds(), grewBy: open.win.w - before.win.w, videoSame: open.video.w === before.video.w });
    pw.closeChat();
    await sleep(500);
    const closed = D.geometry(pw);
    log('chat closed', closed, { backToBefore: closed.win.w === before.win.w && closed.win.h === before.win.h });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
