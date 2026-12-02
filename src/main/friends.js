'use strict';
// Friends: people you can invite to a watch party with one click, instead of sending a link.
//
// HOW IT WORKS
//   - Every Pane has a friend code: a random id made the first time the Friends box is opened
//     (`pane://friend/<16 hex>`). Nothing here runs, and nothing is connected, until then.
//   - From then on, while Pane is open, a hidden page (src/party/friends.html) keeps a PeerJS
//     peer open under that id (`pane-fr-<code>`), the same free public service the watch party
//     uses to introduce two Panes. That is what lets a friend reach this Pane.
//   - Adding: you paste a friend's code; your Pane connects to theirs and sends a request
//     ('req'); they see it in their Friends box and accept ('ok') or decline ('no'). Only one of
//     you has to paste a code. If both paste each other's, that counts as both saying yes.
//     A request to someone who is offline is kept and sent when they come online.
//   - Friends' Panes connect to each other directly whenever both are open: that connection is
//     what "online" means, and invites travel over it ('invite' carries a pane://party/ link).
//   - PROOF. The introduction service gives an id to whoever asks for it first, so an id alone
//     proves nothing. Becoming friends makes a shared secret (half from each side, sent over the
//     encrypted connection). Each time two friends connect, each sends a random number ('hi')
//     and the other answers with an HMAC of it under the secret ('auth'). A friend is only
//     "online", and an invite is only shown, after that checks out.
//   - Everything from other PCs is validated here and shown with textContent; an invite is only
//     ever joined through party.parseInvite. Names <= 24 characters; at most 100 friends, 20
//     waiting requests.
//
// DATA: friends.json in the data folder (store.js; `version` + migrate()):
//   { version, on, id, friends: [{ id, name, color, key, tell, added }],
//     sent: [{ id, k, at }], requests: [{ id, name, color, k, at }] }
//   `tell` = my half of the secret, kept until the friend has proved they got it.
//
//   main -> page   'pane:friends-cmd'  { op: 'start' | 'dial' | 'send' | 'drop' | 'close', ... }
//   page -> main   'pane:friends-net'  { ev: 'ready' | 'open' | 'up' | 'down' | 'message' | 'error', ... }

const { BrowserWindow, ipcMain } = require('electron');
const crypto = require('crypto');
const path = require('path');
const store = require('./store');
const config = require('./config');
const party = require('./party');

const FILE = 'friends.json';
const VERSION = 1;
const PREFIX = 'pane-fr-';
const LINK = 'pane://friend/';
const MAX_FRIENDS = 100;
const MAX_REQUESTS = 20;
const REDIAL_MS = 40000;
const QUIET = !!process.env.PANE_PROBE;

const isId = (v) => typeof v === 'string' && /^pane-fr-[0-9a-f]{16}$/.test(v);
const isHex = (v, n) => typeof v === 'string' && v.length === n && /^[0-9a-f]+$/.test(v);
const cleanName = (v) => String(typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 24);
const cleanColor = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);
const rand = (bytes) => crypto.randomBytes(bytes).toString('hex');
const mac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');

let manager = null;
let data = null;
let net = null; // the hidden page
let open = false; // my peer is up on the introduction service
let wired = false;
let timer = null;
const links = new Map(); // peer id -> { nonce, authed, at }
const invites = new Map(); // invite link -> { from, at } (invites received, for a while)
let lastInviteSent = 0;

// ---- data ---------------------------------------------------------------------------------

function migrate(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  // (version 1 is the first; later versions convert here and never drop unknown fields)
  const out = { ...d, version: VERSION, on: !!d.on, id: isId(d.id) ? d.id : null };
  out.friends = (Array.isArray(d.friends) ? d.friends : []).filter((f) => f && isId(f.id) && isHex(f.key, 64));
  out.sent = (Array.isArray(d.sent) ? d.sent : []).filter((s) => s && isId(s.id) && isHex(s.k, 32));
  out.requests = (Array.isArray(d.requests) ? d.requests : []).filter((r) => r && isId(r.id) && isHex(r.k, 32));
  return out;
}

function load() {
  if (!data) data = migrate(store.readJson(FILE, null));
  return data;
}

