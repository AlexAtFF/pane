// Runs INSIDE any web page, and inside every frame of it, after providers/agent-core.js.
// There is no site to know here: it looks for the page's main <video>, makes that one element
// fill the window (page.css; everything else is made invisible, not removed, so the site's own
// player keeps working) and drives it as a plain <video>.
//
// Frames. A video is often inside an embedded frame, so this runs in all of them and they talk
// with postMessage ({__pane: ...}):
//   claim   a frame that has a video (or a frame below it has) tells its parent, every second
//   grant   the parent picks one claimant, makes that <iframe> fill its own page, and tells it so
//           every second; only the top page and granted frames play, unmute and report state
//   cmd     Pane's commands arrive in the top page and are passed down to the granted frame
// A frame that is never granted is left alone, except that its videos are muted (an advert in a
// frame must not be heard).
window.__paneAgentStart &&
  (() => {
    if (window.__paneAgent) return; // already running in this page
    const TOP = window.top === window;
    const CSS = '__PANE_CSS__';
    const MSG = '__pane';
    const born = Date.now();

    let chosen = null; // this page's own main <video>
    let chosenArea = 0; // how big it was on the page before we resized it
    let chosenAt = 0;
    let frameEl = null; // or: the <iframe> whose page has the video
    let frameWin = null;
    let grantedAt = 0;
    const claims = new Map(); // child window -> { area, at }
    const marked = new Set(); // elements carrying our data-pane attribute
    let started = false; // it has played once (after that, a pause is the user's)
    let startDone = false; // the resume position has been applied
    let clicked = false; // the page's big play button has been tried
    let fights = 0; // how often the site undid our volume this second
    let sheet = null;
    let inner = null;

    const active = () => TOP || Date.now() - grantedAt < 3500;
    const post = (win, data) => {
      try {
        win.postMessage({ [MSG]: data.type, ...data }, '*');
      } catch {}
    };

    window.addEventListener(
      'message',
      (e) => {
        const d = e.data;
        if (!d || typeof d !== 'object' || typeof d[MSG] !== 'string') return;
        e.stopImmediatePropagation(); // ours: the page's own scripts never see it
        if (d[MSG] === 'claim' && e.source && e.source !== window) claims.set(e.source, { area: Number(d.area) || 0, at: Date.now() });
        else if (TOP || e.source !== window.parent) return;
        else if (d[MSG] === 'grant') grantedAt = Date.now();
        else if (d[MSG] === 'cmd' && window.__paneAgent) window.__paneAgent.cmd(String(d.name), d.arg);
      },
      true,
    );

    // ---- finding the video -----------------------------------------------------------------

    /** Every element matching `selector`, including those inside (open) shadow trees. */
    function collect(root, selector, out, depth = 0) {
      for (const el of root.querySelectorAll(selector)) out.push(el);
      if (depth < 4) for (const el of root.querySelectorAll('*')) if (el.shadowRoot) collect(el.shadowRoot, selector, out, depth + 1);
      return out;
    }

    const hasMedia = (v) => v.readyState > 0 || !!v.currentSrc || !!v.querySelector('source');
    function areaOf(el) {
      const r = el.getBoundingClientRect();
      return r.width >= 100 && r.height >= 56 ? r.width * r.height : 0;
    }

    /** The biggest video on the page; one that is already playing counts for more. */
    function pick() {
      let best = null;
      let bestScore = 0;
      for (const v of collect(document, 'video', [])) {
        let a = areaOf(v);
        if (!a && hasMedia(v)) a = 1; // not laid out yet, but really a video
        if (!a) continue;
        const score = a * (hasMedia(v) ? 2 : 1) * (!v.paused && v.currentTime > 0 ? 3 : 1);
        if (score > bestScore) {
          best = v;
          bestScore = score;
        }
      }
      return best;
    }

    // ---- showing only the video ---------------------------------------------------------------

    function adopt(root) {
      try {
        if (!sheet) {
          sheet = new CSSStyleSheet();
          sheet.replaceSync(CSS);
          inner = new CSSStyleSheet();
          inner.replaceSync('*:not([data-pane="show"]){visibility:hidden !important}');
        }
        const want = root === document ? [sheet] : [sheet, inner];
        const have = root.adoptedStyleSheets;
        const missing = want.filter((s) => !have.includes(s));
        if (missing.length) root.adoptedStyleSheets = [...have, ...missing];
      } catch {}
    }

    const mark = (el, value) => {
      if (el.getAttribute('data-pane') !== value) el.setAttribute('data-pane', value);
      marked.add(el);
    };

    // The same as page.css's rule, on the element itself: wins inside shadow trees and frames,
    // where the injected stylesheet may not reach.
    const FILL = { visibility: 'visible', position: 'fixed', top: '0', left: '0', width: '100vw', height: '100vh', 'max-width': 'none', 'max-height': 'none', transform: 'none', opacity: '1', 'z-index': '2147483647' };

    function solo(target) {
      const html = document.documentElement;
      if (!html.hasAttribute('data-pane-solo')) html.setAttribute('data-pane-solo', '');
      adopt(document);
      for (const el of marked) {
        if (el !== target && el.getAttribute('data-pane') === 'show') unmark(el);
      }
      mark(target, 'show');
      const fill = { ...FILL, 'object-fit': html.classList.contains('pane-cover') ? 'cover' : 'contain' };
      for (const [key, value] of Object.entries(fill)) {
        if (target.style.getPropertyValue(key) !== value || target.style.getPropertyPriority(key) !== 'important') target.style.setProperty(key, value, 'important');
      }
      // Everything it sits inside, through shadow trees and slots, up to <body>.
      let n = target;
      for (let i = 0; n && i < 300; i++) {
        const p = n.assignedSlot || n.parentNode;
        if (!p) break;
        if (p.nodeType === 11 && p.host) {
          adopt(p);
          n = p.host;
        } else if (p.nodeType === 1) n = p;
        else break;
        if (n === html) break;
        mark(n, 'up');
      }
    }

    function unmark(el) {
      el.removeAttribute('data-pane');
      for (const key of [...Object.keys(FILL), 'object-fit']) el.style.removeProperty(key);
      marked.delete(el);
    }

    function unsolo() {
      for (const el of [...marked]) unmark(el);
      document.documentElement.removeAttribute('data-pane-solo');
    }

    // ---- the adapter (see agent-core.js) -------------------------------------------------------

    window.__paneAgentStart(({ desired }) => {
      const mine = () => (frameEl ? null : chosen);

      function applyAudio() {
        const v = mine();
        if (!v || !active() || fights > 6) return;
        if (desired.volume != null && Math.abs(v.volume - desired.volume) > 0.005) v.volume = desired.volume;
        if (desired.muted != null && v.muted !== desired.muted) v.muted = desired.muted;
      }

      function take(v) {
        chosen = v;
        chosenArea = areaOf(v) || 1;
        chosenAt = Date.now();
        started = false;
        startDone = false;
      }

      function range(v) {
        if (v.duration === Infinity) return v.seekable.length ? [v.seekable.start(0), v.seekable.end(v.seekable.length - 1)] : [0, 0];
        return [0, Number.isFinite(v.duration) ? v.duration : 0];
      }

      function tick() {
        fights = 0;
        // A page's alert() would put a dialog box on the screen.
        try {
          window.alert = () => {};
          window.confirm = () => false;
          window.prompt = () => null;
        } catch {}

        // 1. this page's own video
        if (chosen && !chosen.isConnected) chosen = null;
        if (chosen && !hasMedia(chosen) && Date.now() - chosenAt > 4000) {
          const other = pick();
          if (other && other !== chosen && hasMedia(other)) take(other);
        }
        if (!chosen) {
          const found = pick();
          if (found) take(found);
        }

        // 2. or a frame's
        let claim = null;
        for (const [win, c] of claims) {
          if (Date.now() - c.at > 3500) claims.delete(win);
          else if (!claim || c.area > claim.area) claim = { win, ...c };
        }
        if (frameWin && claims.has(frameWin)) claim = { win: frameWin, ...claims.get(frameWin) }; // stay with the one we have
        // The bigger picture wins (a page's own small preview or advert loses to the player in a
        // frame, and the other way round); a frame once taken is kept while it keeps claiming.
        const useFrame = !!claim && (claim.win === frameWin || !chosen || !hasMedia(chosen) || claim.area > chosenArea);
        if (useFrame) {
          frameWin = claim.win;
          if (!(frameEl && frameEl.isConnected && frameEl.contentWindow === frameWin)) frameEl = collect(document, 'iframe', []).find((f) => f.contentWindow === frameWin) || null;
        } else {
          frameWin = null;
          frameEl = null;
        }

        // 3. tell the parent / the frame
        if (!TOP && ((chosen && hasMedia(chosen)) || frameEl)) post(window.parent, { type: 'claim', area: frameEl ? claim.area : chosenArea });
        if (frameEl && active()) post(frameWin, { type: 'grant' });

        if (!active()) {
          // Not the frame Pane is showing: leave it be, but never let it be heard.
          if (marked.size) unsolo();
          if (Date.now() - born > 5000) for (const v of document.querySelectorAll('video')) if (!v.muted) v.muted = true;
          return;
        }

        if (frameEl) {
          for (const own of document.querySelectorAll('video')) if (!own.muted) own.muted = true; // only the frame's video is heard
          return void solo(frameEl);
        }
        const v = chosen;
        // Some players only make their <video>, or only give it something to play, once their
        // big play button is pressed: press it, once, when nothing has turned up by itself.
        if ((!v || !hasMedia(v)) && !clicked && !claims.size && Date.now() - born > 4500) {
          const button = collect(document, PLAY_BUTTONS, []).find((b) => b.getClientRects().length);
          if (button) {
            clicked = true;
            try {
              button.click();
            } catch {}
          }
        }
        if (!v) {
          if (marked.size) unsolo();
          return;
        }
        solo(v);
        if (v.controls) v.controls = false;
        applyAudio();
        // Other videos on the page (the next one in a feed, a preview) stay silent.
        for (const other of document.querySelectorAll('video')) if (other !== v && !other.muted) other.muted = true;
        if (!startDone && v.readyState >= 1) {
          startDone = true;
          const [a, b] = range(v);
          if (desired.start > 0 && v.duration !== Infinity && desired.start < b - 2) v.currentTime = Math.max(a, desired.start);
        }
        if (!started) {
          if (!v.paused && v.currentTime > 0.2) started = true;
          else if (v.paused && hasMedia(v)) v.play().catch(() => {});
        }
      }

      const PLAY_BUTTONS =
        '.vjs-big-play-button, .jw-icon-display, .plyr__control--overlaid, [data-plyr="play"], button[aria-label="Play" i], button[title="Play" i], [role="button"][aria-label="Play" i], .ytp-large-play-button';

      function onBind(v) {
        // A site that puts the sound back to its own idea is put right at once (a few times a
        // second at most, so two scripts can never chase each other for ever).
        v.addEventListener('volumechange', () => {
          if (v !== mine()) return;
          fights += 1;
          applyAudio();
        });
      }

      function snapshot() {
        if (!active() || frameEl) return null; // the frame with the video reports, nobody else
        const v = chosen;
        const s = { hasPlayer: !!v, ready: false, error: null, kind: 'video', id: '', title: document.title || '' };
        if (!v) return s;
        if (v.error && v.readyState === 0) s.error = "This video can't be played here.";
        const [a, b] = range(v);
        s.isLive = v.duration === Infinity;
        s.width = v.videoWidth;
        s.height = v.videoHeight;
        s.ready = v.readyState >= 1 && v.videoWidth > 0;
        s.paused = v.paused;
        s.ended = v.ended;
        s.buffering = !v.paused && !v.ended && v.readyState < 3;
        s.time = v.currentTime;
        s.duration = s.isLive ? 0 : b;
        s.seekStart = a;
        s.seekEnd = b;
        s.liveHead = s.isLive && b - v.currentTime < 12;
        s.buffered = 0;
        for (let i = 0; i < v.buffered.length; i++) {
          if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) >= v.currentTime) s.buffered = v.buffered.end(i);
        }
        s.rate = v.playbackRate;
        s.rates = s.isLive ? [] : [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
        s.volume = v.volume;
        s.muted = v.muted;
        s.qualities = [];
        s.quality = '';
        s.qualityLabel = v.videoHeight ? `${v.videoHeight}p` : '';
        s.qualityPref = 'auto';
        const subs = [...v.textTracks].filter((t) => t.kind === 'subtitles' || t.kind === 'captions');
        s.captions = { available: subs.length > 0, on: subs.some((t) => t.mode === 'showing') };
        s.ad = { showing: false, skippable: false };
        s.chatAvailable = false;
        s.gate = null;
        return s;
      }

      const seekTo = (t) => {
        const v = mine();
        if (!v || typeof t !== 'number' || !Number.isFinite(t)) return;
        const [a, b] = range(v);
        if (b > a) v.currentTime = Math.min(Math.max(t, a), Math.max(a, b - 0.3));
      };

      const commands = {
        play() {
          started = true;
          const v = mine();
          if (v) v.play().catch(() => {});
        },
        pause() {
          started = true;
          const v = mine();
          if (v) v.pause();
        },
        toggle() {
          const v = mine();
          if (!v) return;
          started = true;
          if (v.ended) v.currentTime = range(v)[0];
          if (v.paused || v.ended) v.play().catch(() => {});
          else v.pause();
        },
        seek: seekTo,
        seekBy(delta) {
          const v = mine();
          if (v && typeof delta === 'number') seekTo(v.currentTime + delta);
        },
        seekFraction(f) {
          const v = mine();
          if (!v) return;
          const [a, b] = range(v);
          seekTo(a + (b - a) * Math.min(Math.max(f, 0), 0.999));
        },
        setRate(r) {
          const v = mine();
          if (v && v.duration !== Infinity) v.playbackRate = r;
        },
        setQuality() {},
        toggleCaptions() {
          const v = mine();
          if (!v) return;
          const subs = [...v.textTracks].filter((t) => t.kind === 'subtitles' || t.kind === 'captions');
          const on = subs.some((t) => t.mode === 'showing');
          subs.forEach((t, i) => (t.mode = !on && i === 0 ? 'showing' : 'disabled'));
        },
        goLive() {
          const v = mine();
          if (!v) return;
          const [, b] = range(v);
          if (v.duration === Infinity && b > 0) v.currentTime = Math.max(0, b - 3);
          v.play().catch(() => {});
        },
        skipAd() {},
        frame(dir) {
          const v = mine();
          if (!v || v.duration === Infinity) return;
          v.pause();
          seekTo(v.currentTime + (dir < 0 ? -1 : 1) / 30);
        },
        acceptGate() {},
      };

      return { video: mine, snapshot, applyAudio, tick, onBind, commands };
    });

    // Commands from Pane arrive here, in the top page. When the video is in a frame they are
    // passed down to it; volume and speed are kept here as well, in case the video moves.
    const agent = window.__paneAgent;
    if (agent && !agent.__relay) {
      const run = agent.cmd;
      agent.__relay = true;
      agent.cmd = (name, arg) => {
        if (frameEl && frameWin) {
          post(frameWin, { type: 'cmd', name, arg });
          if (!/^set/.test(name)) return;
        }
        run(name, arg);
      };
    }
  })();
