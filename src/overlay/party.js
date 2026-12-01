// Watch party UI over the video: the start/join box, chat bubbles, floating reactions and
// "Waiting for Sam". Who's here, the chat itself and the drawing tools are in the party panel
// that slides out beside the video (side.html / side.js, its own view).
// The party itself runs in the main process (src/main/party.js); this only shows it.
// Everything shown here came from other people's PCs: text goes in with textContent only.

import { $, el } from './util.js';

function button(label, className, onClick) {
  const b = el('button', className, label);
  b.type = 'button';
  b.tabIndex = -1;
  b.addEventListener('click', onClick);
  return b;
}

/**
 * @param {{pane: object, ctx: object, modal: object, onChange: Function}} deps
 */
export function createParty({ pane, ctx, modal, onChange }) {
  const bubbles = $('#party-bubbles');
  const floats = $('#party-floats');
  let state = { active: false };
  const panelOpen = () => !!(ctx.w && ctx.w.sideOpen);

  // ---- start / join box ----------------------------------------------------------------

  async function openBox(mode, invite) {
    const info = (await pane.ask('party:info')) || {};
    const nodes = [el('h2', '', mode === 'start' ? 'Start a watch party' : 'Join a watch party')];
    nodes.push(
      el(
        'p',
        '',
        mode === 'start'
          ? "Everyone in the party watches this window's video together: play, pause, skipping and speed are shared. You'll get an invite link to send."
          : 'Paste the invite link someone sent you. Your Pane will play what they are watching, in step with them.',
      ),
    );
    const nameField = el('input', 'party-input');
    nameField.type = 'text';
    nameField.maxLength = 24;
    nameField.placeholder = 'Your name';
    nameField.value = info.name || '';
    nameField.spellcheck = false;
    const nameLabel = el('label', 'party-label', 'Your name');
    nameLabel.append(nameField);
    nodes.push(nameLabel);
    let inviteField = null;
    if (mode === 'join') {
      inviteField = el('input', 'party-input');
      inviteField.type = 'text';
      inviteField.placeholder = 'pane://party/…';
      inviteField.value = invite || info.invite || '';
      inviteField.spellcheck = false;
      const inviteLabel = el('label', 'party-label', 'Invite link');
      inviteLabel.append(inviteField);
      nodes.push(inviteLabel);
    }
    const go = () => {
      const name = nameField.value.trim();
      if (!name) return nameField.focus();
      if (mode === 'start') pane.send('party:start', { name });
      else {
        const link = inviteField.value.trim();
        if (!link) return inviteField.focus();
        pane.send('party:join', { invite: link, name });
      }
      modal.close();
      return undefined;
    };
    for (const f of [nameField, inviteField].filter(Boolean)) {
      f.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          go();
        }
      });
    }
    const actions = el('div', 'panel-actions');
    actions.append(button(mode === 'start' ? 'Start party' : 'Join', 'pill-btn primary', go), button('Cancel', 'pill-btn', () => modal.close()));
    nodes.push(actions);
    nodes.push(el('p', 'fine', "Each person's Pane plays the video from the site itself; only the controls are shared. The Panes connect directly to each other, introduced by a free public service (PeerJS), so the people in a party can see each other's internet address."));
    modal.open('panel', nodes);
    requestAnimationFrame(() => (nameField.value && inviteField && !inviteField.value ? inviteField : nameField).focus());
  }

  // ---- the party panel (side.html) -------------------------------------------------------

  /** Open / close / toggle the panel beside the video. */
  function toggleChat(force) {
    pane.send('side:toggle', typeof force === 'boolean' ? { open: force } : {});
    if (force !== false) bubbles.replaceChildren();
  }

  /** Someone's name colour (from the member list), or null. */
  const colourOf = (name) => {
    const m = (state.members || []).find((x) => x.name === name);
    return m ? m.color : null;
  };

  function chatLine(m) {
    const line = el('div', `pc-msg${m.me ? ' me' : ''}`);
    const from = el('span', 'pc-from', m.from);
    const c = colourOf(m.from);
    if (c) from.style.color = c;
    line.append(from, el('span', 'pc-text', m.text));
    return line;
  }

  // ---- friends' mouse pointers over the video (only theirs who are ticked "See mouse") -------

  const pointers = new Map(); // member id -> { node, timer }
  let prefs = {};
  const pointerBox = $('#party-pointers');

  function dropPointer(id) {
    const p = pointers.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    p.node.remove();
    pointers.delete(id);
  }

  function onCursor(c) {
    if (!c || !c.by) return;
    if (c.gone || !(prefs[c.by] && prefs[c.by].cursor)) return dropPointer(c.by);
    const member = (state.members || []).find((m) => m.id === c.by);
    if (!member) return dropPointer(c.by);
    let p = pointers.get(c.by);
    if (!p) {
      const node = el('div', 'party-pointer');
      const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      arrow.setAttribute('viewBox', '0 0 16 20');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M1.5 1.5 L1.5 16.5 L5.6 12.6 L8.4 18.6 L11 17.4 L8.3 11.6 L14 11.6 Z');
      arrow.append(path);
      node.append(arrow, el('span', 'pp-name'));
      pointerBox.append(node);
      p = { node, timer: 0 };
      pointers.set(c.by, p);
    }
    p.node.style.setProperty('--c', member.color || '#9fd3ff');
    p.node.querySelector('.pp-name').textContent = member.name;
    p.node.style.transform = `translate(${c.x * window.innerWidth}px, ${c.y * window.innerHeight}px)`;
    p.node.classList.remove('idle');
    clearTimeout(p.timer);
    p.timer = setTimeout(() => p.node.classList.add('idle'), 4000); // still for a while: fade it
    return undefined;
  }

  function setPrefs(next) {
    prefs = next || {};
    for (const id of [...pointers.keys()]) if (!(prefs[id] && prefs[id].cursor)) dropPointer(id);
  }

  // My own pointer over the video goes to the party (~15x a second; 'gone' when it leaves).
  let lastSent = 0;
  let sendTimer = 0;
  let pending = null;
  const sendPointer = () => {
    sendTimer = 0;
    lastSent = Date.now();
    if (pending) pane.send('party:cursor', pending);
    pending = null;
  };
  document.addEventListener('pointermove', (e) => {
    if (!state.active || state.connecting) return;
    pending = { x: Math.round((e.clientX / window.innerWidth) * 10000) / 10000, y: Math.round((e.clientY / window.innerHeight) * 10000) / 10000 };
    if (!sendTimer) sendTimer = setTimeout(sendPointer, Math.max(0, 66 - (Date.now() - lastSent)));
  });
  document.documentElement.addEventListener('pointerleave', () => {
    if (!state.active) return;
    clearTimeout(sendTimer);
    sendTimer = 0;
    pending = null;
    pane.send('party:cursor', { gone: true });
  });

  /** A new message: the panel shows it; while the panel is closed it pops up as a bubble. */
  function onChat(m) {
    state.chat = [...(state.chat || []), m].slice(-50);
    if (panelOpen() || m.me) return;
    const b = chatLine(m);
    b.classList.add('bubble');
    bubbles.append(b);
    while (bubbles.children.length > 3) bubbles.firstChild.remove();
    setTimeout(() => b.classList.add('out'), 6000);
    setTimeout(() => b.remove(), 6600);
  }

  // ---- reactions ----------------------------------------------------------------------------

  function onReact({ emoji, from }) {
    const f = el('div', 'party-float');
    const who = el('span', 'pf-from', from);
    const c = colourOf(from);
    if (c) who.style.color = c;
    f.append(el('span', 'pf-emoji', emoji), who);
    f.style.left = `${55 + Math.random() * 35}%`;
    floats.append(f);
    setTimeout(() => f.remove(), 2600);
  }

  // ---- state --------------------------------------------------------------------------------

  function set(next) {
    const was = state.active;
    state = next && next.active ? next : { active: false };
    ctx.party = state;
    if (!state.active && was) {
      bubbles.replaceChildren();
      for (const id of [...pointers.keys()]) dropPointer(id);
    }
    // someone left: their pointer goes with them
    for (const id of [...pointers.keys()]) if (!(state.members || []).some((m) => m.id === id)) dropPointer(id);
    const waiting = state.active && state.waitingFor && state.waitingFor.length ? state.waitingFor : null;
    document.body.classList.toggle('party-waiting', !!waiting);
    $('#party-wait').textContent = waiting ? `Waiting for ${waiting.join(', ')}…` : '';
    onChange();
  }

  return {
    set,
    onChat,
    onReact,
    onCursor,
    setPrefs,
    openBox,
    toggleChat,
    isChatOpen: panelOpen,
    get: () => state,
  };
}