const save = () => store.writeJson(FILE, data);
const friend = (id) => data.friends.find((f) => f.id === id) || null;
const myName = () => party.savedName() || '';
const myColor = () => cleanColor((config.get().party || {}).color);
const codeOf = (id) => (id ? `${LINK}${id.slice(PREFIX.length)}` : '');

/** "pane://friend/<code>", "pane-fr-<code>" or the bare code -> peer id, or null. */
function parseCode(text) {
  const m = /^(?:pane:\/\/friend\/|pane-fr-)?([0-9a-f]{16})\/?$/i.exec(String(text || '').trim());
  return m ? `${PREFIX}${m[1].toLowerCase()}` : null;
}

/** What the Friends box shows. */
function view() {
  load();
  return {
    on: data.on,
    code: codeOf(data.id),
    name: myName(),
    connected: open,
    friends: data.friends
      .map((f) => ({ id: f.id, name: f.name || 'Friend', color: f.color || null, online: !!(links.get(f.id) && links.get(f.id).authed) }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
    sent: data.sent.map((s) => ({ id: s.id, code: s.id.slice(PREFIX.length) })),
    requests: data.requests.map((r) => ({ id: r.id, name: r.name || 'Someone', color: r.color || null })),
  };
}

function changed(write) {
  if (write) save();
  if (manager) manager.broadcast('friends', view());
}

function toast(t) {
  const pw = manager && manager.activeWindow();
  if (pw) pw.toOverlay('toast', t);
}

// ---- the hidden page ----------------------------------------------------------------------

function cmd(c) {
  if (net && !net.isDestroyed()) net.webContents.send('pane:friends-cmd', c);
}

const send = (to, msg) => cmd({ op: 'send', to, msg });

function startNet() {
  if (net && !net.isDestroyed()) return;
  if (!wired) {
    wired = true;
    ipcMain.on('pane:friends-net', (event, ev) => {
      if (net && !net.isDestroyed() && event.sender.id === net.webContents.id) onNet(ev);
    });
  }
  net = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'party', 'friends-preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  net.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  net.webContents.on('will-navigate', (e) => e.preventDefault());
  net.loadFile(path.join(__dirname, '..', 'party', 'friends.html'));
  if (!timer) timer = setInterval(dialAll, REDIAL_MS);
}

/** Reach for everyone we should be connected to and aren't. */
function dialAll() {
  if (!open) return;
  for (const id of [...data.friends.map((f) => f.id), ...data.sent.map((s) => s.id)]) if (!links.has(id)) cmd({ op: 'dial', peer: id });
  const old = Date.now() - 30 * 60 * 1000;
  for (const [k, v] of invites) if (v.at < old) invites.delete(k);
}

function onNet(ev) {
  if (!ev || typeof ev !== 'object') return;
  const peer = typeof ev.peer === 'string' ? ev.peer : '';
  switch (ev.ev) {
    case 'ready':
      cmd({ op: 'start', id: data.id });
      break;
    case 'open':
      open = true;
      dialAll();
      changed(false);
      break;
    case 'up':
      if (isId(peer)) onUp(peer);
      else cmd({ op: 'drop', peer });
      break;
    case 'down':
      if (links.delete(peer)) changed(false);
      break;
    case 'message':
      if (isId(peer) && links.has(peer)) onMessage(peer, ev.msg);
      break;
    case 'error':
      if (ev.kind === 'unavailable-id' || ev.kind === 'network' || ev.kind === 'server-error' || ev.kind === 'socket-error' || ev.kind === 'socket-closed') {
        // The service is out of reach, or still holds my id from a moment ago: try again shortly.
        if (ev.kind === 'unavailable-id') open = false;
        setTimeout(() => !open && cmd({ op: 'start', id: data.id }), 20000);
        changed(false);
      }
      break;
    case 'closed':
      open = false;
      links.clear();
      changed(false);
      break;
    default:
  }
}

/** A connection with `peer` is open (either side may have made it). */
function onUp(peer) {
  const link = { nonce: rand(16), authed: false, at: Date.now() };
  links.set(peer, link);
  const f = friend(peer);
  const s = data.sent.find((x) => x.id === peer);
  if (f) {
    if (f.tell) send(peer, { t: 'ok', k: f.tell, name: myName(), color: myColor() });
    send(peer, { t: 'hi', n: link.nonce });
  } else if (s) send(peer, { t: 'req', k: s.k, name: myName(), color: myColor() });
  else {
    // someone we don't know: they have a little while to ask to be friends
    setTimeout(() => {
      if (links.get(peer) === link && !friend(peer) && !data.requests.some((r) => r.id === peer)) cmd({ op: 'drop', peer });
    }, 20000);
  }
}

function makeFriend(id, name, color, key, tell) {
  data.friends = data.friends.filter((f) => f.id !== id);
  data.friends.push({ id, name: cleanName(name) || 'Friend', color: cleanColor(color), key, tell: tell || null, added: Date.now() });
  data.sent = data.sent.filter((s) => s.id !== id);
  data.requests = data.requests.filter((r) => r.id !== id);
}

function onMessage(peer, m) {
  if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
  const link = links.get(peer);
  const f = friend(peer);
  switch (m.t) {
    case 'req': {
      if (!isHex(m.k, 32)) return;
      const mine = data.sent.find((s) => s.id === peer);
      if (mine) {
        // We asked each other. The one with the smaller id answers; the other waits for that answer.
        if (data.id < peer) accept(peer, m.name, m.color, m.k);
        return;
      }
      if (f && link.authed) return; // already friends, and they proved it: nothing to ask
      const had = data.requests.some((r) => r.id === peer);
      if (!had && data.requests.length >= MAX_REQUESTS) return;
      data.requests = data.requests.filter((r) => r.id !== peer);
      data.requests.push({ id: peer, name: cleanName(m.name) || 'Someone', color: cleanColor(m.color), k: m.k, at: Date.now() });
      changed(true);
      if (!had) toast({ kind: 'notice', text: `${cleanName(m.name) || 'Someone'} wants to be friends`, buttons: [{ label: 'Open', primary: true, ui: 'friends' }] });
      break;
    }
    case 'ok': {
      const mine = data.sent.find((s) => s.id === peer);
      if (!mine || !isHex(m.k, 32)) return;
      makeFriend(peer, m.name, m.color, mine.k + m.k, null);
      changed(true);
      send(peer, { t: 'hi', n: link.nonce });
      toast({ kind: 'info', text: `${cleanName(m.name) || 'Your friend'} is now your friend` });
      break;
    }
    case 'no':
      if (data.sent.some((s) => s.id === peer)) {
        data.sent = data.sent.filter((s) => s.id !== peer);
        changed(true);
      }
      break;
    case 'hi':
      if (f && isHex(m.n, 32)) send(peer, { t: 'auth', mac: mac(f.key, `${m.n}|${data.id}`), name: myName(), color: myColor() });
      break;
    case 'auth': {
      if (!f || link.authed || typeof m.mac !== 'string') return;
      const want = mac(f.key, `${link.nonce}|${peer}`);
      if (m.mac.length !== want.length || !crypto.timingSafeEqual(Buffer.from(m.mac), Buffer.from(want))) return;
      link.authed = true;
      const name = cleanName(m.name);
      const color = cleanColor(m.color);
      const write = !!f.tell || (name && name !== f.name) || (color && color !== f.color);
      f.tell = null;
      if (name) f.name = name;
      if (color) f.color = color;
      changed(write);
      break;
    }
    case 'invite': {
      if (!f || !link.authed || typeof m.invite !== 'string') return;
      const invite = m.invite.trim().slice(0, 80);
      if (!/^pane:\/\/party\//i.test(invite) || !party.parseInvite(invite)) return;
      const t = Date.now();
      if (t - (link.lastInvite || 0) < 3000) return;
      link.lastInvite = t;
      invites.set(invite, { from: f.id, at: t });
      const pw = manager && manager.activeWindow();
      if (!pw) return;
      pw.toOverlay('toast', {
        kind: 'notice',
        ms: 45000,
        text: `${f.name} invited you to a watch party`,
        buttons: [
          { label: 'Join', primary: true, send: ['friends:join', { invite }] },
          { label: 'Not now', send: ['friends:decline', { invite }] },
        ],
      });
      if (!QUIET) {
        try {
          pw.win.flashFrame(true);
          setTimeout(() => !pw.destroyed && pw.win.flashFrame(false), 4000);
        } catch {}
      }
      break;
    }
    case 'busy':
      if (f && link.authed) toast({ kind: 'info', text: `${f.name} can't join right now` });
      break;
    case 'bye':
      if (f && link.authed) {
        data.friends = data.friends.filter((x) => x.id !== peer);
        cmd({ op: 'drop', peer });
        changed(true);
      }
      break;
    default:
  }
}

/** Say yes to `id`'s request: we are friends from now; they are told now, or when they next come online. */
function accept(id, name, color, theirK) {
  const k = rand(16);
  makeFriend(id, name, color, theirK + k, k);
  changed(true);
  const link = links.get(id);
  if (link) {
    send(id, { t: 'ok', k, name: myName(), color: myColor() });
    send(id, { t: 'hi', n: link.nonce });
  } else cmd({ op: 'dial', peer: id });
}

// ---- what the user does -------------------------------------------------------------------

/** The Friends box was opened: from now on this Pane can be reached by its friend code. */
function enable() {
  load();
  if (!data.id) data.id = `${PREFIX}${rand(8)}`;
  if (!data.on) {
    data.on = true;
    save();
  }
  startNet();
  return view();
}

/** Add a friend by their code. -> { ok, text } */
function add(input) {
  enable();
  const id = parseCode(input);
  if (!id) return { ok: false, text: "That isn't a friend code" };
  if (id === data.id) return { ok: false, text: "That's your own code" };
  if (friend(id)) return { ok: false, text: `${friend(id).name} is already your friend` };
  if (data.sent.some((s) => s.id === id)) return { ok: false, text: 'Already asked. Waiting for them to accept' };
  const asked = data.requests.find((r) => r.id === id);
  if (asked) {
    accept(id, asked.name, asked.color, asked.k);
    return { ok: true, text: `${asked.name} is now your friend` };
  }
  if (data.friends.length + data.sent.length >= MAX_FRIENDS) return { ok: false, text: 'Your friends list is full' };
  data.sent.push({ id, k: rand(16), at: Date.now() });
  changed(true);
  if (links.has(id)) onUp(id);
  else cmd({ op: 'dial', peer: id });
  return { ok: true, text: "Request sent. They'll see it in their Friends box" };
}

/** Answer a request waiting in the box. */
function answer(id, yes) {
  load();
  const r = data.requests.find((x) => x.id === id);
  if (!r) return;
  if (yes) return void accept(id, r.name, r.color, r.k);
  data.requests = data.requests.filter((x) => x.id !== id);
  changed(true);
  if (links.has(id)) {
    send(id, { t: 'no' });
    setTimeout(() => !friend(id) && cmd({ op: 'drop', peer: id }), 500);
  }
}

/** Take a friend off the list (they are told, if online), or take back a request. */
function remove(id) {
  load();
  const link = links.get(id);
  if (friend(id) && link && link.authed) send(id, { t: 'bye' });
  data.friends = data.friends.filter((f) => f.id !== id);
  data.sent = data.sent.filter((s) => s.id !== id);
  changed(true);
  setTimeout(() => !friend(id) && cmd({ op: 'drop', peer: id }), 500);
}

/** Invite a friend to the party `invite` (a pane://party/ link) points to. -> true if it was sent */
function invite(id, link) {
  load();
  const f = friend(id);
  const l = links.get(id);
  if (!f || !l || !l.authed) return false;
  send(id, { t: 'invite', invite: link });
  lastInviteSent = Date.now();
  return true;
}

/** An invite the user was shown and pressed Join / Not now on: its link if it really came from a friend. */
function takeInvite(link, joined) {
  const got = invites.get(String(link || ''));
  if (!got) return null;
  invites.delete(String(link));
  if (!joined && links.get(got.from) && links.get(got.from).authed) send(got.from, { t: 'busy' });
  return String(link);
}

function init(m) {
  manager = m;
  load();
  if (data.on && data.id) startNet();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  cmd({ op: 'close' });
}

module.exports = { init, stop, view, enable, add, answer, remove, invite, takeInvite, parseCode, FILE, test: { links, get lastInviteSent() { return lastInviteSent; } } };
