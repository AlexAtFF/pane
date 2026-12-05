'use strict';
// Probe: a video on any web page (the "web" provider). Serves its own little test site from
// PANE_ANY_DIR (needs t.mp4 and t.webm there, see any-file.js) on two local addresses, so one
// page can embed a frame from "another site", and checks for each page that Pane finds the
// video, shows only the video (it covers the whole view, nothing else on the page is visible),
// plays it with sound on, and that pause, seek, speed and volume reach it:
//   plain    a video in the middle of an article, inside boxes with transform / overflow that
//            would trap it, next to a smaller autoplaying preview video and the site's own controls
//   frame    the video is in a frame from another site; the page itself has only a silent advert video
//   shadow   the video is inside a web component (shadow tree)
//   click    the video only exists after the site's big play button is pressed
//   direct   the address is the .mp4 itself
// Then: history keeps the address and reopens it, a page without a video says so, and what a
// link from another PC or the clipboard may be.
//   PANE_ANY_URLS  optional, comma-separated real pages to try as well (best effort, just logged)
const fs = require('fs');
const http = require('http');
const path = require('path');
const { sleep, log, waitFor, shot } = require('./lib');
const providers = require('../src/main/providers');
const history = require('../src/main/history');

const DIR = process.env.PANE_ANY_DIR;

const JUNK = `<header style="position:fixed;top:0;left:0;right:0;height:50px;background:#c33;z-index:50">SITE HEADER <button>Sign in</button></header>
<div style="position:fixed;bottom:0;left:0;right:0;height:80px;background:#36c;z-index:9999;visibility:visible">Accept cookies? <button>OK</button></div>
<p style="margin-top:70px">Some article text. Some article text. Some article text.</p>`;

const pages = (other) => ({
  '/plain.html': `<!doctype html><title>(3) A plain page with a video</title><body style="background:#fff">${JUNK}
<aside style="float:right;width:200px;height:600px;background:#9c9">sidebar<video src="/t.webm" autoplay muted loop width="160"></video></aside>
<div style="transform:translateZ(0);overflow:hidden;width:520px;height:300px;contain:paint;filter:blur(0px)">
  <div style="position:relative;will-change:transform">
    <video id="main" src="/t.mp4" muted style="width:100%;border-radius:12px"></video>
    <div style="position:absolute;inset:0;background:rgba(255,0,0,.3);visibility:visible">SITE CONTROLS</div>
  </div>
</div><p>${'More text. '.repeat(400)}</p></body>`,
  '/frame.html': `<!doctype html><title>A page with an embedded player</title><body style="background:#fff">${JUNK}
<video src="/t.webm" autoplay muted loop width="120" id="advert"></video>
<div style="transform:scale(.9);overflow:hidden"><iframe src="${other}/inner.html" width="640" height="360" allow="autoplay"></iframe></div>
<p>${'More text. '.repeat(400)}</p></body>`,
  '/inner.html': `<!doctype html><title>Embedded player</title><body style="margin:0;background:#222">
<div style="position:relative;transform:translate(0,0)"><video src="/t.mp4" style="width:100%"></video><div style="position:absolute;bottom:0;left:0;right:0;height:40px;background:#f80">PLAYER BAR</div></div></body>`,
  '/shadow.html': `<!doctype html><title>A web component player</title><body style="background:#fff">${JUNK}
<my-player></my-player><p>${'More text. '.repeat(300)}</p>
<script>customElements.define('my-player', class extends HTMLElement { connectedCallback() { const r = this.attachShadow({ mode: 'open' });
r.innerHTML = '<style>.w{transform:translateZ(0);width:480px;overflow:hidden}.bar{background:#0a0;height:30px}</style><div class="w"><video src="/t.mp4" muted style="width:100%"></video><div class="bar">SHADOW BAR</div></div>'; } });</script></body>`,
  '/click.html': `<!doctype html><title>Click to play</title><body style="background:#fff">${JUNK}
<div id="box" style="width:480px;height:270px;background:#000"><button class="vjs-big-play-button" style="width:80px;height:50px" onclick="const v=document.createElement('video');v.src='/t.mp4';v.style.width='100%';this.parentNode.replaceChildren(v);v.play()">PLAY</button></div></body>`,
  '/none.html': `<!doctype html><title>No video here</title><body>${JUNK}</body>`,
});

