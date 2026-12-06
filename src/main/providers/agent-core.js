// Runs INSIDE the site's page (main world), injected before the provider's own agent.js.
// This is the half every provider shares: it reports state to Pane and receives
// commands. The provider's agent.js supplies an "adapter" that knows the site:
//
//   window.__paneAgentStart((kit) => ({
//     video()        the <video> element, or null
//     snapshot()     the state object sent to Pane (see providers/README in CLAUDE.md)
//     applyAudio()   make the player match kit.desired.volume / kit.desired.muted
//     commands       { play, pause, toggle, seek, seekBy, setQuality, ... }
//     tick()         optional, runs once a second
//     onBind(video)  optional, runs when a (new) <video> element appears
//   }));
//
//   state out:    window.__paneBridge.post(state)      (providers/preload.js)
//   commands in:  window.__paneAgent.cmd(name, arg)
(() => {
  if (window.__paneAgent || window.__paneAgentStart) return;
  const bridge = window.__paneBridge;
  if (!bridge) return;

  const EVENTS = [
    'loadedmetadata', 'durationchange', 'canplay', 'play', 'playing', 'pause', 'waiting', 'seeking',
    'seeked', 'ended', 'volumechange', 'ratechange', 'resize', 'progress', 'timeupdate', 'emptied',
  ];
  const own = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);

  window.__paneAgentStart = (makeAdapter) => {
    if (window.__paneAgent) return;

    // What this window wants, regardless of what the site remembers from elsewhere.
    const desired = { volume: null, muted: null, quality: 'auto', blockAds: false, rate: 1, start: 0, rewind: null };

    // Volume above 100% (up to VOLUME_MAX, like VLC). The site's player stops at 100%, so the
    // rest is a Web Audio gain after the <video>: desired.volume (what the player gets) is at
    // most 1 and `boost` is the extra. Only for a video streamed through this page (MSE blob:,
    // which YouTube and Twitch streams are): a file from another site would play silent through
    // Web Audio, so such a video stays at 100%. Once a <video> is routed through the gain it stays
    // routed (that can't be undone), at gain 1 when not boosted.
    const VOLUME_MAX = 1.5;
    let boost = 1;
    const sound = { ctx: null, gain: null, routed: new WeakSet() };
    function setWanted(x) {
      const v = Math.min(Math.max(+x || 0, 0), VOLUME_MAX);
      desired.volume = Math.min(v, 1);
      boost = v > 1 ? v : 1;
    }
    function canBoost(v) {
      const src = String(v.currentSrc || v.src || '');
      return src.startsWith('blob:') || src.startsWith(`${location.origin}/`);
    }
    function applyBoost() {
      const v = adapter.video();
      if (!v || (boost <= 1 && !sound.gain)) return;
      try {
        if (!sound.routed.has(v)) {
          if (boost <= 1 || !canBoost(v)) return;
          if (!sound.ctx) {
            sound.ctx = new AudioContext();
            sound.gain = sound.ctx.createGain();
            sound.gain.connect(sound.ctx.destination);
          }
          sound.ctx.createMediaElementSource(v).connect(sound.gain);
          sound.routed.add(v);
        }
        sound.gain.gain.value = boost;
        if (sound.ctx.state === 'suspended') sound.ctx.resume().catch(() => {});
      } catch {}
    }
    /** The volume the user hears, as reported to Pane (above 1 only while really boosted). */
    function heardVolume(s) {
      const v = adapter.video();
      if (s && typeof s.volume === 'number' && boost > 1 && v && sound.routed.has(v) && s.volume >= 0.99) s.volume = boost;
      return s;
    }
    let boundVideo = null;
    let pushTimer = null;
    let lastPush = 0;

    function push() {
      lastPush = Date.now();
      clearTimeout(pushTimer);
      pushTimer = null;
      try {
        bridge.post(heardVolume(adapter.snapshot()));
      } catch {}
    }

    // Coalesce bursts of events; never report more than ~5x a second.
    function schedule() {
      if (pushTimer) return;
      pushTimer = setTimeout(push, Math.max(0, 200 - (Date.now() - lastPush)));
    }

    const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';

    const adapter = makeAdapter({ desired, push, schedule, shown });

    const applyAudio = () => {
      try {
        adapter.applyAudio();
      } catch {}
      applyBoost();
    };

    function bind() {
      const v = adapter.video();
      if (!v || v === boundVideo) return;
      boundVideo = v;
      for (const name of EVENTS) v.addEventListener(name, schedule);
      v.addEventListener('loadedmetadata', applyAudio);
      v.addEventListener('loadedmetadata', () => {
        try {
          applyRate();
        } catch {}
      });
      if (adapter.onBind) adapter.onBind(v);
      applyAudio();
    }

    // When the window is (almost) exactly the video's shape, let the picture cover
    // the last pixel of rounding instead of leaving a hairline bar (see page.css).
    function fit() {
      const v = adapter.video();
      if (!v || !v.videoWidth || !window.innerHeight) return;
      const mismatch = Math.abs(window.innerWidth / window.innerHeight / (v.videoWidth / v.videoHeight) - 1);
      document.documentElement.classList.toggle('pane-cover', mismatch < 0.012);
    }
    window.addEventListener('resize', fit);

    // The window's speed holds for every video it plays; sites reset it on each new video.
    function applyRate() {
      const v = adapter.video();
      if (!v || !v.readyState || !adapter.commands.setRate) return;
      if (Math.abs(v.playbackRate - desired.rate) > 0.001) adapter.commands.setRate(desired.rate);
    }

    function housekeeping() {
      try {
        bind();
        fit();
        applyRate();
        if (adapter.tick) adapter.tick();
      } catch {}
      schedule();
    }

    const common = {
      setVolume(x) {
        setWanted(x);
        if (desired.volume > 0 && desired.muted) desired.muted = false;
        applyAudio();
      },
      setMuted(flag) {
        desired.muted = !!flag;
        applyAudio();
      },
    };
    // setRate is the provider's, but the wish is kept here so it survives new videos.
    if (adapter.commands.setRate) {
      const siteSetRate = adapter.commands.setRate;
      adapter.commands.setRate = (r) => {
        const rate = Number(r);
        if (!Number.isFinite(rate) || rate <= 0) return;
        desired.rate = rate;
        siteSetRate(rate);
      };
    }

    window.__paneAgent = {
      push,
      cmd(name, arg) {
        const fn = own(adapter.commands, name) ? adapter.commands[name] : own(common, name) ? common[name] : null;
        try {
          if (fn) fn(arg);
        } catch {}
        setTimeout(push, 30);
      },
      configure(opts) {
        if (!opts) return;
        if (typeof opts.volume === 'number') setWanted(opts.volume);
        if (typeof opts.muted === 'boolean') desired.muted = opts.muted;
        if (typeof opts.quality === 'string') desired.quality = opts.quality;
        if (typeof opts.blockAds === 'boolean') desired.blockAds = opts.blockAds;
        if (typeof opts.rate === 'number' && opts.rate > 0) desired.rate = opts.rate;
        if (typeof opts.start === 'number' && opts.start > 0) desired.start = opts.start; // where to resume (file, web)
        if ('rewind' in opts) desired.rewind = opts.rewind || null; // a live stream's recording (twitch/rewind.js)
        applyAudio();
      },
    };

    setInterval(housekeeping, 1000);
    housekeeping();
  };
})();
