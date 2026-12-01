// The watch party panel beside the video (side.html). Everything shown here came from other
// people's PCs: text goes in with textContent only. Commands go to the same handlers as the
// overlay's (src/main/commands.js); the main process forwards 'party', 'party-chat',
// 'draw-tool' and 'win' here (SIDE_CHANNELS in player-window.js).

import { $, el } from './util.js';
import { icon } from './icons.js';
import { COLORS } from './draw.js';

let party = { active: false };
let tool = { on: false, color: 0 };
const list = $('.chat-list');
const say = $('#say');

function chatLine(m) {
  const line = el('div', `msg${m.me ? ' me' : ''}`);
  line.append(el('span', 'from', m.from), el('span', 'text', m.text));
  return line;
}

function nearBottom() {
  return list.scrollHeight - list.scrollTop - list.clientHeight < 40;
}

function renderChat() {
  const chat = party.chat || [];
  if (!chat.length) list.replaceChildren(el('p', 'empty', 'Messages you send here go to everyone in the party.'));
  else list.replaceChildren(...chat.map(chatLine));
  list.scrollTop = list.scrollHeight;
}

function renderMembers() {
  const box = $('.members');
  const members = party.members || [];
  $('.count').textContent = party.connecting ? 'connecting…' : String(members.length);
  box.replaceChildren(
    ...members.map((m) => {
      const row = el('div', 'member');
      row.append(el('span', `dot${m.stuck ? ' stuck' : ''}`), el('span', 'name', m.name));
      const tags = [m.me ? 'you' : '', m.host ? 'host' : '', m.stuck ? 'loading…' : ''].filter(Boolean).join(' · ');
      if (tags) row.append(el('span', 'tag', tags));
      return row;
    }),
  );
  if (party.waitingFor && party.waitingFor.length) box.append(el('div', 'waiting', `Waiting for ${party.waitingFor.join(', ')}…`));
}

function renderReacts() {
  const box = $('.reacts');
  if (box.childElementCount === (party.reactions || []).length) return;
  box.replaceChildren(
    ...(party.reactions || []).map((emoji) => {
      const b = el('button', 'react', emoji);
      b.type = 'button';
      b.tabIndex = -1;
      b.addEventListener('click', () => pane.send('party:react', { emoji }));
      return b;
    }),
  );
}

function renderTool() {
  $('#pen').classList.toggle('on', tool.on);
  document.body.style.setProperty('--pen', COLORS[tool.color] || COLORS[0]);
  for (const [i, s] of [...document.querySelectorAll('.swatch')].entries()) s.classList.toggle('on', i === tool.color);
}

function render() {
  renderMembers();
  renderReacts();
  $('#invite').replaceChildren(icon('copy'), el('span', '', 'Copy invite'));
  $('#leave').textContent = party.host ? 'End party' : 'Leave';
}

// ---- controls -------------------------------------------------------------------------

$('#close').append(icon('chevron'));
$('#close').addEventListener('click', () => pane.send('side:toggle', { open: false }));
$('#pen').append(icon('pen'));
$('#pen').addEventListener('click', () => pane.send('draw:tool', { on: !tool.on }));
$('#undo').append(icon('undo'));
$('#undo').addEventListener('click', () => pane.send('draw:undo'));
$('#clear').append(icon('trash'));
$('#clear').addEventListener('click', () => pane.send('draw', { op: 'clear' }));
const swatches = $('.swatches');
COLORS.forEach((color, i) => {
  const s = el('button', 'swatch');
  s.type = 'button';
  s.tabIndex = -1;
  s.title = 'Pen colour';
  s.style.setProperty('--c', color);
  s.addEventListener('click', () => pane.send('draw:tool', { on: true, color: i }));
  swatches.append(s);
});
$('#invite').addEventListener('click', () => pane.send('party:copy'));
$('#leave').addEventListener('click', () => pane.send('party:leave'));

say.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const text = say.value.trim();
    if (text) pane.send('party:chat', { text });
    say.value = '';
  } else if (e.key === 'Escape') {
    e.preventDefault();
    say.blur();
  }
});

// ---- from the main process ------------------------------------------------------------

pane.on('party', (view) => {
  const chatChanged = !party.chat || !view.chat || view.chat.length !== party.chat.length;
  party = view && view.active ? view : { active: false };
  render();
  if (chatChanged) renderChat();
});
pane.on('party-chat', (m) => {
  party.chat = [...(party.chat || []), m].slice(-50);
  const stick = nearBottom();
  if (list.querySelector('.empty')) list.replaceChildren();
  list.append(chatLine(m));
  if (stick || m.me) list.scrollTop = list.scrollHeight;
});
pane.on('draw-tool', (t) => {
  tool = t || { on: false, color: 0 };
  renderTool();
});

(async () => {
  const init = await pane.ask('side:init');
  if (init) {
    party = init.party && init.party.active ? init.party : { active: false };
    tool = init.drawTool || tool;
  }
  render();
  renderChat();
  renderTool();
})();
