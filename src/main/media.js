'use strict';
// Video files on this PC (the "file" provider, src/main/providers/file/).
//
// A file is played by Pane's own little page, pane-file://local/player.html?f=<token>, which holds
// one <video>. Everything that page loads comes from the handler below:
//
//   /player.html     the page
//   /info/<token>    what the file is and how to play it (JSON, see info())
//   /v/<token>       the file itself, with byte ranges (seeking)
//   /t/<token>?ss=N  the file converted on the fly by FFmpeg, starting N seconds in
//
// A token stands for one file the user opened in this run; nothing else on the disk can be
// reached through the handler, whatever a page asks for.
//
// Two ways to play:
//   native   Chromium plays the file as it is: MP4 / MOV / M4V / WebM / MKV holding H.264, HEVC
//            (where the PC can decode it), VP8, VP9 or AV1 with AAC, MP3, Opus, Vorbis or FLAC.
//   stream   everything else (AVI, WMV, FLV, MPEG, MKV with AC-3 or DTS sound...) goes through
//            FFmpeg into fragmented MP4 as it plays: the picture is copied when Chromium knows
//            the codec and re-encoded (H.264) when it doesn't, the sound always becomes AAC.
//            A seek outside what has been converted so far starts FFmpeg again from there
//            (file/agent.js). This needs ffmpeg.exe and ffprobe.exe: Pane does not ship them;
//            it uses the ones on the PC (PATH, or a folder named "ffmpeg" in the data folder or
//            beside Pane.exe). Without them such a file shows a message saying so.

const { app } = require('electron');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const store = require('./store');

const SCHEME = 'pane-file';
const ORIGIN = `${SCHEME}://local`;
const PAGE = fs.readFileSync(path.join(__dirname, 'providers', 'file', 'player.html'), 'utf8');

const tokens = new Map(); // token -> absolute path
const byPath = new Map(); // absolute path -> token
const infos = new Map(); // token -> Promise<info>
const running = new Set(); // FFmpeg processes

const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mkv: 'video/webm', ogv: 'video/ogg' };
const NATIVE_FORMATS = /\b(mov|mp4|m4a|3gp|matroska|webm|ogg)\b/;
const NATIVE_VIDEO = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);
const NATIVE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);

/** A token for this file (the same one each time in a run). */
function register(file) {
  const full = path.resolve(file);
  let token = byPath.get(full);
  if (!token) {
    token = crypto.randomBytes(12).toString('hex');
    byPath.set(full, token);
    tokens.set(token, full);
  }
  return token;
}

// ---- FFmpeg, if the PC has it ----------------------------------------------------------------

let tools; // undefined = not looked for yet; null = not there

function findTools() {
  if (tools !== undefined) return tools;
  tools = null;
  if (process.env.PANE_NO_FFMPEG) return tools; // probes: behave like a PC without it
  const dirs = [path.join(store.DATA_DIR, 'ffmpeg'), path.join(path.dirname(app.getPath('exe')), 'ffmpeg'), ...String(process.env.PATH || '').split(path.delimiter)];
  for (const dir of dirs) {
    if (!dir) continue;
    const ffmpeg = path.join(dir, 'ffmpeg.exe');
    const ffprobe = path.join(dir, 'ffprobe.exe');
    try {
      if (fs.statSync(ffmpeg).isFile() && fs.statSync(ffprobe).isFile()) {
        tools = { ffmpeg, ffprobe };
        break;
      }
    } catch {}
  }
  return tools;
}

function probe(file) {
  const t = findTools();
  if (!t) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(t.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { windowsHide: true, timeout: 20000, maxBuffer: 4e6 }, (err, out) => {
      if (err) return resolve(null);
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve(null);
      }
    });
  });
}

/**
 * How to play the file behind a token:
 *   { ok, tools, native, duration, hasVideo, copy, error }
 * tools: FFmpeg is on this PC. native: Chromium should manage by itself. copy: when streaming,
 * the picture can be passed through as it is.
 */
