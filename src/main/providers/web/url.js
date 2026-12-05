'use strict';
// Turns any web address into a "source" (see providers/index.js). This is the catch-all: it
// comes last in the provider list, so YouTube and Twitch links never reach it.

const crypto = require('crypto');

/**
 * @param {string} input
 * @param {{typed?: boolean}} [opts] typed: the user typed, pasted or dropped it, so "site.com/page"
 *   without https:// counts too. Anything else has to be a full http(s) address.
 */
function parse(input, opts = {}) {
  if (typeof input !== 'string') return null;
  let text = input.trim();
  if (!text || text.length > 2048 || /\s/.test(text)) return null;
  if (!/^https?:\/\//i.test(text)) {
    if (!opts.typed || !/^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/|$)/i.test(text)) return null;
    text = `https://${text}`;
  }
  let u;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (!u.hostname || u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const id = `w-${crypto.createHash('sha1').update(u.href).digest('hex').slice(0, 24)}`;
  // `link` is what history keeps to open it again (the id is only a hash).
  const source = { provider: 'web', kind: 'video', id, url: u.href, link: u.href, host };
  // The address of a video file itself has no page, so no page title: its name is the file's.
  const file = /([^/]+)\.(mp4|m4v|mov|webm|mkv|ogv)$/i.exec(u.pathname);
  if (file) {
    try {
      source.title = decodeURIComponent(file[1]).slice(0, 200);
    } catch {}
  }
  return source;
}

module.exports = { parse };
