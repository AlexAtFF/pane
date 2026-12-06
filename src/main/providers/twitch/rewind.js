'use strict';
// Rewinding a live Twitch stream.
//
// Twitch's stand-alone live player (the page Pane uses) can't be rewound: its stream has no
// past. But while a channel that keeps its past broadcasts is live, Twitch is already writing
// this broadcast's recording, and that recording can be played while it grows: its length
// follows the stream about 10 seconds behind (measured). So for a live channel:
//
//   1. find(login, uptime) looks on the channel's own "past broadcasts" page (in a window
//      nobody sees) for a recording as long as the stream has been on: that is this broadcast.
//      A channel that doesn't keep its broadcasts has none, and its stream stays as it was:
//      live only, no seek bar.
//   2. player-window.js tells the page's agent (`rewind` in its setup). The live page then
//      reports a seek range (0 .. how long the stream has been on) and the UI shows the bar.
//   3. Seeking back (or resuming after a pause) loads the recording at that point in the same
//      window, as the same channel: the agent reports it as that live channel, behind live.
//      Seeking to the end, the LIVE button, or catching up loads the live page again.
//
// The recording is never played to its very end: there Twitch's player stops and then starts
// some other video by itself. HEAD is how close to the end counts as "live again".
//
// Not in a watch party: people's live streams are seconds apart, so following a position
// would throw everyone into the recording. Twitch's own data service could say all this
// directly, but it is not a public API, so the channel's page is read instead.

const { BrowserWindow } = require('electron');
const { hms } = require('./url');

const PLAYER = 'https://player.twitch.tv/?parent=twitch.tv&autoplay=true';
const HEAD = 20; // seconds from the end of the recording that count as live

/** Runs in the channel's past-broadcasts page: the newest recording and its length in seconds. */
function newest() {
  const links = [...document.querySelectorAll('a[href^="/videos/"]')];
  if (!links.length) return null;
  const id = (/^\/videos\/(\d+)/.exec(links[0].getAttribute('href')) || [])[1];
  if (!id) return null;
  let length = 0;
  for (const a of links) {
    if (!a.getAttribute('href').startsWith(`/videos/${id}`)) continue;
    const m = /^\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{2})/.exec(a.textContent); // the length shown on the thumbnail
    if (m) length = (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3];
  }
  return { id, length };
}

/**
 * The recording of the broadcast that is live now, or null.
 * @param {string} login   the channel
 * @param {number} uptime  seconds the stream has been on
 * @param {string} partition  the session the site pages use
 * @returns {Promise<string|null>} the recording's id
 */
function find(login, uptime, partition) {
  return new Promise((resolve) => {
    let win;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearInterval(poll);
      clearTimeout(giveUp);
      try {
        win.destroy();
      } catch {}
      resolve(value);
    };
    try {
      win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        skipTaskbar: true,
        focusable: false,
        webPreferences: { partition, sandbox: true, contextIsolation: true, backgroundThrottling: false },
      });
    } catch {
      return void resolve(null);
    }
    const wc = win.webContents;
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    const started = Date.now();
    const poll = setInterval(() => {
      if (wc.isDestroyed()) return void finish(null);
      wc.executeJavaScript(`(${newest})()`, true)
        .then((got) => {
          if (!got || !/^\d+$/.test(String(got.id))) return;
          if (!(got.length > 0)) return; // the card is still being drawn
          // This broadcast's recording is about as long as the stream has been on (the list can
          // be a little stale). Anything else is an earlier broadcast: this one isn't being kept.
          const now = uptime + (Date.now() - started) / 1000;
          finish(got.length > now - 1800 && got.length < now + 600 ? String(got.id) : null);
        })
        .catch(() => {});
    }, 700);
    const giveUp = setTimeout(() => finish(null), 20000);
    wc.loadURL(`https://www.twitch.tv/${login}/videos?filter=archives&sort=time`).catch(() => finish(null));
  });
}

module.exports = {
  HEAD,
  find,
  /** The page that plays the recording from `time` seconds in. */
  url: (vod, time) => `${PLAYER}&video=${vod}&time=${hms(Math.max(0, time))}`,
  /** "channel:name" -> "name", for a live channel's id; null for anything else. */
  login: (id) => (/^channel:([a-z0-9_]{3,25})$/.exec(String(id || '')) || [])[1] || null,
};
