'use strict';
// The video sites Pane can play. Each provider is a folder with:
//   index.js   parse(), link(), chat address, thumbnail, account details, messages
//   url.js     turns pasted text into a source
//   page.css   hides everything on the site's page except the <video>
//   agent.js   runs inside the page: reports state, executes commands
// To add a site: copy one of the folders, adapt those four files, add it to `list`.
//
// A "source" is what parse() returns and what a window is told to play:
//   { provider: 'youtube'|'twitch'|'file'|'web', kind, id, url }
// `id` is the provider's own key for the thing (also used as the history key);
// `url` is the page Pane actually loads.
//
// YouTube and Twitch know their site. The last two take everything else and are marked `own`:
//   file   a video file on this PC (played by Pane's own page; src/main/media.js)
//   web    any other web page with a video on it (found and shown by web/agent.js)
// An `own` source also carries `link` (the path / address, kept in history to open it again:
// its id is only a hash), `title` (files) and `host`, and may carry `start` (seconds to resume at).

const fs = require('fs');
const path = require('path');

const list = [require('./youtube'), require('./twitch'), require('./file'), require('./web')];

module.exports = {
  list,
  names: list.map((p) => p.name),
  get: (name) => list.find((p) => p.name === name) || null,
  /**
   * First provider that recognises the text wins.
   * @param {{typed?: boolean, remote?: boolean, strict?: boolean}} [opts]
   *   typed   the user typed, pasted or dropped it here (a web address may lack "https://")
   *   remote  it came from another PC or a pane:// link: never a file on this PC
   *   strict  only the sites Pane knows by name (YouTube, Twitch): for noticing copied links
   *           and for pane:// links, where "any web address" would be far too much
   */
  parse(text, opts = {}) {
    if (typeof text !== 'string') return null;
    for (const provider of list) {
      if (opts.strict && provider.own) continue;
      const source = provider.parse(text, opts);
      if (source) return source;
    }
    return null;
  },
  agentCore: fs.readFileSync(path.join(__dirname, 'agent-core.js'), 'utf8'),
  preload: path.join(__dirname, 'preload.js'),
};
