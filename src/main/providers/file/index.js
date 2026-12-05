'use strict';
// "File" provider: a video file on this PC, dropped on a window, picked with "Open file…",
// pasted as a path, or handed to Pane.exe. It plays in Pane's own page (player.html + agent.js)
// served by src/main/media.js; read that file's header for which formats play and how.
//
// A file never comes from another PC: parse() refuses when `remote` is set (a watch party, a
// pane:// link), and a window in a watch party won't load one (player-window.js).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { fileURLToPath } = require('url');
const media = require('../../media');

const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');

const EXTENSIONS = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'm2v', 'ts', 'm2ts', 'mts', '3gp', 'ogv', 'vob', 'divx', 'asf', 'f4v'];

/** @param {{remote?: boolean}} [opts] */
function parse(input, opts = {}) {
  if (typeof input !== 'string' || opts.remote) return null;
  let text = input.trim().replace(/^"(.*)"$/, '$1');
  if (!text || text.length > 1024) return null;
  if (/^file:\/\//i.test(text)) {
    try {
      text = fileURLToPath(text);
    } catch {
      return null;
    }
  }
  if (!/^[a-zA-Z]:[\\/]/.test(text) && !text.startsWith('\\\\')) return null;
  const file = path.resolve(text);
  if (!EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase())) return null;
  try {
    if (!fs.statSync(file).isFile()) return null;
  } catch {
    return null;
  }
  const id = `f-${crypto.createHash('sha1').update(file.toLowerCase()).digest('hex').slice(0, 24)}`;
  // `link` (the path) is what history keeps to open it again; `title` is shown as the video's name.
  return { provider: 'file', kind: 'video', id, url: media.pageFor(media.register(file)), link: file, title: path.basename(file, path.extname(file)), host: path.basename(path.dirname(file)) };
}

module.exports = {
  name: 'file',
  label: 'Files',
  historyEmpty: 'Video files you play from this PC will be listed here.',
  own: true,
  local: true,
  EXTENSIONS,
  parse,
  css: read('page.css'),
  agent: read('agent.js'),

  link: (_id, _time, entry) => (entry && typeof entry.link === 'string' ? entry.link : null),
  shareLink: (_id, _time, entry) => (entry && typeof entry.link === 'string' ? entry.link : null),

  chatUrl: () => null,
  chatPattern: /^$/,
  thumbnail: () => null, // history uses a frame from the player

  queueLabel: (source) => source.title || 'Video file',

  messages: {
    missing: () => "That file didn't open.",
    stalled: "This file isn't playing. Pane may not know its format.",
  },

  account: null,
};
