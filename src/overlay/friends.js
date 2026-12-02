// The Friends box: your friend code, adding a friend by theirs, requests waiting for an answer,
// and the list of friends with who is online and an Invite button (invites them to this
// window's watch party, starting one first if there isn't one).
// The list itself, and everything to do with connections, is in src/main/friends.js; this only
// shows it. Names come from other people's PCs: they go in with textContent only.

import { el } from './util.js';

function button(label, className, onClick) {
  const b = el('button', className, label);
  b.type = 'button';
  b.tabIndex = -1;
  b.addEventListener('click', onClick);
  return b;
}

/**
 * @param {{pane: object, modal: {open: Function, close: Function, kind: Function}, toast: Function}} deps
 */
export function createFriends({ pane, modal, toast }) {
  let view = null;
  let draft = ''; // what is typed in the "add" field, kept across redraws
  let invited = new Map(); // friend id -> when Invite was last pressed

  function nameNode(name, color) {
    const n = el('span', 'fr-name', name);
    if (color) n.style.color = color;
    return n;
  }

  function build() {
    const v = view || {};
    const nodes = [el('h2', '', 'Friends')];
    nodes.push(el('p', '', 'Add a friend once, and from then on you can invite each other to a watch party with one click. No links to send.'));

    // ---- your name and your code ----
    const nameField = el('input', 'party-input');
    nameField.type = 'text';
    nameField.maxLength = 24;
    nameField.placeholder = 'Your name';
    nameField.value = v.name || '';
    nameField.spellcheck = false;
    const saveName = () => {
      const name = nameField.value.trim();
      if (name && name !== (view && view.name)) pane.send('friends:name', { name });
    };
    nameField.addEventListener('blur', saveName);
    nameField.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') nameField.blur();
    });
    const nameLabel = el('label', 'party-label', 'Your name');
    nameLabel.append(nameField);
    nodes.push(nameLabel);

    const codeRow = el('div', 'fr-row fr-code');
    const code = el('span', 'fr-code-text', v.code || '');
    codeRow.append(
      code,
      button('Copy', 'pill-btn primary', () => {
        pane.send('friends:copy');
        toast({ kind: 'info', text: 'Your friend code is copied. Send it to your friend.' });
      }),
    );
    const codeLabel = el('div', 'party-label', 'Your friend code (send this to a friend)');
    codeLabel.append(codeRow);
    nodes.push(codeLabel);

    // ---- add a friend ----
    const addField = el('input', 'party-input');
    addField.type = 'text';
    addField.placeholder = "Paste a friend's code";
    addField.value = draft;
    addField.spellcheck = false;
    addField.addEventListener('input', () => (draft = addField.value));
    const add = async () => {
      const text = addField.value.trim();
      if (!text) return addField.focus();
      const result = (await pane.ask('friends:add', { code: text })) || { ok: false, text: "Couldn't add that" };
      if (result.ok) draft = addField.value = '';
      toast({ kind: result.ok ? 'info' : 'error', text: result.text });
      return undefined;
    };
    addField.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        add();
      }
    });
    const addRow = el('div', 'fr-row');
    addRow.append(addField, button('Add', 'pill-btn', add));
    const addLabel = el('div', 'party-label', 'Add a friend');
    addLabel.append(addRow);
    nodes.push(addLabel);

    // ---- requests, friends, requests you sent ----
    const list = el('div', 'fr-list');
    for (const r of v.requests || []) {
      const item = el('div', 'fr-item');
      item.append(
        el('span', 'fr-dot ask'),
        nameNode(r.name, r.color),
        el('span', 'fr-note', 'wants to be friends'),
        button('Accept', 'pill-btn primary', () => pane.send('friends:answer', { id: r.id, yes: true })),
        button('Decline', 'pill-btn', () => pane.send('friends:answer', { id: r.id, yes: false })),
      );
      list.append(item);
    }
    for (const f of v.friends || []) {
      const item = el('div', 'fr-item');
      const recently = Date.now() - (invited.get(f.id) || 0) < 8000;
      const inv = button(recently ? 'Invited' : 'Invite', 'pill-btn primary', () => {
        invited.set(f.id, Date.now());
        pane.send('friends:invite', { id: f.id });
        modal.close();
      });
      inv.disabled = !f.online || recently;
      inv.title = f.online ? 'Invite to a watch party in this window' : 'Not online';
      const rm = button('Remove', 'pill-btn', () => {
        if (rm.dataset.sure) pane.send('friends:remove', { id: f.id });
        else {
          rm.dataset.sure = '1';
          rm.textContent = 'Sure?';
          setTimeout(() => {
            delete rm.dataset.sure;
            rm.textContent = 'Remove';
          }, 3000);
        }
      });
      item.append(el('span', `fr-dot${f.online ? ' on' : ''}`), nameNode(f.name, f.color), el('span', 'fr-note', f.online ? 'online' : 'offline'), inv, rm);
      list.append(item);
    }
    for (const s of v.sent || []) {
      const item = el('div', 'fr-item');
      item.append(el('span', 'fr-dot'), el('span', 'fr-name dim', s.code), el('span', 'fr-note', 'asked · waiting for them'), button('Cancel', 'pill-btn', () => pane.send('friends:remove', { id: s.id })));
      list.append(item);
    }
    if (!list.children.length) list.append(el('p', 'fine', 'No friends yet. Send your code to a friend, or paste theirs above: only one of you has to.'));
    nodes.push(list);

    const actions = el('div', 'panel-actions');
    actions.append(button('Done', 'pill-btn', () => modal.close()));
    nodes.push(actions);
    nodes.push(
      el(
        'p',
        'fine',
        "While Pane is open it stays reachable under your friend code through a free public service (PeerJS), and connects directly to your friends' Panes, so friends can see each other's internet address. Only people you accept can invite you.",
      ),
    );
    return nodes;
  }

  function draw(focusAdd) {
    const active = document.activeElement;
    const typingName = active && active.classList.contains('party-input') && active.placeholder === 'Your name';
    if (typingName) return; // don't pull the field from under the user; the next change redraws
    const hadAdd = active && active.placeholder === "Paste a friend's code";
    modal.open('panel friends', build());
    if (focusAdd || hadAdd) {
      const f = [...document.querySelectorAll('.sheet-card .party-input')].find((n) => n.placeholder === "Paste a friend's code");
      if (f) {
        f.focus();
        f.setSelectionRange(f.value.length, f.value.length);
      }
    }
  }

  return {
    /** Open the box (optionally with a friend's code already in the add field). */
    async open(code) {
      view = (await pane.ask('friends:open')) || {};
      if (code) draft = String(code);
      draw(!!code);
    },
    /** The list changed (someone came online, a request arrived…). */
    set(next) {
      view = next || {};
      if (modal.kind() === 'panel friends') draw(false);
    },
  };
}