function serve(port, other) {
  const site = pages(other);
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (site[url.pathname]) return void res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(site[url.pathname]);
      const file = path.join(DIR, path.basename(url.pathname));
      if (!/\.(mp4|webm)$/.test(file) || !fs.existsSync(file)) return void res.writeHead(404).end();
      const size = fs.statSync(file).size;
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      const start = m ? Number(m[1]) : 0;
      const end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      res.writeHead(m ? 206 : 200, { 'Content-Type': file.endsWith('.mp4') ? 'video/mp4' : 'video/webm', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) });
      fs.createReadStream(file, { start, end }).pipe(res);
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

// What the frame that holds the video looks like: is the video the whole view, is anything else visible?
const LOOK = `(() => {
  const all = (root, out = []) => { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; };
  const els = all(document);
  const shown = els.find((el) => el.getAttribute('data-pane') === 'show');
  if (!shown) return { shown: false, videos: document.querySelectorAll('video').length };
  const r = shown.getBoundingClientRect();
  const visible = els.filter((el) => el !== shown && !['HTML', 'HEAD', 'SCRIPT', 'STYLE', 'TITLE', 'META'].includes(el.tagName) && getComputedStyle(el).visibility === 'visible' && el.getClientRects().length);
  return { shown: shown.tagName, fills: Math.abs(r.width - innerWidth) < 2 && Math.abs(r.height - innerHeight) < 2 && Math.abs(r.left) < 1 && Math.abs(r.top) < 1,
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], view: [innerWidth, innerHeight],
    othersVisible: visible.length, which: visible.slice(0, 4).map((el) => el.tagName + (el.id ? '#' + el.id : '')),
    muted: shown.tagName === 'VIDEO' ? shown.muted : null, controls: shown.tagName === 'VIDEO' ? shown.controls : null,
    noisy: [...document.querySelectorAll('video')].filter((v) => v !== shown && !v.muted && !v.paused).length };
})()`;

