'use strict';
// Watch party: several people's Panes play the same video in step. Each Pane still plays the
// video from the site itself; only the controls are shared.
//
//   Start   right-click > Start watch party. This window becomes the HOST; an invite
//           (pane://party/<code>) is copied to the clipboard.
//   Join    open the invite (link box, right-click > Join watch party, or clicking it).
//
// The host is the reference. It holds the shared state (which video, playing or not, speed)
// and its own player's position is "the" position. Every message goes through the host
// (the network side, src/party/net.js, is a star). Guests:
//   - send what their user did (play, pause, seek, speed, open a video, queue changes);
//   - follow the host's state: same video, same play/pause, same speed, and catch up when
//     they drift (a nudge in speed for small gaps, a seek for big ones);
//   - report when they are stuck (loading, buffering, an ad being removed). While anyone is
//     stuck the host pauses everyone ("Waiting for Sam"), for up to WAIT_LIMIT.
// Chat, reactions, drawings on the video, mouse pointers and the member list go through the host
// too. Everyone has a name colour (picked in the party panel, else one handed out by the host).
// A guest's own mouse over the video is sent ~15x a second ('cursor'); others choose in the
// panel whether to see it (and whether to see that person's drawings) - that choice is local.
//
// Drawing: a stroke is { id, c (colour '#rrggbb'), s (line width, fraction of the picture's
// height), t (0 pen, 1 highlighter, 2 eraser, 3 line, 4 arrow, 5 box, 6 circle, 7 laser, 8 liquify;
// see draw.js), r (a shape's points replacing the last ones), f (seconds until it fades by itself, 0 = stays),
// p: [x, y, x, y, ...] } with x/y as
// fractions of the picture (0..1), so it lands on the same spot whatever size each window is.
// A stroke arrives in pieces while it is drawn ('seg'). The host keeps everything drawn on the
// current video (sent to people who join later; not the fading ones) and forgets it when the
// video changes.
//
// SEVERAL WINDOWS IN ONE PARTY ("panels"). A party starts in one window (the first panel: it
// owns the connection, the member list, the chat and the party panel). More windows can be
// added (right-click > Add this window to the watch party): each is a Party object too, with
// `parent` set, and shares everything a single window shares (its own video, play/pause,
// position, speed, queue, drawings, pointers, who it waits for), but talks through the first
// window's connection: its messages travel wrapped as { type: 'sub', ch: <panel id>, m }.
//   - The host sends the list of panels ('panels': id + where the window sits relative to the
//     first window's picture). A guest's Pane opens a window per panel, puts it in the same
//     place relative to its own first window (once, when the panel appears), and says 'here' on
//     that channel; the host answers with that panel's queue, drawings and state.
//   - A guest asks for one of its own windows to become a panel with 'panel-req' (with where it
//     sits beside the guest's first party window; the host opens a window for it in that same
//     place beside its own first window, so it lands there for everyone; the asker's window is adopted instead of a new one being opened).
//   - The party is the same set of windows for everyone. Whoever takes a panel out (Back, closing
//     its window, the menu) takes it out for all: a guest says 'gone' and the host removes it. On
//     every PC a window Pane opened for that panel closes; one the person added themselves stays
//     open, out of the party.
// Older Panes ignore 'sub' and 'panels': they simply see the first window only.
//
// Everything that arrives from another PC is untrusted: validate() checks every message,
// links only ever go through providers.parse, and text is length-capped (the overlay shows
// it with textContent).

const { BrowserWindow, clipboard, ipcMain } = require('electron');
const path = require('path');
const crypto = require('crypto');
const providers = require('./providers');
const config = require('./config');

const PROTOCOL = 1;
const INVITE_PREFIX = 'pane://party/';
const REACTIONS = ['😂', '😮', '❤️', '🔥', '👏', '😢']; // the quick row until someone has favourites
// One emoji (any of them, with joiners / variation selectors / keycaps / tag sequences), nothing else.
const EMOJI_RE = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[#*0-9]\uFE0F?\u20E3|[\u200D\uFE0F]|[\u{E0020}-\u{E007F}])+$/u;
const isEmoji = (v) => typeof v === 'string' && v.length <= 32 && EMOJI_RE.test(v) && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(v);
const HEARTBEAT_MS = 1500;
const WAIT_LIMIT_MS = 20000; // stop waiting for someone who has been stuck this long
const STUCK_AFTER_MS = 900; // a hiccup shorter than this doesn't stop anyone
const SEEK_GAP = 1.5; // seconds apart before a guest jumps
const PAUSED_GAP = 0.25; // while paused a jump costs nothing, so line up closely
const NUDGE_START = 0.3; // seconds apart before a guest speeds up / slows down a little...
const NUDGE_STOP = 0.12; // ...until it is this close
const NUDGE_GAIN = 0.15; // speed change per second of gap (1 s behind: 15% faster)
const NUDGE_MIN = 0.04;
const NUDGE_MAX = 0.2;
const DRAW_MAX_STROKES = 400;
const DRAW_MAX_POINTS = 40000; // x/y pairs kept, all strokes together
const DRAW_SEG_POINTS = 64; // x/y pairs in one 'seg'
const DRAW_COLORS = ['#ff4d4d', '#ffd43b', '#3fcf8e', '#4dabf7', '#ffffff', '#c77dff', '#ff8fd1', '#111111'];
const DRAW_STROKE_POINTS = 3000; // x/y pairs in one stroke
const MAX_PANELS = 8; // windows in one party, the first included
const QUIET = !!process.env.PANE_PROBE && !process.env.PANE_PROBE_SHOW; // probe windows sit off-screen

const parties = new Set();
let ipcWired = false;

const now = () => Date.now();
const clampText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Chat text: like clampText, but line breaks (Shift+Enter) stay; at most 12 lines. */
const clampChat = (v) =>
  typeof v === 'string'
    ? v
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .split('\n')
        .slice(0, 12)
        .join('\n')
        .trim()
        .slice(0, 500)
    : '';

/** A drawing message from anywhere -> a clean one, or null. */
function cleanDraw(m, maxPairs = DRAW_SEG_POINTS) {
  if (!m || typeof m !== 'object') return null;
  const op = m.op;
  if (op === 'clear') return { op };
  const id = typeof m.id === 'string' && /^[A-Za-z0-9:_-]{1,40}$/.test(m.id) ? m.id : null;
  if (!id) return null;
  if (op === 'del') return { op, id };
  if (op !== 'seg') return null;
  if (!Array.isArray(m.p) || m.p.length < 2 || m.p.length > maxPairs * 2 || m.p.length % 2) return null;
  const p = [];
  for (const v of m.p) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < -0.05 || v > 1.05) return null;
    p.push(Math.round(v * 10000) / 10000);
  }
  // 0.6.1 sent colour and size as numbers from a short list; they are turned into the new kind.
  const c = typeof m.c === 'string' && /^#[0-9a-f]{6}$/i.test(m.c) ? m.c.toLowerCase() : DRAW_COLORS[Number.isInteger(m.c) ? m.c : 0] || DRAW_COLORS[0];
  const oldSize = Number.isInteger(m.w) ? [0.0025, 0.005, 0.009, 0.016][m.w] : null;
  const s = typeof m.s === 'number' && Number.isFinite(m.s) ? Math.min(Math.max(m.s, 0.0008), 0.2) : oldSize || 0.005;
  // 0 pen 1 highlighter 2 eraser 3 line 4 arrow 5 box 6 circle 7 laser 8 liquify (draw.js)
  const t = Number.isInteger(m.t) && m.t >= 0 && m.t < 9 ? m.t : 0;
  const fs = m.f === true || m.f === 1 ? 3 : typeof m.f === 'number' && Number.isFinite(m.f) ? Math.min(Math.max(m.f, 0), 30) : 0;
  const f = t === 2 || t === 8 ? 0 : fs;
  const out = { op, id, c, s, t, f, p };
  if (m.r) out.r = 1; // a shape's points, replacing the ones before (it is being dragged)
  return out;
}

/** "pane://party/abc123" (or just the code) -> host peer id, or null. */
function parseInvite(text) {
  const m = /^(?:pane:\/\/party\/)?([a-z0-9]{6,24})\/?$/i.exec(String(text || '').trim());
  return m ? `pane-${m[1].toLowerCase()}` : null;
}
const inviteFor = (hostId) => `${INVITE_PREFIX}${hostId.replace(/^pane-/, '')}`;

