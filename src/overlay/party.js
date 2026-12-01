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

  function chatLine(m) {
    const line = el('div', `pc-msg${m.me ? ' me' : ''}`);
    line.append(el('span', 'pc-from', m.from), el('span', 'pc-text', m.text));
    return line;
  }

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
    f.append(el('span', 'pf-emoji', emoji), el('span', 'pf-from', from));
    f.style.left = `${55 + Math.random() * 35}%`;
    floats.append(f);
    setTimeout(() => f.remove(), 2600);
  }

  // ---- state --------------------------------------------------------------------------------

  function set(next) {
    const was = state.active;
    state = next && next.active ? next : { active: false };
    ctx.party = state;
    if (!state.active && was) bubbles.replaceChildren();
    const waiting = state.active && state.waitingFor && state.waitingFor.length ? state.waitingFor : null;
    document.body.classList.toggle('party-waiting', !!waiting);
    $('#party-wait').textContent = waiting ? `Waiting for ${waiting.join(', ')}…` : '';
    onChange();
  }

  return {
    set,
    onChat,
    onReact,
    openBox,
    toggleChat,
    isChatOpen: panelOpen,
    get: () => state,
  };
}
