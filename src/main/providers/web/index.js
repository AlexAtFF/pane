'use strict';
// "Web" provider: any page on the internet that has a video on it (X/Twitter, TikTok, Instagram,
// Reddit, Vimeo, a news article, a direct .mp4 address...). There is no per-site code: the page
// is loaded as it is, agent.js finds the biggest <video> on it (in the page, in a shadow tree or
// inside an embedded frame), makes that one element fill the window and hides everything else
// (page.css), and drives it as a plain <video>. What a site only shows after a sign-in or a
// click it won't find; the message then says so.
//
// Differences from the site-specific providers, all read by player-window.js:
//   own        the id and title come from Pane (the id is a hash of the address, the title is
//              the page's), not from the page's agent
//   allFrames  the agent runs in every frame of the page, because the video is often in one

const fs = require('fs');
const path = require('path');
const { parse } = require('./url');

const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const css = read('page.css');

module.exports = {
  name: 'web',
  label: 'Other sites',
  historyEmpty: 'Videos you play from other sites will be listed here.',
  own: true,
  allFrames: true,
  parse,
  css,
  // The agent carries the stylesheet too (see page.css for why).
  agent: read('agent.js').replace("'__PANE_CSS__'", () => JSON.stringify(css)),

  /** History keeps the address itself (entry.link); the id can't be turned back into one. */
  link: (_id, _time, entry) => (entry && typeof entry.link === 'string' ? entry.link : null),
  shareLink: (_id, _time, entry) => (entry && typeof entry.link === 'string' ? entry.link : null),

  chatUrl: () => null,
  chatPattern: /^$/,
  thumbnail: () => null, // history uses a frame from the player

  queueLabel: (source) => `Video on ${source.host || 'a web page'}`,

  messages: {
    missing: () => "Pane couldn't find a video on that page. It may need a sign-in, or only start after a click on the site.",
    stalled: "This video isn't loading. The site may not allow it to play here.",
  },

  account: null,
};