function info(token) {
  if (infos.has(token)) return infos.get(token);
  const file = tokens.get(token);
  const made = (async () => {
    if (!file || !fs.existsSync(file)) return { ok: false, error: "That file isn't there any more." };
    const data = await probe(file);
    if (!data) return { ok: true, tools: !!findTools(), native: true, duration: 0, hasVideo: true, copy: false };
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const video = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const audio = streams.find((s) => s.codec_type === 'audio');
    if (!video) return { ok: false, error: 'There is no video in that file.' };
    const format = String((data.format && data.format.format_name) || '');
    const eightBit = !/p1[0246]|p9/.test(String(video.pix_fmt || ''));
    const videoOk = NATIVE_VIDEO.has(video.codec_name) && (video.codec_name !== 'h264' || eightBit);
    const audioOk = !audio || NATIVE_AUDIO.has(audio.codec_name);
    return {
      ok: true,
      tools: true,
      native: NATIVE_FORMATS.test(format) && videoOk && audioOk,
      duration: Number(data.format && data.format.duration) || Number(video.duration) || 0,
      hasVideo: true,
      copy: videoOk,
      hevc: video.codec_name === 'hevc',
    };
  })();
  infos.set(token, made);
  return made;
}

// ---- answering the page ------------------------------------------------------------------------

/** A Node stream as the body of a Response; cancelling the request ends the stream. */
function body(stream, onCancel) {
  return new ReadableStream({
    start(controller) {
      stream.on('data', (chunk) => {
        try {
          controller.enqueue(new Uint8Array(chunk));
          if (controller.desiredSize <= 0) stream.pause();
        } catch {
          stream.destroy();
        }
      });
      stream.on('end', () => {
        try {
          controller.close();
        } catch {}
      });
      stream.on('error', (err) => {
        try {
          controller.error(err);
        } catch {}
      });
    },
    pull() {
      stream.resume();
    },
    cancel() {
      stream.destroy();
      if (onCancel) onCancel();
    },
  });
}

function serveFile(request, file) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return new Response('', { status: 404 });
  }
  const type = MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
  const asked = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  const range = asked && (asked[1] || asked[2]) ? asked : null;
  let start = 0;
  let end = size - 1;
  if (range) {
    if (range[1] === '') start = Math.max(0, size - Number(range[2]));
    else {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    }
    if (start > end || start >= size) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  const headers = { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  if (size === 0) return new Response('', { status: 200, headers });
  return new Response(body(fs.createReadStream(file, { start, end })), { status: range ? 206 : 200, headers });
}

async function serveStream(file, token, at) {
  const t = findTools();
  const i = await info(token);
  if (!t || !i.ok) return new Response('', { status: 404 });
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (at > 0) args.push('-ss', at.toFixed(3));
  args.push('-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn');
  if (i.copy) args.push('-c:v', 'copy', ...(i.hevc ? ['-tag:v', 'hvc1'] : []));
  else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-g', '48');
  args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1');
  const child = spawn(t.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  running.add(child);
  const kill = () => {
    running.delete(child);
    try {
      child.kill();
    } catch {}
  };
  child.on('exit', () => running.delete(child));
  child.on('error', kill);
  return new Response(body(child.stdout, kill), { status: 200, headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' } });
}

async function handle(request) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return new Response('', { status: 400 });
  }
  if (url.pathname === '/player.html') {
    return new Response(PAGE, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; media-src 'self'; connect-src 'self'; style-src 'unsafe-inline'" },
    });
  }
  const m = /^\/(info|v|t)\/([a-f0-9]{24})$/.exec(url.pathname);
  const file = m && tokens.get(m[2]);
  if (!file) return new Response('', { status: 404 });
  if (m[1] === 'info') return new Response(JSON.stringify(await info(m[2])), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (m[1] === 'v') return serveFile(request, file);
  return serveStream(file, m[2], Math.max(0, Number(url.searchParams.get('ss')) || 0));
}

/** Call once, for the session the player pages use. */
function install(ses) {
  ses.protocol.handle(SCHEME, (request) => handle(request).catch(() => new Response('', { status: 500 })));
}

function stop() {
  for (const child of running) {
    try {
      child.kill();
    } catch {}
  }
  running.clear();
}

module.exports = {
  SCHEME,
  /** For protocol.registerSchemesAsPrivileged, before the app is ready. */
  privileges: { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  register,
  pageFor: (token) => `${ORIGIN}/player.html?f=${token}`,
  install,
  stop,
  hasTools: () => !!findTools(),
};