module.exports = async ({ app, manager }) => {
  const A = 'http://127.0.0.1:8791';
  const B = 'http://localhost:8792';
  const servers = [await serve(8791, B), await serve(8792, A)];
  try {
    const pw = manager.activeWindow();
    const frames = () => {
      try {
        return pw.page.webContents.mainFrame.framesInSubtree;
      } catch {
        return [];
      }
    };
    const look = async () => Promise.all(frames().map((f) => f.executeJavaScript(LOOK, true).catch((e) => ({ err: e.message }))));

    async function run(name, url, { real } = {}) {
      const started = Date.now();
      const ok = pw.load(url);
      const ready = await waitFor(() => pw.state.ready || pw.state.error, real ? 40000 : 20000, 100);
      const r = { name, ok, ready: !!pw.state.ready, ms: Date.now() - started, error: pw.state.error || null };
      if (pw.state.ready) {
        await waitFor(() => !pw.state.paused && pw.state.time > 0.4, 8000, 100);
        await sleep(1200); // one more tick of the agent
        const s = pw.state;
        Object.assign(r, { title: s.title, sub: s.subtitle, w: s.width, h: s.height, duration: Math.round(s.duration), playing: !s.paused, muted: s.muted, live: s.isLive });
        r.frames = await look();
        const t0 = pw.state.time;
        await sleep(1200);
        r.moved = Math.round((pw.state.time - t0) * 10) / 10;
        if (s.duration > 20) {
          pw.player('seek', 15);
          await waitFor(() => Math.abs(pw.state.time - 15) < 1.5, 10000, 100);
          r.afterSeek = Math.round(pw.state.time * 10) / 10;
        }
        pw.player('pause');
        await sleep(1300);
        const p0 = pw.state.time;
        await sleep(900);
        r.pauseHolds = pw.state.paused && Math.abs(pw.state.time - p0) < 0.05; // stays paused: Pane doesn't press play again
        pw.player('setVolume', 0.35);
        pw.player('setRate', 1.5);
        pw.player('play');
        await sleep(1500);
        r.volume = Math.round(pw.state.volume * 100) / 100;
        r.rate = pw.state.rate;
        pw.player('setRate', 1);
        pw.player('setVolume', 1);
        await sleep(300);
        shot(pw, `web-${name}`);
        await sleep(400);
      }
      if (!pw.state.ready) {
        // what was there instead (for the real pages)
        r.at = pw.page.webContents.getURL().slice(0, 120);
        r.frames = (await look()).map((f) => ({ shown: f.shown, videos: f.videos, err: f.err }));
        shot(pw, `web-${name}`);
        await sleep(400);
      }
      log('web', r);
      return r;
    }

    const results = [];
    results.push(await run('plain', `${A}/plain.html`));
    results.push(await run('frame', `${A}/frame.html`));
    results.push(await run('shadow', `${A}/shadow.html`));
    results.push(await run('click', `${A}/click.html`));
    results.push(await run('direct', `${A}/t.mp4`));

    // ---- history keeps the address; opening the entry resumes there ----
    pw.load(`${A}/plain.html`);
    await waitFor(() => pw.state.ready && pw.state.time > 0.3, 20000, 100);
    pw.player('seek', 17);
    await sleep(1500);
    pw.unload();
    await sleep(400);
    const entry = history.list('web').find((e) => /plain/.test(e.link || ''));
    log('history entry', entry && { id: entry.id, title: entry.title, sub: entry.subtitle, link: entry.link, position: entry.position, duration: entry.duration });
    // (a 30 s clip is too short for Pane's resume rule, so hand it the position directly)
    const again = providers.parse(entry.link);
    again.start = 17;
    pw.load(again);
    await waitFor(() => pw.state.ready && pw.state.time > 16, 20000, 100);
    log('resumed at', Math.round(pw.state.time * 10) / 10);
    pw.reload({ keepTime: true });
    await sleep(300);
    await waitFor(() => pw.state.ready && pw.state.time > 16, 20000, 100);
    log('after reload', Math.round(pw.state.time * 10) / 10);

    // ---- what counts as a link, and from where ----
    const p = (text, opts) => {
      const s = providers.parse(text, opts);
      return s ? `${s.provider}` : null;
    };
    log('parse', {
      typedBare: p('example.com/video', { typed: true }),
      bareNotTyped: p('example.com/video'),
      word: p('hello', { typed: true }),
      youtube: p('https://www.youtube.com/watch?v=aqz-KE-bpKQ'),
      twitch: p('https://www.twitch.tv/somechannel'),
      x: p('https://x.com/someone/status/123'),
      copiedX: p('https://x.com/someone/status/123', { strict: true }),
      copiedYoutube: p('https://youtu.be/aqz-KE-bpKQ', { strict: true }),
      partyWeb: p('https://x.com/someone/status/123', { remote: true }),
      js: p('javascript:alert(1)', { typed: true }),
      fileScheme: p('file:///C:/Windows/win.ini', { typed: true }),
    });

    // ---- real pages, if any were given ----
    for (const [i, url] of String(process.env.PANE_ANY_URLS || '').split(',').filter(Boolean).entries()) results.push(await run(`real${i + 1}`, url.trim(), { real: true }));

    // ---- a page with no video says so (after the usual wait) ----
    if (!process.env.PANE_ANY_SKIP_NONE) {
      pw.load(`${A}/none.html`);
      await waitFor(() => !!pw.state.error, 32000, 250);
      log('no video', pw.state.error);
      shot(pw, 'web-none');
      await sleep(500);
    }
    log('done', results.map((r) => `${r.name}:${r.ready ? 'ok' : 'no'}`).join(' '));
  } catch (err) {
    log('probe error', String(err && err.stack ? err.stack : err));
  }
  servers.forEach((s) => s.close());
  app.quit();
};
