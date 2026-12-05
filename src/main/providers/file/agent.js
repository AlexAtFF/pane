// Runs INSIDE Pane's own page for a video file (player.html), after providers/agent-core.js.
// The page's address ends in ?f=<token>; src/main/media.js serves everything under that token.
//
// Two ways to play (media.js decides, see its header):
//   native   <video src="/v/<token>">: the file as it is. Chromium does the seeking.
//   stream   <video src="/t/<token>?ss=N">: FFmpeg converts from N seconds in, as it plays.
//            The <video> then only knows about the part converted so far, so the real position
//            is `base` + its own clock, the real length comes from media.js, and a seek outside
//            what has arrived starts the stream again from the new place.
// A file that should have played natively but didn't (or came up without a picture) is tried
// once more as a stream, when FFmpeg is there.
window.__paneAgentStart &&
  window.__paneAgentStart(({ desired, push }) => {
    const v = document.getElementById('v');
    const token = new URLSearchParams(location.search).get('f') || '';
    let info = null;
    let mode = 'wait'; // wait | native | stream | error
    let base = 0; // stream: where in the file the <video>'s zero is
    let error = null;
    let triedStream = false;
    let startDone = false;
    let seekTimer = null;
    let pending = null; // stream: a seek waiting to restart the stream

    const NO_TOOLS = "Pane can't play this kind of file by itself. It can once FFmpeg is installed on this PC.";

    const total = () => (mode === 'stream' ? info.duration || 0 : Number.isFinite(v.duration) ? v.duration : 0);
    const now = () => (pending !== null ? pending : mode === 'stream' ? base + v.currentTime : v.currentTime);

    function load(src, paused) {
      v.src = src;
      v.defaultPlaybackRate = desired.rate || 1;
      v.playbackRate = desired.rate || 1;
      if (!paused) v.play().catch(() => {});
    }

    function openNative() {
      mode = 'native';
      load(`/v/${token}`, false);
    }

    function openStream(at, paused) {
      mode = 'stream';
      triedStream = true;
      base = Math.max(0, Math.min(at || 0, Math.max(0, (info.duration || 0) - 1)));
      pending = null;
      load(`/t/${token}?ss=${base.toFixed(3)}`, paused);
    }

    function fail(text) {
      mode = 'error';
      error = text;
      push();
    }

    fetch(`/info/${token}`)
      .then((r) => r.json())
      .then((i) => {
        info = i;
        if (!i.ok) return fail(i.error || "This file can't be played.");
        if (i.native || !i.tools) openNative();
        else openStream(desired.start > 0 && desired.start < i.duration - 2 ? desired.start : 0, false);
        startDone = mode === 'stream';
        return push();
      })
      .catch(() => fail("This file can't be played."));

    v.addEventListener('error', () => {
      if (!info || mode === 'error' || mode === 'wait') return;
      if (mode === 'native' && info.tools && !triedStream) return void openStream(v.currentTime || 0, false);
      fail(info.tools ? "Pane can't play this file." : NO_TOOLS);
    });

    v.addEventListener('loadedmetadata', () => {
      if (mode !== 'native') return;
      // Sound but no picture: Chromium doesn't know the picture's format.
      if (!v.videoWidth) {
        if (info.tools && !triedStream) return void openStream(0, false);
        return void fail(info.tools ? "Pane can't play this file." : NO_TOOLS);
      }
      if (!startDone) {
        startDone = true;
        if (desired.start > 0 && desired.start < v.duration - 2) v.currentTime = desired.start;
      }
    });

    function applyAudio() {
      if (desired.volume != null && Math.abs(v.volume - desired.volume) > 0.005) v.volume = desired.volume;
      if (desired.muted != null && v.muted !== desired.muted) v.muted = desired.muted;
    }

    function snapshot() {
      const s = { hasPlayer: true, ready: false, error, kind: 'video', id: '', title: '' };
      if (mode === 'wait' || mode === 'error') return s;
      const t = now();
      const d = total();
      s.isLive = false;
      s.width = v.videoWidth;
      s.height = v.videoHeight;
      s.ready = v.readyState >= 1 && v.videoWidth > 0;
      s.paused = v.paused;
      s.ended = v.ended && pending === null;
      s.buffering = (!v.paused && !v.ended && v.readyState < 3) || pending !== null;
      s.time = d ? Math.min(t, d) : t;
      s.duration = d;
      s.seekStart = 0;
      s.seekEnd = d;
      s.liveHead = false;
      s.buffered = 0;
      const off = mode === 'stream' ? base : 0;
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) >= v.currentTime) s.buffered = off + v.buffered.end(i);
      }
      s.rate = v.playbackRate;
      s.rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
      s.volume = v.volume;
      s.muted = v.muted;
      s.qualities = [];
      s.quality = '';
      s.qualityLabel = v.videoHeight ? `${v.videoHeight}p` : '';
      s.qualityPref = 'auto';
      s.captions = { available: false, on: false };
      s.ad = { showing: false, skippable: false };
      s.chatAvailable = false;
      s.gate = null;
      return s;
    }

    function seekTo(t) {
      if (typeof t !== 'number' || !Number.isFinite(t) || mode === 'wait' || mode === 'error') return;
      const d = total();
      const to = Math.min(Math.max(t, 0), Math.max(0, d - 0.3));
      if (mode === 'native') {
        if (d > 0) v.currentTime = to;
        return;
      }
      // stream: inside what has arrived, the <video> can go there itself
      const rel = to - base;
      for (let i = 0; i < v.buffered.length; i++) {
        if (rel >= v.buffered.start(i) && rel <= v.buffered.end(i) - 0.2) {
          clearTimeout(seekTimer);
          pending = null;
          v.currentTime = rel;
          return;
        }
      }
      // outside it: start the stream again from there (once the dragging stops)
      pending = to;
      clearTimeout(seekTimer);
      seekTimer = setTimeout(() => openStream(to, v.paused && !v.ended), 180);
    }

    const commands = {
      play: () => v.play().catch(() => {}),
      pause: () => v.pause(),
      toggle() {
        if (v.ended) {
          if (mode === 'stream') return void openStream(0, false);
          v.currentTime = 0;
        }
        if (v.paused || v.ended) v.play().catch(() => {});
        else v.pause();
      },
      seek: seekTo,
      seekBy: (delta) => typeof delta === 'number' && seekTo(now() + delta),
      seekFraction: (f) => seekTo(total() * Math.min(Math.max(f, 0), 0.999)),
      setRate(r) {
        v.defaultPlaybackRate = r;
        v.playbackRate = r;
      },
      setQuality() {},
      toggleCaptions() {},
      goLive() {},
      skipAd() {},
      frame(dir) {
        v.pause();
        seekTo(now() + (dir < 0 ? -1 : 1) / 30);
      },
      acceptGate() {},
    };

    return { video: () => v, snapshot, applyAudio, commands };
  });