/** A source's identity, to tell whether two Panes are on the same video. */
const keyOf = (source) => (source ? `${source.provider}:${source.id || source.url}` : null);

// Name colours on offer in the panel (and handed out in this order to people who haven't picked one).
const NAME_COLORS = ['#9fd3ff', '#3fcf8e', '#ffd43b', '#ff8a5c', '#ff6b9a', '#c77dff', '#5eead4', '#7db0ff', '#f97316', '#a3e635'];
const cleanColor = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);
function savedColor() {
  const p = config.get().party;
  return (p && cleanColor(p.color)) || null;
}
const CURSOR_EVERY_MS = 45; // the host passes on at most ~20 pointer moves a second per person

function savedName() {
  const p = config.get().party;
  return (p && clampText(p.name, 24)) || '';
}

function wireIpc() {
  if (ipcWired) return;
  ipcWired = true;
  ipcMain.on('pane:party-net', (event, data) => {
    for (const party of parties) if (party.net && !party.net.isDestroyed() && party.net.webContents.id === event.sender.id) party.onNet(data);
  });
}

class Party {
  /**
   * @param {object} pw     the PlayerWindow this party lives in
   * @param {{role: 'host'|'guest', name: string, hostId?: string}} opts
   */
  constructor(pw, { role, name, hostId, parent, ch }) {
    wireIpc();
    this.pw = pw;
    this.parent = parent || null; // a further panel: the party of the first window (see the header)
    this.ch = ch || null; // a further panel: its id
    this.kids = new Map(); // first window: panel id -> Party
    this.declined = new Set(); // guest: panels whose window the user closed
    this.adopt = new Map(); // guest: request number -> the window that asked to become a panel
    if (parent) {
      role = parent.isHost ? 'host' : 'guest';
      name = parent.name;
      hostId = parent.hostId;
    }
    this.isHost = role === 'host';
    this.name = clampText(name, 24) || 'Guest';
    this.hostId = this.isHost ? `pane-${crypto.randomBytes(8).toString('hex').slice(0, 10)}` : hostId;
    this.myId = null;
    this.color = savedColor() || NAME_COLORS[0];
    this.connected = false;
    this.closed = false;
    this.members = new Map(); // host: peer id -> { name, stuckSince }
    this.memberList = []; // what everyone sees: [{ id, name, host, stuck }]
    this.chat = []; // last 50: { from, text, ts }
    this.note = null; // { text, at } "Sam paused"
    this.strokes = new Map(); // host: id -> { id, c, w, p } drawn on the current video
    this.drawKey = null; // host: the video those strokes belong to
    this.shortIds = new Map(); // host: peer id -> short tag for stroke ids
    this.timers = [];

    // host: the shared state
    this.wantPlaying = true;
    this.waiting = [];
    this.lastBroadcastKey = '';
    this.selfStuckSince = 0;

    // guest: what the host last said, and the clock difference to the host
    this.remote = null;
    this.offset = 0;
    this.rtts = [];
    this.nudging = false;
    this.reportedStuck = false;
    this.stuckSince = 0;
    this.lastReconcile = 0;

    if (parent) {
      this.hostId = parent.hostId;
      this.myId = parent.myId;
      this.color = parent.color;
      this.net = null;
      if (this.isHost) {
        this.connected = parent.connected;
        this.timers.push(setInterval(() => this.heartbeat(), HEARTBEAT_MS));
      } else {
        this.timers.push(setInterval(() => this.reconcile(), 700));
        this.send(this.hostId, { type: 'here' });
      }
      this.push();
      return;
    }
    parties.add(this);
    this.net = new BrowserWindow({
      show: false,
      webPreferences: { preload: path.join(__dirname, '..', 'party', 'preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    this.net.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.net.webContents.on('will-navigate', (e) => e.preventDefault());
    this.net.loadFile(path.join(__dirname, '..', 'party', 'net.html'));
    this.push();
  }

  // ---- network ----------------------------------------------------------------

  cmd(c) {
    if (this.net && !this.net.isDestroyed()) this.net.webContents.send('pane:party-cmd', c);
  }

  send(to, msg, except) {
    if (this.parent) return void this.parent.send(to, { type: 'sub', ch: this.ch, m: msg }, except);
    this.cmd({ op: 'send', to, msg, except });
  }

  /** The party of the first window (this one, unless this is a further panel). */
  get root() {
    return this.parent || this;
  }

  /** Every window of the party on this PC, the first one first. */
  windows() {
    const root = this.root;
    return [root.pw, ...[...root.kids.values()].map((k) => k.pw)].filter((w) => w && !w.destroyed);
  }

  onNet(data) {
    if (this.closed || !data || typeof data !== 'object') return;
    switch (data.ev) {
      case 'ready':
        this.cmd(this.isHost ? { op: 'host', id: this.hostId } : { op: 'join', host: this.hostId });
        break;
      case 'open':
        this.myId = String(data.id || '');
        if (this.isHost) {
          this.connected = true;
          this.memberList = [{ id: this.myId, name: this.name, host: true, stuck: false, color: this.color }];
          this.timers.push(setInterval(() => this.heartbeat(), HEARTBEAT_MS));
          clipboard.writeText(this.invite());
          this.toast('Watch party started · invite link copied. Send it to your friends.');
          this.broadcastState(true);
        }
        this.push();
        break;
      case 'peer-joined':
        if (!this.isHost && data.peer === this.hostId) {
          this.send(this.hostId, { type: 'hello', v: PROTOCOL, name: this.name, color: savedColor() });
          this.timers.push(setInterval(() => this.ping(), 4000));
          this.timers.push(setInterval(() => this.reconcile(), 700));
          this.ping();
        }
        break;
      case 'peer-left':
        if (this.isHost) this.dropMember(String(data.peer));
        else if (data.peer === this.hostId) this.end('The watch party ended.');
        break;
      case 'message':
        this.onMessage(String(data.peer || ''), data.msg);
        break;
      case 'error':
        if (data.kind === 'unavailable-id' && this.isHost) return this.end('Could not start the watch party. Try again.');
        if (data.kind === 'no-host' || data.kind === 'peer-unavailable') return this.end('No watch party found for that invite. It may have ended.');
        if (data.kind === 'network' || data.kind === 'server-error' || data.kind === 'socket-error') {
          if (!this.connected) this.end("Couldn't reach the watch party service. Check your internet connection.");
        }
        break;
      case 'closed':
        if (!this.closed) this.end(this.isHost ? 'The watch party ended.' : 'Lost the connection to the watch party.');
        break;
      default:
    }
  }

  invite() {
    return inviteFor(this.hostId);
  }

  // ---- messages -----------------------------------------------------------------

  onMessage(from, msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    if (this.isHost) this.hostMessage(from, msg);
    else if (from === this.hostId) this.guestMessage(msg);
  }

  hostMessage(from, msg) {
    const member = this.members.get(from);
    if (this.parent) {
      // A further panel: the first window deals with who is here, names and chat.
      if (msg.type === 'here') return void this.panelJoined(from);
      if (msg.type === 'gone') return void this.panelRemovedBy(from);
      if (['hello', 'rename', 'chat', 'react', 'ping', 'sub', 'panel-req'].includes(msg.type)) return;
    }
    if (msg.type === 'hello') {
      if (msg.v !== PROTOCOL) return this.send(from, { type: 'bye', text: 'Your Pane and the host\'s are different versions. Update Pane and try again.' });
      if (this.members.size >= 15) return this.send(from, { type: 'bye', text: 'This watch party is full.' });
      let name = clampText(msg.name, 24) || 'Guest';
      const taken = new Set([this.name, ...[...this.members.values()].map((m) => m.name)]);
      for (let i = 2; taken.has(name); i++) name = `${clampText(msg.name, 21) || 'Guest'} ${i}`;
      const used = new Set([this.color, ...[...this.members.values()].map((m) => m.color)]);
      const color = cleanColor(msg.color) || NAME_COLORS.find((c) => !used.has(c)) || NAME_COLORS[this.members.size % NAME_COLORS.length];
      this.members.set(from, { name, color, stuckSince: 0, cursorAt: 0 });
      this.refreshMembers();
      this.send(from, { type: 'welcome', you: from, name, color, chat: this.chat.slice(-30), queue: this.queueItems(), strokes: [...this.strokes.values()] });
      this.broadcastState(true);
      if (this.kids.size) this.send(from, { type: 'panels', list: this.panelList() });
      return;
    }
    if (!member) return;
    switch (msg.type) {
      case 'sub': {
        const kid = this.kids.get(String(msg.ch || ''));
        if (kid && msg.m && typeof msg.m === 'object' && typeof msg.m.type === 'string') kid.hostMessage(from, msg.m);
        break;
      }
      case 'panel-req':
        this.panelRequested(from, msg);
        break;
      case 'ping':
        if (num(msg.c) !== null) this.send(from, { type: 'pong', c: msg.c, h: now() });
        break;
      case 'act':
        this.hostApply(msg, member.name);
        break;
      case 'load': {
        const source = providers.parse(String(msg.link || ''), { remote: true });
        if (source && keyOf(source) !== keyOf(this.pw.source)) {
          this.wantPlaying = true;
          this.pw.load(source, { fromParty: true });
          this.noteAll(`${member.name} opened a video`);
        }
        break;
      }
      case 'status': {
        const stuck = !!msg.stuck;
        if (stuck !== !!member.stuckSince) {
          member.stuckSince = stuck ? now() : 0;
          this.refreshMembers();
          this.evaluateWaiting();
        }
        break;
      }
      case 'chat': {
        const text = clampChat(msg.text);
        if (text) this.postChat(member.name, text);
        break;
      }
      case 'react':
        if (isEmoji(msg.emoji)) this.postReaction(member.name, msg.emoji);
        break;
      case 'queue-op':
        this.queueOp(msg);
        break;
      case 'rename': {
        // a new name and/or a new colour
        const name = msg.name != null ? this.uniqueName(msg.name, member) : member.name;
        const color = cleanColor(msg.color) || member.color;
        if (!name || (name === member.name && color === member.color)) break;
        const old = member.name;
        member.name = name;
        member.color = color;
        this.renameInChat(old, name);
        this.refreshMembers();
        this.send(from, { type: 'renamed', name, color });
        if (old !== name) this.noteAll(`${old} is now ${name}`);
        break;
      }
      case 'cursor': {
        const t = now();
        if (!msg.gone && t - member.cursorAt < CURSOR_EVERY_MS) break;
        member.cursorAt = t;
        const c = cleanCursor(msg);
        if (c) this.relayCursor({ ...c, by: from }, from);
        break;
      }
      case 'draw':
        this.hostDraw(this.tagFor(from), msg, from);
        break;
      default:
    }
  }

  guestMessage(msg) {
    switch (msg.type) {
      case 'sub': {
        const kid = this.kids.get(String(msg.ch || ''));
        if (kid && msg.m && typeof msg.m === 'object' && typeof msg.m.type === 'string' && msg.m.type !== 'sub') kid.guestMessage(msg.m);
        break;
      }
      case 'panels':
        if (!this.parent) this.setPanels(msg.list);
        break;
      case 'welcome':
        this.connected = true;
        this.name = clampText(msg.name, 24) || this.name;
        this.myId = String(msg.you || this.myId);
        if (cleanColor(msg.color)) this.color = cleanColor(msg.color);
        this.chat = Array.isArray(msg.chat) ? msg.chat.map(cleanChat).filter(Boolean).slice(-50) : [];
        this.setQueue(msg.queue);
        if (Array.isArray(msg.strokes)) {
          const strokes = msg.strokes
            .slice(0, DRAW_MAX_STROKES)
            .map((s) => {
              const d = cleanDraw({ ...s, op: 'seg' }, DRAW_STROKE_POINTS);
              return d && typeof s.by === 'string' ? { ...d, by: s.by.slice(0, 64) } : d;
            })
            .filter(Boolean);
          this.pw.toOverlay('party-draw', { op: 'all', strokes });
        }
        if (!this.parent) this.toast('Joined the watch party');
        this.push();
        break;
      case 'state':
        this.remote = { ...cleanState(msg), recv: now() };
        if (now() > (this.holdUntil || 0) - 1300) this.holdUntil = 0; // the host has caught up with us
        this.reconcile(true);
        this.push();
        break;
      case 'members':
        this.memberList = Array.isArray(msg.list)
          ? msg.list.slice(0, 16).map((m) => ({ id: String(m.id || '').slice(0, 64), name: clampText(m.name, 24), host: !!m.host, stuck: !!m.stuck, color: cleanColor(m.color) || NAME_COLORS[0] }))
          : [];
        this.push();
        break;
      case 'pong': {
        const c = num(msg.c);
        const h = num(msg.h);
        if (c === null || h === null) break;
        const rtt = now() - c;
        if (rtt < 0 || rtt > 10000) break;
        this.rtts.push({ rtt, offset: h + rtt / 2 - now() });
        if (this.rtts.length > 8) this.rtts.shift();
        // The quickest round trips give the truest clock difference.
        this.offset = [...this.rtts].sort((a, b) => a.rtt - b.rtt)[0].offset;
        break;
      }
      case 'chat': {
        const m = cleanChat(msg);
        if (m) this.addChat(m);
        break;
      }
      case 'react':
        if (isEmoji(msg.emoji)) this.pw.toOverlay('party-react', { emoji: msg.emoji, from: clampText(msg.from, 24) });
        break;
      case 'note':
        this.setNote(clampText(msg.text, 80));
        break;
      case 'renamed': {
        const name = clampText(msg.name, 24);
        if (name) {
          this.renameInChat(this.name, name);
          this.name = name;
          saveName(name);
        }
        const color = cleanColor(msg.color);
        if (color) {
          this.color = color;
          saveColor(color);
        }
        this.push();
        break;
      }
      case 'cursor': {
        const c = cleanCursor(msg);
        if (c && typeof msg.by === 'string') this.pw.toOverlay('party-cursor', { ...c, by: msg.by.slice(0, 64) });
        break;
      }
      case 'draw': {
        const d = cleanDraw(msg);
        if (d) this.pw.toOverlay('party-draw', typeof msg.by === 'string' ? { ...d, by: msg.by.slice(0, 64) } : d);
        break;
      }
      case 'queue':
        this.setQueue(msg.items);
        break;
      case 'bye':
        if (!this.parent) this.end(clampText(msg.text, 160) || 'The watch party ended.');
        break;
      default:
    }
  }

  // ---- several windows in one party (see the header) -----------------------------------

  /** Host, a further panel: someone's Pane has opened its window for this panel. */
  panelJoined(from) {
    const known = this.parent.members.get(from);
    if (!known) return;
    // name and colour stay the first window's (they can change); what this panel waits for is its own
    if (!this.members.has(from)) this.members.set(from, Object.assign(Object.create(known), { stuckSince: 0, cursorAt: 0 }));
    this.send(from, { type: 'welcome', you: from, name: known.name, color: known.color, chat: [], queue: this.queueItems(), strokes: [...this.strokes.values()] });
    this.send(from, this.sharedState());
  }

  /**
   * Host, a further panel: a guest took this panel out (Back, closing its window, the menu).
   * The party is the same set of windows for everyone, so it goes for everyone. Here the window
   * closes if Pane opened it for the party; the host's own window stays open, out of the party.
   */
  panelRemovedBy(from) {
    const who = this.parent.members.get(from);
    if (!who || this.closed) return;
    const root = this.parent;
    const pw = this.pw;
    const made = !!this.req;
    this.end(made ? null : `${who.name} took this window out of the watch party.`);
    root.sendPanels();
    root.noteAll(`${who.name} removed a window`);
    if (made && !pw.destroyed) pw.win.close();
  }

  /**
   * Where a panel's window sits, in widths of the first window's picture from its top-left corner.
   * The party panel is as wide on every PC whatever the picture's size, so it can't be counted in
   * picture-widths: a window that is as wide as the picture AND the panel here must be exactly
   * that on a PC whose picture is another size. So each side edge is also sent as { l, r } =
   * picture-widths with the panel left out, and { sl, sr } = how far across the panel it is
   * (0 = not past the picture, 1 = past the whole panel), and `a` = the window's own shape
   * (width / height), from which the receiver gets the height. x / w are what 0.6.14 reads.
   */
  layoutOf(pw) {
    try {
      const drag = require('./native-drag');
      const { screen } = require('electron');
      const scale = (w) => screen.getDisplayMatching(w.win.getBounds()).scaleFactor || 1;
      const P = drag.pixelRect(this.pw.win);
      const R = drag.pixelRect(pw.win);
      if (!P || !R) return {};
      const side = Math.round(this.pw.shownPx * scale(this.pw)); // the party panel is not part of the picture
      const vw = Math.max(1, P.width - side);
      let dx = R.x - P.x;
      if (side && dx >= vw + side - 2) dx -= side;
      const own = Math.round(pw.shownPx * scale(pw));
      const r5 = (v) => Math.round(v * 100000) / 100000;
      const edge = (c) => (c <= vw + 2 || !side ? [c / vw, 0] : c >= vw + side - 2 ? [(c - side) / vw, 1] : [1, (c - vw) / side]);
      const [l, sl] = edge(R.x - P.x);
      const [r, sr] = edge(R.x - P.x + R.width - own);
      return { x: r5(dx / vw), y: r5((R.y - P.y) / vw), w: r5((R.width - own) / vw), h: r5(R.height / vw), l: r5(l), r: r5(r), sl: r5(sl), sr: r5(sr), a: r5((R.width - own) / Math.max(1, R.height)) };
    } catch {
      return {};
    }
  }

  panelList() {
    return [...this.kids.values()].map((k) => ({ id: k.ch, ...this.layoutOf(k.pw), ...(k.req ? { by: k.req.peer, n: k.req.n } : null) }));
  }

  /** Host: everyone gets the list of panels. */
  sendPanels() {
    if (this.isHost && !this.parent && this.connected) this.send('*', { type: 'panels', list: this.panelList() });
    this.push();
  }

  /** Host: make `pw` a further panel of this party. */
  addPanel(pw, req) {
    if (!this.isHost || this.parent || this.closed || !pw || pw.destroyed || pw.party) return null;
    if (this.kids.size >= MAX_PANELS - 1) {
      pw.toOverlay('toast', { kind: 'error', text: `A watch party can have ${MAX_PANELS} windows at most` });
      return null;
    }
    let id;
    do id = crypto.randomBytes(4).toString('hex');
    while (this.kids.has(id));
    const kid = new Party(pw, { parent: this, ch: id });
    kid.req = req || null;
    this.kids.set(id, kid);
    pw.party = kid;
    this.sendPanels();
    kid.broadcastState(true);
    if (!req) kid.toast('This window is now part of the watch party');
    return kid;
  }

  /** Add one of this PC's other windows to the party (host: at once; guest: the host is asked). */
  addWindow(pw) {
    if (this.parent) return this.parent.addWindow(pw);
    if (this.closed || !pw || pw.destroyed || pw.party) return;
    if (this.isHost) return void this.addPanel(pw);
    if (this.kids.size >= MAX_PANELS - 1) return void pw.toOverlay('toast', { kind: 'error', text: `A watch party can have ${MAX_PANELS} windows at most` });
    const n = crypto.randomBytes(4).toString('hex');
    this.adopt.set(n, pw);
    // with where it sits beside my first party window, so it lands there for everyone
    this.send(this.hostId, { type: 'panel-req', link: pw.source ? pw.source.url : null, n, at: this.layoutOf(pw) });
    pw.toOverlay('toast', { kind: 'info', text: 'Adding this window to the watch party…' });
  }

  /** Host: a guest wants one of its windows in the party: open a window for it here. */
  panelRequested(from, msg) {
    if (this.parent || this.kids.size >= MAX_PANELS - 1) return;
    const t = now();
    if (t - (this.lastPanelReq || 0) < 1500) return;
    this.lastPanelReq = t;
    const n = typeof msg.n === 'string' && /^[a-z0-9]{4,16}$/.test(msg.n) ? msg.n : null;
    const source = msg.link ? providers.parse(String(msg.link), { remote: true }) : null;
    if (msg.link && !source) return;
    const wins = this.windows();
    const pw = this.pw.manager.create(source, { near: wins[wins.length - 1] });
    // where the guest has it beside their first party window, if that spot is free here; else beside the party's windows
    const at = cleanRect(msg.at);
    if (!at || !this.placeAt(pw, at, true)) this.seatBeside(pw);
    const member = this.members.get(from);
    this.addPanel(pw, { peer: from, n });
    if (member) this.noteAll(`${member.name} added a window`);
  }

  /** Host: put a window opened for a guest flush against the party's windows, where there is room. */
  seatBeside(pw) {
    try {
      const drag = require('./native-drag');
      const rects = this.windows().map((w) => drag.pixelRect(w.win)).filter(Boolean);
      const P = drag.pixelRect(this.pw.win);
      if (!P || !rects.length) return;
      const right = Math.max(...rects.map((r) => r.x + r.width));
      const bottom = Math.max(...rects.map((r) => r.y + r.height));
      const side = P.width - Math.round(this.pw.shownPx * this.scaleOf(this.pw));
      const size = { width: side, height: P.height };
      const hit = (a) => rects.some((r) => Math.min(a.x + a.width, r.x + r.width) - Math.max(a.x, r.x) > 2 && Math.min(a.y + a.height, r.y + r.height) - Math.max(a.y, r.y) > 2);
      const spots = [{ x: right, y: P.y, ...size }, { x: P.x, y: bottom, ...size }];
      const spot = spots.find((s) => !hit(s) && this.onScreen(s));
      if (spot) this.moveTo(pw, spot);
    } catch {}
  }

  scaleOf(pw) {
    const { screen } = require('electron');
    return screen.getDisplayMatching(pw.win.getBounds()).scaleFactor || 1;
  }

  /** Is this rectangle (screen pixels) mostly on a screen? */
  onScreen(r) {
    if (QUIET) return true;
    try {
      const { screen } = require('electron');
      const d = screen.screenToDipRect(null, { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
      const a = screen.getDisplayMatching(d).workArea;
      const w = Math.min(d.x + d.width, a.x + a.width) - Math.max(d.x, a.x);
      const h = Math.min(d.y + d.height, a.y + a.height) - Math.max(d.y, a.y);
      return w > 0 && h > 0 && w * h >= d.width * d.height * 0.6;
    } catch {
      return false;
    }
  }

  moveTo(pw, r) {
    const drag = require('./native-drag');
    const win = pw.win;
    if (pw.destroyed || win.isFullScreen() || win.isMaximized() || win.isMinimized()) return;
    win.setAspectRatio(0);
    win.setMinimumSize(1, 1);
    drag.setPixelBounds(win, r);
    pw.applyAspectLock();
    drag.setPixelBounds(win, r); // the shape lock may trim a pixel; the exact place wins
    pw.layout();
    require('./magnets').refreshSoon();
  }

  /** Guest: the host's list of panels. Open a window for each new one; drop the ones taken out. */
  setPanels(list) {
    if (this.isHost || this.parent || this.closed || !Array.isArray(list)) return;
    const items = [];
    for (const it of list.slice(0, MAX_PANELS - 1)) {
      if (!it || typeof it.id !== 'string' || !/^[a-z0-9]{4,16}$/.test(it.id) || items.some((x) => x.id === it.id)) continue;
      const rect = cleanRect(it);
      items.push({ id: it.id, rect, by: typeof it.by === 'string' ? it.by : null, n: typeof it.n === 'string' ? it.n : null });
    }
    for (const [id, kid] of [...this.kids]) {
      if (items.some((x) => x.id === id)) continue;
      const made = kid.made;
      const pw = kid.pw;
      kid.end(made ? null : 'This window is no longer in the watch party.');
      if (made && !pw.destroyed) pw.win.close();
    }
    for (const id of [...this.declined]) if (!items.some((x) => x.id === id)) this.declined.delete(id);
    for (const it of items) {
      if (this.kids.has(it.id) || this.declined.has(it.id)) continue;
      let pw = it.by && it.by === this.myId && it.n ? this.adopt.get(it.n) : null;
      if (it.n) this.adopt.delete(it.n);
      const made = !pw || pw.destroyed || !!pw.party;
      if (made) pw = this.pw.manager.create(null, { near: this.windows().pop() });
      const kid = new Party(pw, { parent: this, ch: it.id });
      kid.made = made;
      this.kids.set(it.id, kid);
      pw.party = kid;
      if (made && it.rect) this.placeSoon(kid, it.rect);
    }
    this.push();
  }

  /** Guest: put a panel's new window where the host's is, relative to the first window (once
   *  the party panel has finished sliding out of it). */
  placeSoon(kid, rect, tries = 0) {
    if (this.closed || kid.closed || kid.pw.destroyed) return;
    if (this.pw.slide && tries < 40) return void setTimeout(() => this.placeSoon(kid, rect, tries + 1), 100);
    this.placeAt(kid.pw, rect, false);
  }

  /**
   * Put a window where `rect` says, relative to this PC's first party window (see layoutOf).
   * `free`: only if it would not lie on another of the party's windows. True if it was placed.
   */
  placeAt(pw, rect, free) {
    try {
      const drag = require('./native-drag');
      const P = drag.pixelRect(this.pw.win);
      if (!P) return false;
      const side = Math.round(this.pw.shownPx * this.scaleOf(this.pw));
      const vw = Math.max(1, P.width - side);
      const shift = side && rect.x * vw >= vw - 2 ? side : 0; // right of the first window: past its party panel
      let left = P.x + Math.round(rect.x * vw) + shift;
      let right = P.x + Math.round((rect.x + rect.w) * vw) + shift;
      let top = P.y + Math.round(rect.y * vw);
      let bottom = P.y + Math.round((rect.y + rect.h) * vw);
      if (rect.e) {
        // the side edges with the party panel counted as what it is here, and the height from the window's shape
        left = P.x + Math.round(rect.e.l * vw + rect.e.sl * side);
        right = P.x + Math.round(rect.e.r * vw + rect.e.sr * side);
        const height = Math.round((right - left) / rect.e.a);
        if (Math.abs(top - (P.y + P.height)) <= 3) top = P.y + P.height; // right under the first window
        else if (Math.abs(bottom - P.y) <= 3) top = P.y - height; // right above it
        bottom = top + height;
      }
      if (top === P.y && Math.abs(bottom - top - P.height) <= 3) bottom = top + P.height; // the same row: exactly as tall
      const to = { x: left, y: top, width: Math.max(120, right - left), height: Math.max(80, bottom - top) };
      if (!this.onScreen(to)) return false;
      if (free) {
        const hit = (r) => Math.min(to.x + to.width, r.x + r.width) - Math.max(to.x, r.x) > 2 && Math.min(to.y + to.height, r.y + r.height) - Math.max(to.y, r.y) > 2;
        if (this.windows().some((w) => w !== pw && hit(drag.pixelRect(w.win) || { x: 0, y: 0, width: 0, height: 0 }))) return false;
      }
      this.moveTo(pw, to);
      return true;
    } catch {
      return false;
    }
  }

  // ---- what the local user does --------------------------------------------------------

  /** Turn a player command into a party action. Returns null for commands the party doesn't share. */
  actionFor(name, arg) {
    const s = this.pw.state || {};
    switch (name) {
      case 'toggle': {
        // By what the party means to do, not what the player is doing this second: while
        // everyone waits for someone the player is paused, but space still means "pause".
        const meant = this.isHost ? this.wantPlaying : this.remote ? this.remote.playing : !s.paused;
        return { kind: s.ended || !meant ? 'play' : 'pause' };
      }
      case 'play':
        return { kind: 'play' };
      case 'pause':
        return { kind: 'pause' };
      case 'seek':
        return num(arg) === null ? null : { kind: 'seek', t: arg };
      case 'seekBy':
        return num(arg) === null ? null : { kind: 'seek', t: (s.time || 0) + arg };
      case 'seekFraction':
        return num(arg) === null || !s.duration ? null : { kind: 'seek', t: s.duration * Math.min(Math.max(arg, 0), 0.999) };
      case 'setRate':
        return num(arg) === null ? null : { kind: 'rate', r: arg };
      case 'goLive':
        return { kind: 'live' };
      default:
        return null;
    }
  }

  /** PlayerWindow.player hands shared commands here instead of running them. */
  localAction(name, arg) {
    const act = this.actionFor(name, arg);
    if (!act) return false;
    this.execute(act);
    if (act.kind === 'rate') {
      // Dragging the speed slider sends a stream of speeds; the party only needs where it
      // ends up. (Until then, don't let the host's old speed pull the slider back.)
      this.pendingRate = act.r;
      if (!this.isHost) this.holdUntil = now() + 1500;
      clearTimeout(this.rateTimer);
      this.rateTimer = setTimeout(() => {
        const settled = { kind: 'rate', r: this.pendingRate };
        if (this.closed) return;
        if (this.isHost) this.hostApply(settled, null);
        else {
          this.send(this.hostId, { type: 'act', ...settled });
          this.holdUntil = now() + 1500;
        }
      }, 350);
      return true;
    }
    if (this.isHost) this.hostApply(act, null);
    else {
      this.send(this.hostId, { type: 'act', ...act });
      // Until the host has answered, don't "correct" what the user just did.
      this.holdUntil = now() + 1500;
      if (this.remote && (act.kind === 'play' || act.kind === 'pause')) this.remote.playing = act.kind === 'play';
    }
    return true;
  }

  /** Run an action on this window's own player, without it coming back to the party. */
  execute(act) {
    const pw = this.pw;
    if (act.kind === 'play') pw.player('play', null, { fromParty: true });
    else if (act.kind === 'pause') pw.player('pause', null, { fromParty: true });
    else if (act.kind === 'seek') pw.player('seek', act.t, { fromParty: true });
    else if (act.kind === 'rate') pw.player('setRate', act.r, { fromParty: true });
    else if (act.kind === 'live') pw.player('goLive', null, { fromParty: true });
  }

  /** Host: apply an action (by = a guest's name, or null for the host's own). */
  hostApply(raw, by) {
    const act = { kind: String(raw.kind || '') };
    if (act.kind === 'seek') {
      act.t = num(raw.t);
      if (act.t === null) return;
    } else if (act.kind === 'rate') {
      act.r = num(raw.r);
      if (act.r === null || act.r < 0.25 || act.r > 3) return;
    } else if (!['play', 'pause', 'live'].includes(act.kind)) return;
    if (by) this.execute(act); // the host's own action has already run
    if (act.kind === 'play') this.wantPlaying = true;
    if (act.kind === 'pause') this.wantPlaying = false;
    const who = by || this.name;
    const what = { play: 'pressed play', pause: 'paused', seek: 'skipped', rate: `set speed to ${Number((act.r || 1).toFixed(2))}×`, live: 'jumped to live' }[act.kind];
    this.noteAll(`${who} ${what}`);
    this.evaluateWaiting();
    // Send the new state now, and again once the player has actually moved.
    this.broadcastState(true, act.kind === 'seek' ? act.t : null);
    setTimeout(() => this.broadcastState(true), 450);
  }

  /** PlayerWindow.load hands the party every video this window opens by itself. */
  localLoad(source) {
    if (this.isHost) {
      this.wantPlaying = true;
      setTimeout(() => this.broadcastState(true), 50);
    } else {
      this.send(this.hostId, { type: 'load', link: source.url });
    }
  }

  // ---- host: the shared state ----------------------------------------------------------

  /** True when this Pane can't keep up right now (loading, buffering, an ad being removed). */
  selfStuck() {
    const s = this.pw.state || {};
    if (!this.pw.source) return true;
    if (s.error) return false; // an error won't clear by waiting
    if (s.loading || !s.ready || (s.ad && s.ad.showing)) return true;
    // "Playing" but not moving: a site can hold a video still (after a seek, say) without
    // calling it buffering.
    if (!s.paused && !s.ended && now() - (this.movedAt || now()) > 1300) return true;
    // Only a player that is trying to play and can't counts. (A paused player hardly loads
    // ahead, so "paused with little loaded" would keep everyone waiting for each other.)
    return !!s.buffering;
  }

  sharedState(seekTarget) {
    const s = this.pw.state || {};
    const source = this.pw.source;
    return {
      type: 'state',
      link: source ? source.url : null,
      key: keyOf(source),
      playing: this.wantPlaying,
      waiting: this.waiting,
      // the position as of now: the last report from the page can be a fraction of a second old
      t:
        seekTarget !== null && seekTarget !== undefined
          ? seekTarget
          : (num(s.time) || 0) + (!s.paused && !s.buffering && this.pw.stateAt ? ((now() - this.pw.stateAt) / 1000) * (s.rate || 1) : 0),
      h: now(),
      rate: this.pw.rate || 1,
      live: !!s.isLive,
      ended: !!s.ended,
    };
  }

  broadcastState(force, seekTarget) {
    if (!this.isHost || this.closed || !this.connected) return;
    const st = this.sharedState(seekTarget);
    const key = JSON.stringify([st.key, st.playing, st.waiting, st.rate]);
    if (!force && key === this.lastBroadcastKey) return;
    this.lastBroadcastKey = key;
    if (st.key !== this.drawKey) {
      // A different video: what was drawn belonged to the old one.
      if (this.drawKey !== null && this.strokes.size) this.hostDraw('h', { op: 'clear' }, null);
      this.drawKey = st.key;
    }
    this.send('*', st);
    this.push();
  }

  heartbeat() {
    if (!this.isHost) return;
    this.evaluateWaiting();
    this.enforceHost();
    this.broadcastState(true);
  }

  /** Host: who is everyone waiting for? Pauses the host's own player while anyone is. */
  evaluateWaiting() {
    if (!this.isHost) return;
    const t = now();
    const selfStuck = this.selfStuck();
    if (selfStuck && !this.selfStuckSince) this.selfStuckSince = t;
    if (!selfStuck) this.selfStuckSince = 0;
    const waiting = [];
    // A live stream that can't be rewound (live Twitch) is never held back for anyone: there is
    // no position to keep in step, and pausing it throws the stream away, so resuming loads it
    // again, which counts as buffering, which paused it again: a stall every few seconds.
    const st = this.pw.state || {};
    const cantHold = !!st.isLive && !(st.seekEnd > st.seekStart);
    if (this.wantPlaying && !cantHold) {
      const consider = (name, since) => {
        if (since && t - since > STUCK_AFTER_MS && t - since < WAIT_LIMIT_MS) waiting.push(name);
      };
      consider(this.name, this.selfStuckSince); // the host's own player stalling holds everyone too
      for (const m of this.members.values()) consider(m.name, m.stuckSince);
    }
    if (JSON.stringify(waiting) !== JSON.stringify(this.waiting)) {
      this.waiting = waiting;
      this.enforceHost();
      this.broadcastState(true);
      this.refreshMembers();
    }
  }

  /** Host: make its own player match the shared state. */
  enforceHost() {
    const s = this.pw.state || {};
    if (!this.pw.source || !s.hasPlayer || s.ended || s.error || s.loading) return;
    const shouldPlay = this.wantPlaying && !this.waiting.length;
    // (A player that was reloaded while paused sits unstarted, not ready, until told to play.)
    if (shouldPlay && s.paused) this.execute({ kind: 'play' });
    else if (!shouldPlay && !s.paused && s.ready) this.execute({ kind: 'pause' });
  }

  /**
   * A player that shows an error in a party (the site's "something went wrong", often after
   * a burst of seeks) is reloaded on its own after a few seconds, at most every 15 s; the
   * party then brings it back to the shared position.
   */
  retryIfBroken() {
    const s = this.pw.state || {};
    const t = now();
    if (!s.error || !this.pw.source) {
      this.errorSince = 0;
      return;
    }
    if (!this.errorSince) this.errorSince = t;
    if (t - this.errorSince > 3000 && t - (this.lastRetry || 0) > 15000) {
      this.lastRetry = t;
      this.errorSince = 0;
      this.pw.load(this.pw.source, { fromParty: true });
    }
  }

  /** Remember when the position last moved (see selfStuck). */
  trackMovement() {
    const s = this.pw.state || {};
    const t = num(s.time);
    if (s.paused || t === null || this.lastTime === undefined || Math.abs(t - this.lastTime) > 0.05 || !this.movedAt) this.movedAt = now();
    this.lastTime = t;
  }

  refreshMembers() {
    if (!this.isHost) return;
    if (this.parent) return void this.push(); // the list is the first window's
    const t = now();
    this.memberList = [
      { id: this.myId, name: this.name, host: true, stuck: false, color: this.color },
      ...[...this.members.entries()].map(([id, m]) => ({ id, name: m.name, host: false, stuck: !!m.stuckSince && t - m.stuckSince > STUCK_AFTER_MS, color: m.color })),
    ];
    this.send('*', { type: 'members', list: this.memberList });
    this.push();
  }

  dropMember(id) {
    for (const k of this.kids.values()) k.dropMember(id);
    if (!this.members.delete(id)) return;
    this.refreshMembers();
    this.evaluateWaiting();
  }

  noteAll(text) {
    this.setNote(text);
    if (this.isHost) this.send('*', { type: 'note', text });
  }

  // ---- guest: following the host ---------------------------------------------------------

  /** Report "stuck" to the host when it changes (after STUCK_AFTER_MS, so hiccups don't count). */
  reportStatus() {
    const stuck = this.selfStuck() || (this.remote && this.remote.key !== keyOf(this.pw.source));
    const t = now();
    if (stuck && !this.stuckSince) this.stuckSince = t;
    if (!stuck) this.stuckSince = 0;
    const report = stuck && t - this.stuckSince > STUCK_AFTER_MS / 2;
    if (report !== this.reportedStuck) {
      this.reportedStuck = report;
      this.send(this.hostId, { type: 'status', stuck: report });
    }
  }

  reconcile(fromHost) {
    if (this.isHost || this.closed || !this.remote) return;
    const t = now();
    if (!fromHost && t - this.lastReconcile < 400) return;
    this.lastReconcile = t;
    const r = this.remote;
    const pw = this.pw;
    // Same video
    if (r.link && r.key !== keyOf(pw.source)) {
      const source = providers.parse(r.link, { remote: true });
      if (source && keyOf(source) !== this.loadingKey) {
        this.loadingKey = keyOf(source);
        pw.load(source, { fromParty: true });
      }
      this.reportStatus();
      return;
    }
    this.loadingKey = null;
    this.reportStatus();
    const s = pw.state || {};
    const playing = r.playing && !r.waiting.length;
    if (t < (this.holdUntil || 0)) return;
    if (!s.ready && s.hasPlayer && !s.loading && !s.error && s.paused && playing) return void this.execute({ kind: 'play' });
    if (!s.ready || s.loading || s.error || (s.ad && s.ad.showing)) return;
    // Same speed (unless nudging to catch up)
    if (!this.nudging && Math.abs((pw.rate || 1) - r.rate) > 0.001) this.execute({ kind: 'rate', r: r.rate });
    // Same play / pause
    if (r.ended && s.ended) return;
    if (playing && s.paused && !s.ended) this.execute({ kind: 'play' });
    if (!playing && !s.paused) this.execute({ kind: 'pause' });
    // Same position
    const seekable = !s.isLive || s.seekEnd > s.seekStart;
    if (!seekable) return;
    const hostNow = t + this.root.offset; // the clock difference is measured by the first window
    const expected = r.t + (playing ? ((hostNow - r.h) / 1000) * r.rate : 0);
    const mine = (num(s.time) || 0) + (!s.paused && pw.stateAt ? ((t - pw.stateAt) / 1000) * (s.rate || 1) : 0);
    const gap = mine - expected; // > 0: ahead of the host
    if (Math.abs(gap) > SEEK_GAP || (!playing && Math.abs(gap) > PAUSED_GAP)) {
      this.stopNudge(r.rate);
      // Seeking takes a moment; land a little ahead when playing.
      pw.player('seek', expected + (playing ? 0.25 : 0), { fromParty: true });
    } else if (playing && (Math.abs(gap) > NUDGE_START || (this.nudging && Math.abs(gap) > NUDGE_STOP))) {
      // Catch up smoothly: a little faster (or slower), more so the further off.
      const change = Math.min(Math.max(Math.abs(gap) * NUDGE_GAIN, NUDGE_MIN), NUDGE_MAX);
      const rate = Number((r.rate * (gap > 0 ? 1 - change : 1 + change)).toFixed(3));
      if (!this.nudging) this.nudgeSince = t;
      this.nudging = true;
      if (t - this.nudgeSince > 25000) {
        // Not getting there (a site ignoring the speed, say): jump instead.
        this.stopNudge(r.rate);
        pw.player('seek', expected + 0.25, { fromParty: true });
      } else if (Math.abs((s.rate || 1) - rate) > 0.005) pw.player('setRate', rate, { fromParty: true, transient: true });
    } else if (this.nudging) {
      this.stopNudge(r.rate);
    }
  }

  stopNudge(rate) {
    if (!this.nudging) return;
    this.nudging = false;
    this.pw.player('setRate', rate, { fromParty: true });
  }

  ping() {
    this.send(this.hostId, { type: 'ping', c: now() });
  }

  /** PlayerWindow.onAgentState tells the party about every player update. */
  onState() {
    if (this.closed) return;
    this.trackMovement();
    this.retryIfBroken();
    if (this.isHost) {
      const s = this.pw.state || {};
      // A jump the host made by itself (a seek through the page, a new position after loading).
      const jumped = this.lastT !== undefined && Math.abs((s.time || 0) - this.lastT) > 3 && !s.paused;
      this.lastT = s.time || 0;
      this.evaluateWaiting();
      this.broadcastState(jumped);
    } else {
      this.reconcile(false);
    }
  }

  // ---- your name -------------------------------------------------------------------------

  /** Change the name the others see (double-click it in the party panel). */
  /** Change the name and/or colour the others see (double-click your name in the party panel). */
  rename(name, color) {
    if (this.parent) return void this.parent.rename(name, color);
    const clean = clampText(name, 24) || this.name;
    const col = cleanColor(color) || this.color;
    if (clean === this.name && col === this.color) return;
    if (!this.isHost) {
      this.send(this.hostId, { type: 'rename', name: clean, color: col }); // the host answers 'renamed'
      return;
    }
    const unique = clean === this.name ? clean : this.uniqueName(clean, null);
    const old = this.name;
    this.name = unique;
    this.color = col;
    saveName(unique);
    saveColor(col);
    this.renameInChat(old, unique);
    this.refreshMembers();
    if (old !== unique) this.noteAll(`${old} is now ${unique}`);
  }

  // ---- mouse pointers ----------------------------------------------------------------------

  /** My mouse over the video (x/y fractions of the picture), or gone (left the picture). */
  cursor(msg) {
    const c = cleanCursor(msg);
    if (!c || !this.connected) return;
    if (this.isHost) this.relayCursor({ ...c, by: this.myId }, null);
    else this.send(this.hostId, { type: 'cursor', ...c });
  }

  /** Host: pass a pointer on to everyone but its owner. */
  relayCursor(c, from) {
    if (from) this.pw.toOverlay('party-cursor', c);
    this.send('*', { type: 'cursor', ...c }, from || undefined);
  }

  /** Host: `wanted`, or "wanted 2" etc. if someone else already has it. `member` = who asks (null: the host). */
  uniqueName(wanted, member) {
    const base = clampText(wanted, 24);
    if (!base) return null;
    const taken = new Set([...(member ? [this.name] : []), ...[...this.members.values()].filter((m) => m !== member).map((m) => m.name)]);
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${clampText(wanted, 21)} ${i}`;
    return name;
  }

  /** Earlier messages follow the new name (so your own stay marked as yours). */
  renameInChat(old, name) {
    for (const m of this.chat) if (m.from === old) m.from = name;
  }

  // ---- chat and reactions --------------------------------------------------------------

  say(text) {
    if (this.parent) return void this.parent.say(text);
    const clean = clampChat(text);
    if (!clean) return;
    if (this.isHost) this.postChat(this.name, clean);
    else this.send(this.hostId, { type: 'chat', text: clean });
  }

  react(emoji) {
    if (this.parent) return void this.parent.react(emoji);
    if (!isEmoji(emoji)) return;
    rememberEmoji(emoji);
    this.push(); // the panel's quick row follows what you use most
    if (this.isHost) this.postReaction(this.name, emoji);
    else this.send(this.hostId, { type: 'react', emoji });
  }

  postChat(from, text) {
    const m = { from, text, ts: now() };
    this.addChat(m);
    this.send('*', { type: 'chat', ...m });
  }

  postReaction(from, emoji) {
    this.pw.toOverlay('party-react', { emoji, from });
    this.send('*', { type: 'react', emoji, from });
  }

  addChat(m) {
    this.chat.push(m);
    if (this.chat.length > 50) this.chat.shift();
    this.pw.toOverlay('party-chat', { ...m, me: m.from === this.name });
  }

  // ---- drawing on the video ---------------------------------------------------------------

  /** The local user drew (overlay -> commands.js 'draw'). */
  draw(msg) {
    const d = cleanDraw(msg);
    if (!d) return;
    if (this.isHost) this.hostDraw('h', d, null, true);
    else this.send(this.hostId, { type: 'draw', ...d });
  }

  /** Host: a short tag per member, so everyone's stroke ids stay apart. */
  tagFor(peer) {
    if (!this.shortIds.has(peer)) this.shortIds.set(peer, `g${this.shortIds.size + 1}`);
    return this.shortIds.get(peer);
  }

  /** Host: keep and pass on a drawing message. `fromMe` = the host's own (already on screen). */
  hostDraw(tag, msg, from, fromMe = false) {
    const d = cleanDraw(msg);
    if (!d) return;
    let out = d;
    if (d.op === 'clear') this.strokes.clear();
    else {
      const id = `${tag}:${d.id}`.slice(0, 40);
      out = { ...d, id };
      if (d.op === 'del') this.strokes.delete(id);
      else if (d.f) {
        // a fading line: passed on, not kept (it is gone in a few seconds anyway)
      } else {
        const s = this.strokes.get(id);
        if (s && d.r) s.p = [...d.p];
        else if (s) {
          if (s.p.length < DRAW_STROKE_POINTS * 2) s.p.push(...d.p.slice(0, DRAW_STROKE_POINTS * 2 - s.p.length));
        }
        else this.strokes.set(id, { id, c: d.c, s: d.s, t: d.t, p: [...d.p] });
        this.trimStrokes();
      }
    }
    // Whoever drew it already has it on screen; everyone else gets it, with who drew it (each
    // person can hide someone's drawings in the panel).
    if (out.op !== 'clear') out = { ...out, by: from || this.myId };
    if (out.op === 'seg' && this.strokes.has(out.id)) this.strokes.get(out.id).by = out.by;
    if (!fromMe) this.pw.toOverlay('party-draw', out);
    this.send('*', { type: 'draw', ...out }, from || undefined);
  }

  trimStrokes() {
    let points = 0;
    for (const s of this.strokes.values()) points += s.p.length / 2;
    for (const [id, s] of this.strokes) {
      if (this.strokes.size <= DRAW_MAX_STROKES && points <= DRAW_MAX_POINTS) break;
      points -= s.p.length / 2;
      this.strokes.delete(id);
    }
  }

  // ---- shared queue ---------------------------------------------------------------------

  queueItems() {
    return this.pw.queue.map((q) => ({ link: q.source.url, title: q.title, thumb: q.thumb }));
  }

  /** Host: the queue changed; everyone gets the new list. */
  queueChanged() {
    if (this.isHost && this.connected) this.send('*', { type: 'queue', items: this.queueItems() });
  }

  /** Guest: the host's queue, shown as this window's own. */
  setQueue(items) {
    if (!Array.isArray(items)) return;
    this.pw.queue = items
      .slice(0, 100)
      .map((it) => {
        const source = providers.parse(String((it && it.link) || ''), { remote: true });
        if (!source) return null;
        const thumb = typeof it.thumb === 'string' && /^https:\/\/i\.ytimg\.com\//.test(it.thumb) ? it.thumb : null;
        return { source, title: clampText(it.title, 200) || 'Video', thumb };
      })
      .filter(Boolean);
    this.pw.sendQueue();
  }

  /** Guest -> host: a queue change made in a guest's window. Host: carry it out. */
  queueOp(msg) {
    if (!this.isHost) return this.send(this.hostId, { type: 'queue-op', op: msg.op, link: msg.link, index: msg.index });
    const index = Number.isInteger(msg.index) ? msg.index : -1;
    if (msg.op === 'add') {
      const source = providers.parse(String(msg.link || ''), { remote: true });
      if (source) this.pw.enqueue(source, { fromParty: true });
    } else if (msg.op === 'next') this.pw.playNext(0);
    else if (msg.op === 'play') this.pw.playNext(index);
    else if (msg.op === 'remove') this.pw.dequeue(index);
    else if (msg.op === 'clear') this.pw.clearQueue();
    return undefined;
  }

  // ---- the overlay ------------------------------------------------------------------------

  setNote(text) {
    if (!text) return;
    this.note = { text, at: now() };
    this.push();
  }

  toast(text) {
    this.pw.toOverlay('toast', { kind: 'info', text });
  }

  view() {
    const waiting = this.isHost ? this.waiting : (this.remote && this.remote.waiting) || [];
    return {
      active: !this.closed,
      connecting: !this.connected,
      host: this.isHost,
      invite: this.invite(),
      name: this.name,
      panel: !!this.parent, // a further window of the party (the party panel is the first window's)
      panels: this.root.kids.size + 1,
      members: this.root.memberList.map((m) => ({ id: m.id, name: m.name, color: m.color || NAME_COLORS[0], host: m.host, me: m.id ? m.id === this.myId : m.name === this.name, stuck: m.stuck })),
      color: this.color,
      colors: NAME_COLORS,
      waitingFor: waiting.filter((n) => n !== this.name),
      waitingForMe: waiting.includes(this.name),
      note: this.note && now() - this.note.at < 6000 ? this.note.text : null,
      chat: this.chat.map((m) => ({ ...m, me: m.from === this.name })),
      reactions: favouriteEmoji(),
      recentEmoji: ((config.get().party || {}).recentEmoji || []).map((r) => r && r.e).filter(isEmoji).slice(0, 24),
    };
  }

  push() {
    for (const k of this.kids.values()) {
      // what a further panel shares with the first window
      k.name = this.name;
      k.color = this.color;
      k.myId = this.myId;
      if (k.isHost) k.connected = this.connected;
      k.push();
    }
    this.pw.toOverlay('party', this.view());
  }

  // ---- ending ---------------------------------------------------------------------------

  /** Leave (guest) or end the party for everyone (host). */
  leave() {
    if (this.closed) return;
    if (this.parent) {
      // A further panel: this window leaves, and the panel goes for everyone (the party is the
      // same set of windows on every PC). A guest tells the host, who takes it out.
      const root = this.parent;
      if (!this.isHost) {
        root.declined.add(this.ch); // until the host's new list arrives without it
        this.send(this.hostId, { type: 'gone' });
      }
      this.end('This window is no longer in the watch party.');
      if (this.isHost) {
        root.sendPanels();
        root.noteAll(`${root.name} removed a window`);
      } else root.push();
      return;
    }
    if (process.env.PANE_PROBE) console.log('[party] leave', new Error().stack.split(String.fromCharCode(10)).slice(2, 6).join(' | '));
    if (this.isHost) this.send('*', { type: 'bye', text: `${this.name} ended the watch party.` });
    setTimeout(() => this.end(this.isHost ? 'Watch party ended.' : 'You left the watch party.'), 150);
  }

  end(text) {
    if (this.closed) return;
    if (process.env.PANE_PROBE) console.log('[party] end:', text, new Error().stack.split(String.fromCharCode(10)).slice(2, 6).join(' | '));
    this.closed = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.nudging) this.stopNudge(this.remote ? this.remote.rate : 1);
    for (const k of [...this.kids.values()]) k.end(text ? 'The watch party ended.' : null);
    if (this.parent) this.parent.kids.delete(this.ch);
    else {
      this.cmd({ op: 'close' });
      setTimeout(() => {
        try {
          if (this.net && !this.net.isDestroyed()) this.net.destroy();
        } catch {}
      }, 500);
    }
    parties.delete(this);
    if (this.pw.party === this) this.pw.party = null;
    if (!this.pw.destroyed) {
      this.pw.toOverlay('party', { active: false });
      this.pw.toOverlay('party-draw', { op: 'clear' });
      this.pw.dropSide();
      if (text) this.toast(text);
    }
  }
}

/** Where a panel's window sits (party.js layoutOf), from anywhere -> { x, y, w, h } or null. */
function cleanRect(it) {
  if (!it || typeof it !== 'object') return null;
  const [x, y, w, h] = [num(it.x), num(it.y), num(it.w), num(it.h)];
  if (!(x !== null && y !== null && w !== null && h !== null && Math.abs(x) <= 20 && Math.abs(y) <= 20 && w >= 0.05 && w <= 10 && h >= 0.03 && h <= 10)) return null;
  const out = { x, y, w, h };
  // 0.6.15: the side edges with the party panel counted apart (layoutOf)
  const [l, r, sl, sr, a] = [num(it.l), num(it.r), num(it.sl), num(it.sr), num(it.a)];
  if (l !== null && r !== null && sl !== null && sr !== null && a !== null && Math.abs(l) <= 20 && Math.abs(r) <= 30 && sl >= 0 && sl <= 1 && sr >= 0 && sr <= 1 && a >= 0.2 && a <= 6 && r + sr > l + sl) out.e = { l, r, sl, sr, a };
  return out;
}

/** Keep the name colour in settings, so it is the same next time. */
function saveColor(color) {
  const p = config.get().party || {};
  if (p.color !== color) config.set('party', { ...p, color });
}

/** A pointer from anywhere -> { x, y } (fractions of the picture) or { gone: true }, or null. */
function cleanCursor(m) {
  if (!m || typeof m !== 'object') return null;
  if (m.gone) return { gone: true };
  const x = num(m.x);
  const y = num(m.y);
  if (x === null || y === null || x < -0.05 || x > 1.05 || y < -0.05 || y > 1.05) return null;
  return { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
}

/** Keep the party name in settings, so it is the default next time. */
function saveName(name) {
  const p = config.get().party || {};
  if (p.name !== name) config.set('party', { ...p, name });
}

/** Count an emoji the user sent (the panel's quick row shows the most used, latest first). */
function rememberEmoji(emoji) {
  const p = config.get().party || {};
  const list = Array.isArray(p.recentEmoji) ? p.recentEmoji.filter((r) => r && isEmoji(r.e)) : [];
  const found = list.find((r) => r.e === emoji);
  const entry = found || { e: emoji, n: 0 };
  entry.n = Math.min(9999, (Number(entry.n) || 0) + 1);
  entry.at = Date.now();
  const next = [entry, ...list.filter((r) => r !== found)].slice(0, 30);
  config.set('party', { ...p, recentEmoji: next });
}

/** The quick reaction row: the six most used of the recent ones (ties: the latest), topped up with the defaults. */
function favouriteEmoji() {
  const p = config.get().party || {};
  const list = Array.isArray(p.recentEmoji) ? p.recentEmoji.filter((r) => r && isEmoji(r.e)) : [];
  const top = [...list].sort((a, b) => (b.n || 0) - (a.n || 0) || (b.at || 0) - (a.at || 0)).slice(0, 6).map((r) => r.e);
  for (const e of REACTIONS) if (top.length < 6 && !top.includes(e)) top.push(e);
  return top;
}

function cleanChat(m) {
  if (!m || typeof m !== 'object') return null;
  const text = clampChat(m.text);
  if (!text) return null;
  return { from: clampText(m.from, 24) || '?', text, ts: num(m.ts) || now() };
}

function cleanState(m) {
  return {
    link: typeof m.link === 'string' ? m.link.slice(0, 2048) : null,
    key: typeof m.key === 'string' ? m.key.slice(0, 2100) : null,
    playing: !!m.playing,
    waiting: Array.isArray(m.waiting) ? m.waiting.slice(0, 16).map((n) => clampText(n, 24)) : [],
    t: num(m.t) || 0,
    h: num(m.h) || now(),
    rate: Math.min(Math.max(num(m.rate) || 1, 0.25), 3),
    live: !!m.live,
    ended: !!m.ended,
  };
}

module.exports = { Party, parseInvite, savedName, REACTIONS, INVITE_PREFIX, isEmoji, rememberEmoji };
