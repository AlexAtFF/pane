'use strict';
// Chat replay for a Twitch past broadcast, shown in the window's chat panel.
//
// Twitch has no stand-alone page for a recording's chat (the popout chat is live only), and
// its chat only replays beside Twitch's own player, following that player's position. So the
// chat panel loads the recording's real page (twitch.tv/videos/<id>), `css` shows nothing of
// it but the chat column, and once a second player-window.js runs `script()` in it to keep
// that page's player where Pane's is: same position (within 2 s, plenty for chat), same
// play/pause, same speed. That second player is never heard (the view's audio is off, and it
// is muted as well) or seen, and runs at the lowest quality Twitch offers.

const css = `
  body * { visibility: hidden !important; }
  .video-chat, .video-chat * { visibility: visible !important; }
  /* Twitch's own layout classes say !important too: these have to outrank them. */
  html body .video-chat.video-chat.video-chat {
    position: fixed !important; inset: 0 !important; z-index: 2147483000 !important;
    width: 100vw !important; height: 100vh !important; max-width: none !important;
    background: #0f0f0f !important;
  }
  html body .video-chat .video-chat__header.video-chat__header, html body .video-chat [data-pane-chat="off"][data-pane-chat="off"] { display: none !important; }
  /* Anything around the chat that would stop it filling the panel (set by inPage). */
  [data-pane-chat="up"] {
    transform: none !important; filter: none !important; perspective: none !important; contain: none !important;
    will-change: auto !important; container-type: normal !important; backdrop-filter: none !important;
  }
  /* A click on a name would take this page somewhere else; links in messages still open in the browser. */
  .video-chat a:not([target="_blank"]), .video-chat__message-menu { pointer-events: none !important; }
  html, body { background: #0f0f0f !important; overflow: hidden !important; }
`;

/** Runs in the chat panel's page. `want` = { time, paused, rate } of Pane's own player. */
function inPage(want) {
  const st = window.__paneReplay || (window.__paneReplay = { seekAt: 0 });
  const fiberOf = (el) => {
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance'));
    return key ? el[key] : null;
  };
  // The same way in as agent.js findPlayer(): Twitch's player object, through the page's React tree.
  const find = () => {
    for (const selector of ['[data-a-target="video-player"]', '.video-player', 'video']) {
      let fiber = fiberOf(document.querySelector(selector));
      for (let hops = 0; fiber && hops < 250; hops++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        const stateProps = fiber.stateNode && fiber.stateNode.props;
        const found = (props && props.mediaPlayerInstance) || (stateProps && stateProps.mediaPlayerInstance);
        if (found && typeof found.getState === 'function') return found;
      }
    }
    return null;
  };
  const gate = document.querySelector(
    '[data-a-target="content-classification-gate-overlay-start-watching-button"], [data-a-target="player-overlay-mature-accept"]',
  );
  if (gate) gate.click();
  const p = st.p || (st.p = find());
  const box = document.querySelector('.video-chat');
  const chat = !!box;
  if (box && !st.laidOut) {
    // Mark with attributes, not classes: Twitch rewrites class names as it draws.
    for (let n = box.parentElement; n && n !== document.documentElement; n = n.parentElement) n.setAttribute('data-pane-chat', 'up');
    const list = box.querySelector('.video-chat__message-list-wrapper');
    for (const child of box.children) if (list && !child.contains(list)) child.setAttribute('data-pane-chat', 'off'); // the "Chat on Videos" bar
    st.laidOut = !!list;
  }
  if (!p) return { player: false, chat };
  try {
    if (!p.isMuted()) p.setMuted(true);
    if (!st.low) {
      const list = (p.getQualities() || []).filter((q) => q && q.group);
      if (list.length) {
        p.setQuality(list[list.length - 1]); // the smallest picture: nobody sees it
        st.low = true;
      }
    }
    if (want.rate > 0 && Math.abs((p.getPlaybackRate() || 1) - want.rate) > 0.001) p.setPlaybackRate(want.rate);
    const at = p.getPosition() || 0;
    const now = Date.now();
    if (Math.abs(at - want.time) > (want.paused ? 0.75 : 2) && now - st.seekAt > 1500) {
      p.seekTo(want.time);
      st.seekAt = now;
    }
    const paused = p.isPaused();
    if (want.paused && !paused) p.pause();
    else if (!want.paused && paused) p.play();
    return { player: true, chat, at, paused, messages: document.querySelectorAll('.video-chat__message').length };
  } catch (err) {
    return { player: true, chat, error: String(err && err.message) };
  }
}

module.exports = {
  /** Which chat addresses are a replay (the others are Twitch's live popout chat). */
  test: (url) => /^https:\/\/www\.twitch\.tv\/videos\/\d+/.test(url),
  css,
  script: (want) => `(${inPage})(${JSON.stringify(want)})`,
};
