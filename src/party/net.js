// The watch party's network side (runs in net.html, a hidden page). One instance per party.
//
// Shape: a star. The host's Pane opens a PeerJS peer under a random id; that id is the
// invite code. Guests open their own peer and connect to the host. Every message goes to
// or through the host. PeerJS's free public server (0.peerjs.com) only introduces the two
// sides; after that the connection is direct between the PCs (WebRTC).
//
//   main -> here   window.partyNet.onCommand({ op: 'host' | 'join' | 'send' | 'kick' | 'close', ... })
//   here -> main   window.partyNet.emit({ ev: 'open' | 'peer-joined' | 'peer-left' | 'message' | 'error' | 'closed', ... })
(() => {
  const net = window.partyNet;
  let peer = null;
  const links = new Map(); // remote peer id -> DataConnection
  let hostLink = null; // guests: the connection to the host

  const emit = (ev, data = {}) => net.emit({ ev, ...data });

  function watch(conn) {
    conn.on('open', () => {
      links.set(conn.peer, conn);
      emit('peer-joined', { peer: conn.peer });
    });
    conn.on('data', (msg) => emit('message', { peer: conn.peer, msg }));
    const gone = () => {
      if (!links.has(conn.peer)) return;
      links.delete(conn.peer);
      emit('peer-left', { peer: conn.peer });
    };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  function start(id) {
    // reliable, JSON: messages are small and must arrive in order
    peer = id ? new Peer(id, { debug: 0 }) : new Peer({ debug: 0 });
    peer.on('error', (err) => emit('error', { kind: err && err.type, text: String((err && err.message) || err) }));
    peer.on('disconnected', () => {
      // Lost the introduction server only; open connections keep working. Try to get it back.
      try {
        if (peer && !peer.destroyed) peer.reconnect();
      } catch {}
    });
    peer.on('close', () => emit('closed'));
  }

  net.onCommand((cmd) => {
    if (!cmd || typeof cmd !== 'object') return;
    if (cmd.op === 'host') {
      start(cmd.id);
      peer.on('open', (id) => emit('open', { id }));
      peer.on('connection', (conn) => watch(conn));
    } else if (cmd.op === 'join') {
      start(null);
      peer.on('open', (id) => {
        emit('open', { id });
        hostLink = peer.connect(cmd.host, { reliable: true, serialization: 'json' });
        watch(hostLink);
        // No answer from the host within a while: the code is wrong or the party is over.
        setTimeout(() => {
          if (!links.has(cmd.host)) emit('error', { kind: 'no-host', text: 'No watch party found for that invite.' });
        }, 15000);
      });
    } else if (cmd.op === 'send') {
      const targets = cmd.to === '*' ? [...links.values()] : [links.get(cmd.to)].filter(Boolean);
      for (const conn of targets) {
        if (cmd.except && conn.peer === cmd.except) continue;
        try {
          conn.send(cmd.msg);
        } catch {}
      }
    } else if (cmd.op === 'kick') {
      const conn = links.get(cmd.peer);
      if (conn) conn.close();
    } else if (cmd.op === 'close') {
      try {
        for (const conn of links.values()) conn.close();
        if (peer) peer.destroy();
      } catch {}
      emit('closed');
    }
  });

  emit('ready');
})();
