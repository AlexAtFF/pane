// The friends list's network side (runs in friends.html, a hidden page; one for the whole app).
// It keeps a PeerJS peer open under this Pane's friend id so friends can reach it, connects to
// friends, and passes messages to and from src/main/friends.js, which does all the deciding.
//
//   main -> here   window.friendsNet.onCommand({ op: 'start' | 'dial' | 'send' | 'drop' | 'close', ... })
//   here -> main   window.friendsNet.emit({ ev: 'ready' | 'open' | 'up' | 'down' | 'message' | 'error' | 'closed', ... })
(() => {
  const net = window.friendsNet;
  let peer = null;
  const links = new Map(); // remote peer id -> the newest open DataConnection
  const dialing = new Map(); // remote peer id -> when we last reached for it

  const emit = (ev, data = {}) => net.emit({ ev, ...data });

  function watch(conn) {
    conn.on('open', () => {
      links.set(conn.peer, conn);
      dialing.delete(conn.peer);
      emit('up', { peer: conn.peer });
    });
    conn.on('data', (msg) => emit('message', { peer: conn.peer, msg }));
    const gone = () => {
      // both sides may have reached for each other at once: only the newest connection counts
      if (links.get(conn.peer) !== conn) return;
      links.delete(conn.peer);
      emit('down', { peer: conn.peer });
    };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  function start(id) {
    try {
      if (peer && !peer.destroyed) peer.destroy();
    } catch {}
    links.clear();
    dialing.clear();
    const mine = new Peer(id, { debug: 0 });
    peer = mine;
    mine.on('open', () => mine === peer && emit('open', { id }));
    mine.on('connection', (conn) => mine === peer && watch(conn));
    mine.on('error', (err) => {
      if (mine !== peer) return;
      const text = String((err && err.message) || err);
      const m = /peer (pane-fr-[0-9a-f]{16})/.exec(text);
      if (m) dialing.delete(m[1]);
      emit('error', { kind: err && err.type, text, peer: m ? m[1] : '' });
    });
    mine.on('disconnected', () => {
      // Lost the introduction service only; open connections keep working. Try to get it back.
      setTimeout(() => {
        try {
          if (mine === peer && !mine.destroyed && mine.disconnected) mine.reconnect();
        } catch {}
      }, 5000);
    });
  }

  net.onCommand((cmd) => {
    if (!cmd || typeof cmd !== 'object') return;
    if (cmd.op === 'start') start(cmd.id);
    else if (cmd.op === 'dial') {
      if (!peer || peer.destroyed || peer.disconnected || links.has(cmd.peer)) return;
      if (Date.now() - (dialing.get(cmd.peer) || 0) < 15000) return;
      dialing.set(cmd.peer, Date.now());
      try {
        watch(peer.connect(cmd.peer, { reliable: true, serialization: 'json' }));
      } catch {}
    } else if (cmd.op === 'send') {
      const conn = links.get(cmd.to);
      try {
        if (conn) conn.send(cmd.msg);
      } catch {}
    } else if (cmd.op === 'drop') {
      const conn = links.get(cmd.peer);
      try {
        if (conn) conn.close();
      } catch {}
    } else if (cmd.op === 'close') {
      try {
        for (const conn of links.values()) conn.close();
        if (peer) peer.destroy();
      } catch {}
      peer = null;
      emit('closed');
    }
  });

  emit('ready');
})();
