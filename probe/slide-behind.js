'use strict';
// Probe: the party panel (and the live chat) slide out from behind the video: every frame the
// panel keeps its full width (nothing in it reflows) and only its position changes, starting
// tucked under the video; the panels sit below the video in the window's view order.
const { sleep, log, waitFor } = require('./lib');

module.exports = async ({ app, manager }) => {
  try {
    const pw = manager.activeWindow();
    pw.load('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s');
    await waitFor(() => pw.state.ready, 45000);
    await sleep(800);
    const watch = (view) => {
      const frames = [];
      const t = setInterval(() => {
        if (!view()) return;
        const b = view().getBounds();
        frames.push({ x: b.x, w: b.width, video: pw.overlay.getBounds().width });
      }, 4);
      return () => {
        clearInterval(t);
        const widths = [...new Set(frames.map((f) => f.w))];
        const tucked = frames.map((f) => f.video - f.x); // how much is still behind the video
        return { frames: frames.length, widths, firstTucked: tucked[0], lastTucked: tucked[tucked.length - 1], xs: [...new Set(frames.map((f) => f.x))].length };
      };
    };
    const order = () => pw.win.contentView.children.map((v) => (v === pw.page ? 'page' : v === pw.overlay ? 'overlay' : v === pw.sideView ? 'side' : v === pw.chatView ? 'chat' : '?')).join(' < ');

    manager.startParty(pw, 'Solo');
    let stop = watch(() => pw.sideView);
    await sleep(500);
    log('party panel opening', stop(), { order: order() });
    stop = watch(() => pw.sideView);
    pw.toggleSide(false);
    await sleep(500);
    log('party panel closing', stop());
    pw.toggleSide(true);
    await sleep(500);

    // live chat (a forced chat address: whether a stream is live varies)
    pw.provider = { ...pw.provider, chatUrl: () => 'https://www.youtube.com/live_chat?v=jfKfPfyJRdk' };
    stop = watch(() => pw.chatView);
    pw.openChat();
    await sleep(500);
    log('live chat opening (party panel open)', stop(), { order: order(), side: pw.sideView.getBounds(), chat: pw.chatView.getBounds(), video: pw.overlay.getBounds().width });
    stop = watch(() => pw.chatView);
    pw.closeChat();
    await sleep(500);
    log('live chat closing', stop(), { chatGone: !pw.chatView, side: pw.sideView.getBounds(), order: order() });
    // the page reloaded while panels exist still goes above them
    pw.reload();
    await sleep(2500);
    log('after a reload', { order: order() });
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  app.quit();
};
