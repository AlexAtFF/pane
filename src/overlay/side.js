// The watch party panel beside the video (side.html). Everything shown here came from other
// people's PCs: text goes in with textContent only. Commands go to the same handlers as the
// overlay's (src/main/commands.js); the main process forwards 'party', 'party-chat',
// 'draw-tool' and 'win' here (SIDE_CHANNELS in player-window.js).

import { $, el } from './util.js';
import { icon } from './icons.js';
import { COLORS, SIZE_MIN, SIZE_MAX, FADES, TOOLS, TOOL_NAMES } from './draw.js';
import { EMOJI_GROUPS } from './emoji-data.js';
import { createMagnetFx } from './magnet-fx.js';

let party = { active: false };
let tool = { on: false, color: COLORS[0], size: 0.005, kind: 'pen', fade: 0 };
const list = $('.chat-list');
const say = $('#say');

// ---- people: your name card (double-click your name), a friend's card (click their name) ------

let prefs = {}; // member id -> { drawings, cursor }: what this window shows of them
const card = $('#who');
let cardFor = null; // what the open card is about ('me' or a member id)
let closeCard = () => {};

const colourOf = (name) => {
  const m = (party.members || []).find((x) => x.name === name);
  return m ? m.color : null;
};

/** Open the card under `anchor`, filled by `build` (returns its nodes and what closing does). */
function openCard(anchor, key, build) {
  if (cardFor === key) return closeCard();
  closeCard();
  const { nodes, onClose } = build();
  cardFor = key;
  card.replaceChildren(...nodes);
  card.hidden = false;
  const r = anchor.getBoundingClientRect();
  card.style.left = `${Math.max(8, Math.min(r.left - 6, window.innerWidth - card.offsetWidth - 8))}px`;
  const below = r.bottom + 6;
  card.style.top = `${below + card.offsetHeight > window.innerHeight - 8 ? Math.max(8, r.top - card.offsetHeight - 6) : below}px`;
  closeCard = (save = true) => {
    if (cardFor === null) return;
    cardFor = null;
    card.hidden = true;
    closeCard = () => {};
    if (onClose) onClose(save);
  };
  return undefined;
}

/** Your name and colour. Saved on Enter or when you click anywhere else; Esc keeps the old ones. */
function nameCard(anchor) {
  const me = (party.members || []).find((m) => m.me) || { name: party.name, color: party.color };
  let colour = me.color || party.color;
  openCard(anchor, 'me', () => {
    const field = el('input', 'who-name');
    field.type = 'text';
    field.maxLength = 24;
    field.value = me.name || '';
    field.spellcheck = false;
    const swatches = el('div', 'who-colours');
    const paint = () => {
      field.style.color = colour;
      for (const sw of swatches.children) sw.classList.toggle('on', sw.dataset.c === colour);
    };
    for (const c of party.colors || []) {
      const sw = el('button', 'who-colour');
      sw.type = 'button';
      sw.tabIndex = -1;
      sw.dataset.c = c;
      sw.style.setProperty('--c', c);
      sw.addEventListener('click', () => {
        colour = c;
        paint();
        field.focus();
      });
      swatches.append(sw);
    }
    paint();
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        closeCard(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeCard(false);
      }
    });
    requestAnimationFrame(() => {
      field.focus();
      field.select();
    });
    return {
      nodes: [el('div', 'who-title', 'Your name'), field, el('div', 'who-sub', 'Colour'), swatches],
      onClose(save) {
        const name = field.value.trim();
        if (save && name && (name !== me.name || colour !== me.color)) pane.send('party:rename', { name, color: colour });
      },
    };
  });
}

/** A friend: whether to see their drawings and their mouse on your video. */
function friendCard(anchor, member) {
  openCard(anchor, member.id, () => {
    const title = el('div', 'who-title', member.name);
    title.style.color = member.color;
    const box = (label, key, def) => {
      const row = el('label', 'who-check');
      const input = el('input');
      input.type = 'checkbox';
      const cur = prefs[member.id] || {};
      input.checked = key === 'drawings' ? cur.drawings !== false : !!cur.cursor;
      void def;
      input.addEventListener('change', () => {
        const next = { drawings: true, cursor: false, ...(prefs[member.id] || {}), [key]: input.checked };
        prefs = { ...prefs, [member.id]: next };
        pane.send('party:prefs', prefs);
      });
      row.append(input, el('span', '', label));
      return row;
    };
    return { nodes: [title, box('See drawings', 'drawings'), box('See mouse', 'cursor')] };
  });
}

/** Clicking a name: your own (double-click) opens your name card, someone else's their card. */
function nameClicks(node, member) {
  if (!member) return;
  if (member.me) {
    node.title = 'Double-click to change your name or colour';
    node.addEventListener('dblclick', () => nameCard(node));
  } else {
    node.title = `${member.name}: see their drawings / mouse`;
    node.classList.add('clickable');
    node.addEventListener('click', () => friendCard(node, member));
  }
}

document.addEventListener('pointerdown', (e) => {
  if (!card.hidden && !e.target.closest('#who')) closeCard(true);
});

function renderMembers() {
  const box = $('.members');
  const members = party.members || [];
  $('.count').textContent = party.connecting ? 'connecting…' : String(members.length);
  box.replaceChildren(
    ...members.map((m) => {
      const row = el('div', `member${m.me ? ' me' : ''}`);
      const name = el('span', 'name', m.name);
      name.style.color = m.color;
      nameClicks(name, m);
      const dot = el('span', `dot${m.stuck ? ' stuck' : ''}`);
      if (!m.stuck) dot.style.background = m.color;
      row.append(dot, name);
      const p = prefs[m.id];
      const tags = [m.me ? 'you' : '', m.host ? 'host' : '', m.stuck ? 'loading…' : '', p && p.cursor ? 'mouse shown' : '', p && p.drawings === false ? 'drawings hidden' : ''].filter(Boolean).join(' · ');
      if (tags) row.append(el('span', 'tag', tags));
      return row;
    }),
  );
  if (party.waitingFor && party.waitingFor.length) box.append(el('div', 'waiting', `Waiting for ${party.waitingFor.join(', ')}…`));
}

// ---- chat --------------------------------------------------------------------------------

function chatLine(m) {
  const line = el('div', `msg${m.me ? ' me' : ''}`);
  const from = el('span', 'from', m.from);
  const member = (party.members || []).find((x) => x.name === m.from);
  if (member) {
    from.style.color = member.color;
    nameClicks(from, member);
  }
  line.append(from, el('span', 'text', m.text));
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

/** The box grows with what is typed (Shift+Enter = new line), up to a few lines. */
function fitSay() {
  say.style.height = 'auto';
  say.style.height = `${Math.min(say.scrollHeight + 2, 120)}px`;
}
say.addEventListener('input', fitSay);

say.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    // Enter sends; Shift+Enter falls through and the box adds a new line.
    e.preventDefault();
    const text = say.value.trim();
    if (text) pane.send('party:chat', { text });
    say.value = '';
    fitSay();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    say.blur();
  }
});

/** Put text where the caret is in the message box. */
function insertAtCaret(text) {
  const start = say.selectionStart ?? say.value.length;
  const end = say.selectionEnd ?? say.value.length;
  say.value = say.value.slice(0, start) + text + say.value.slice(end);
  const at = start + text.length;
  say.focus();
  say.setSelectionRange(at, at);
  fitSay();
}

// ---- reactions and the emoji picker -------------------------------------------------------

function emojiButton(emoji, className, onClick, title) {
  const b = el('button', className, emoji);
  b.type = 'button';
  b.tabIndex = -1;
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function renderReacts() {
  const quick = $('.quick');
  const emojis = party.reactions || [];
  if (quick.dataset.set === emojis.join(' ')) return;
  quick.dataset.set = emojis.join(' ');
  quick.replaceChildren(...emojis.map((emoji) => emojiButton(emoji, 'react', () => pane.send('party:react', { emoji }))));
}

const picker = $('#picker');
const pkBody = $('.pk-body');
const pkTabs = $('.pk-tabs');
const pkSearch = $('#pk-search');
let pickerMode = 'react'; // 'react': an emoji is sent as a reaction; 'chat': it goes into the message
let built = false;

function pick(emoji) {
  if (pickerMode === 'react') pane.send('party:react', { emoji });
  else {
    insertAtCaret(emoji);
    pane.send('party:emoji-used', { emoji });
    closePicker();
  }
}

function section(title, emojis, id) {
  const sec = el('section', 'pk-group');
  if (id) sec.dataset.group = id;
  sec.append(el('div', 'pk-title', title));
  const grid = el('div', 'pk-grid');
  for (const [emoji, name] of emojis) grid.append(emojiButton(emoji, 'pk-emoji', () => pick(emoji), name));
  sec.append(grid);
  return sec;
}

function buildPicker() {
  built = true;
  const recent = el('button', 'pk-tab', '🕘');
  recent.type = 'button';
  recent.tabIndex = -1;
  recent.title = 'Recently used';
  recent.addEventListener('click', () => pkBody.querySelector('[data-group="recent"]')?.scrollIntoView({ block: 'start' }));
  pkTabs.append(recent);
  EMOJI_GROUPS.forEach((g, i) => {
    const tab = el('button', 'pk-tab', g.icon);
    tab.type = 'button';
    tab.tabIndex = -1;
    tab.title = g.name;
    tab.addEventListener('click', () => {
      pkSearch.value = '';
      renderPicker();
      pkBody.querySelector(`[data-group="${i}"]`)?.scrollIntoView({ block: 'start' });
    });
    pkTabs.append(tab);
  });
}

function renderPicker() {
  const q = pkSearch.value.trim().toLowerCase();
  if (q) {
    const found = EMOJI_GROUPS.flatMap((g) => g.list).filter(([, name]) => name.includes(q));
    pkBody.replaceChildren(found.length ? section(`“${pkSearch.value.trim()}”`, found) : el('p', 'pk-none', 'No emoji found'));
    return;
  }
  const recent = (party.recentEmoji || []).map((e) => [e, 'recent']);
  pkBody.replaceChildren(
    ...(recent.length ? [section('Recently used', recent, 'recent')] : []),
    ...EMOJI_GROUPS.map((g, i) => section(g.name, g.list, String(i))),
  );
}

function openPicker(mode) {
  if (!picker.hidden && pickerMode === mode) return closePicker();
  pickerMode = mode;
  if (!built) buildPicker();
  pkSearch.value = '';
  renderPicker();
  picker.hidden = false;
  picker.dataset.mode = mode;
  pkBody.scrollTop = 0;
  pkSearch.focus();
}

function closePicker() {
  picker.hidden = true;
}

pkSearch.addEventListener('input', renderPicker);
pkSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    closePicker();
  } else if (e.key === 'Enter') {
    const first = pkBody.querySelector('.pk-emoji');
    if (first) first.click();
  }
});

// ---- drawing tools: tool / size / fade drop-downs, colour square ----------------------------

// a tool's icon (icons.js)
const TOOL_ICON = { pen: 'pen', marker: 'marker', eraser: 'eraser', line: 'toolLine', arrow: 'toolArrow', box: 'toolBox', circle: 'toolCircle', laser: 'laser', liquify: 'liquify' };
const dd = $('#dd');
let ddFor = null; // which button's drop-down is open

const setTool = (change) => pane.send('draw:tool', { ...tool, ...change });

// The size slider is logarithmic: a hairline at the left, a huge brush at the right.
const sizeToSlider = (s) => Math.round((Math.log(s / SIZE_MIN) / Math.log(SIZE_MAX / SIZE_MIN)) * 1000);
const sliderToSize = (v) => Math.round(SIZE_MIN * (SIZE_MAX / SIZE_MIN) ** (v / 1000) * 100000) / 100000;
/** A size as the dot on the button shows it: 3 px to 22 px. */
const dotPx = (s) => Math.round(3 + (sizeToSlider(s) / 1000) * 19);

function closeDrop() {
  dd.hidden = true;
  ddFor = null;
  for (const b of document.querySelectorAll('.tb-btn')) b.classList.remove('open');
}

function openDrop(button, build) {
  if (ddFor === button.id) return closeDrop();
  closeDrop();
  ddFor = button.id;
  button.classList.add('open');
  dd.replaceChildren(...build());
  dd.hidden = false;
  // under the button, kept inside the panel
  const r = button.getBoundingClientRect();
  const box = dd.parentElement.getBoundingClientRect();
  dd.style.left = `${Math.max(6, Math.min(r.left - box.left, box.width - dd.offsetWidth - 6))}px`;
  dd.style.top = `${r.bottom - box.top + 4}px`;
}

function ddRow(iconName, label, on, onClick, extra) {
  const row = el('button', `dd-row${on ? ' on' : ''}`);
  row.type = 'button';
  row.tabIndex = -1;
  if (iconName) row.append(icon(iconName));
  row.append(el('span', 'dd-label', label));
  if (extra) row.append(el('span', 'dd-extra', extra));
  row.addEventListener('click', onClick);
  return row;
}

function toolMenu() {
  // freehand tools, then shapes, then the laser and liquify, with a thin line between the groups
  const rows = [];
  TOOLS.forEach((kind, i) => {
    if (i === 3 || i === 7) rows.push(el('div', 'dd-sep'));
    rows.push(ddRow(TOOL_ICON[kind], TOOL_NAMES[kind], tool.on && tool.kind === kind, () => {
      setTool({ on: true, kind });
      closeDrop();
    }));
  });
  if (tool.on) rows.push(ddRow('close', 'Stop drawing', false, () => {
    setTool({ on: false });
    closeDrop();
  }, 'Esc'));
  return rows;
}

function sizeMenu() {
  const wrap = el('div', 'dd-size');
  const preview = el('span', 'dd-size-preview');
  const dot = el('i');
  preview.append(dot);
  const slider = el('input', 'dd-slider');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '1000';
  slider.value = String(sizeToSlider(tool.size));
  const show = (s) => {
    const px = Math.max(2, Math.min(54, Math.round(s * 340))); // how it roughly looks on a 340 px-high picture
    dot.style.width = dot.style.height = `${px}px`;
  };
  show(tool.size);
  let timer = 0;
  slider.addEventListener('input', () => {
    const s = sliderToSize(Number(slider.value));
    show(s);
    $('.size-dot i').style.setProperty('--d', `${dotPx(s)}px`);
    clearTimeout(timer);
    timer = setTimeout(() => setTool({ size: s, on: true }), 60);
  });
  wrap.append(slider, preview);
  return [wrap];
}

function fadeMenu() {
  const rows = [ddRow(null, 'Lines stay', !tool.fade, () => {
    setTool({ fade: 0 });
    closeDrop();
  })];
  for (const s of FADES) {
    rows.push(ddRow(null, `Fade after ${s} s`, tool.fade === s, () => {
      setTool({ fade: s, on: true, kind: tool.kind === 'eraser' ? 'pen' : tool.kind });
      closeDrop();
    }));
  }
  return rows;
}

function renderTool() {
  document.body.style.setProperty('--pen', tool.color);
  const toolBtn = $('#tb-tool');
  toolBtn.classList.toggle('on', !!tool.on);
  $('#tb-tool .tb-icon').replaceChildren(icon(TOOL_ICON[tool.kind] || 'pen'));
  toolBtn.title = tool.on ? `${TOOL_NAMES[tool.kind]} (click for the others, Esc to stop)` : 'Drawing tools';
  $('.size-dot i').style.setProperty('--d', `${dotPx(tool.size)}px`);
  $('#tb-fade').classList.toggle('on', !!tool.fade);
  $('.fade-secs').textContent = tool.fade ? `${tool.fade}s` : '';
  $('#tb-colour').style.setProperty('--c', tool.color);
  document.body.classList.toggle('erasing', tool.kind === 'eraser');
  if (ddFor === 'tb-tool') dd.replaceChildren(...toolMenu());
  if (ddFor === 'tb-fade') dd.replaceChildren(...fadeMenu());
}

// ---- colour picker (click the colour square) ----------------------------------------

const cpick = $('#cpick');
const sv = $('.cp-sv');
const hueBar = $('.cp-hue');
const hexField = $('#cp-hex');
let hsv = { h: 0, s: 1, v: 1 };

function hexToHsv(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }) {
  const f = (k) => {
    const x = (k + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(x, 4 - x, 1))) * 255);
  };
  return `#${[f(5), f(3), f(1)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

let colourTimer = 0;
function showColour(send) {
  const hex = hsvToHex(hsv);
  sv.style.setProperty('--hue', `hsl(${hsv.h} 100% 50%)`);
  $('.cp-sv-knob').style.left = `${hsv.s * 100}%`;
  $('.cp-sv-knob').style.top = `${(1 - hsv.v) * 100}%`;
  $('.cp-hue-knob').style.left = `${(hsv.h / 360) * 100}%`;
  $('.cp-preview').style.background = hex;
  if (document.activeElement !== hexField) hexField.value = hex;
  $('#tb-colour').style.setProperty('--c', hex);
  if (send) {
    clearTimeout(colourTimer);
    colourTimer = setTimeout(() => setTool({ color: hex, on: true, kind: tool.kind === 'eraser' ? 'pen' : tool.kind }), 50);
  }
}

function dragOn(target, apply) {
  target.addEventListener('pointerdown', (e) => {
    try {
      target.setPointerCapture(e.pointerId);
    } catch {}
    apply(e);
    const move = (ev) => apply(ev);
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  });
}
const frac = (e, box, axis) => {
  const r = box.getBoundingClientRect();
  return axis === 'x' ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
};
dragOn(sv, (e) => {
  hsv = { ...hsv, s: frac(e, sv, 'x'), v: 1 - frac(e, sv, 'y') };
  showColour(true);
});
dragOn(hueBar, (e) => {
  hsv = { ...hsv, h: frac(e, hueBar, 'x') * 359.9 };
  showColour(true);
});
hexField.addEventListener('input', () => {
  const v = hexField.value.trim().replace(/^#?/, '#');
  if (/^#[0-9a-f]{6}$/i.test(v)) {
    hsv = hexToHsv(v);
    showColour(true);
  }
});
hexField.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === 'Escape') closeColour();
});

function openColour() {
  closeDrop();
  hsv = hexToHsv(tool.color);
  showColour(false);
  cpick.style.top = `${Math.round($('#tb-colour').getBoundingClientRect().bottom + 8)}px`;
  cpick.hidden = false;
}
function closeColour() {
  cpick.hidden = true;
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
$('#tb-tool').addEventListener('click', (e) => openDrop(e.currentTarget, toolMenu));
$('#tb-size').addEventListener('click', (e) => openDrop(e.currentTarget, sizeMenu));
$('#tb-fade .tb-icon').append(icon('fade'));
$('#tb-fade').addEventListener('click', (e) => openDrop(e.currentTarget, fadeMenu));
$('#tb-colour').addEventListener('click', () => (cpick.hidden ? openColour() : closeColour()));
$('#cp-done').addEventListener('click', closeColour);
for (const c of COLORS) {
  const q = el('button', 'cp-q');
  q.type = 'button';
  q.tabIndex = -1;
  q.style.setProperty('--c', c);
  q.addEventListener('click', () => {
    hsv = hexToHsv(c);
    showColour(true);
  });
  $('.cp-quick').append(q);
}
for (const b of document.querySelectorAll('.caret')) b.append(icon('chevron'));
// A click anywhere else closes a drop-down / the colour picker.
document.addEventListener('pointerdown', (e) => {
  if (!dd.hidden && !e.target.closest('#dd, .tb-btn')) closeDrop();
  if (!cpick.hidden && !e.target.closest('#cpick, #tb-colour')) closeColour();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeDrop();
    closeColour();
  }
});
$('#undo').append(icon('undo'));
$('#undo').addEventListener('click', () => pane.send('draw:undo'));
$('#clear').append(icon('trash'));
$('#clear').addEventListener('click', () => pane.send('draw', { op: 'clear' }));
$('#more-emoji').append(icon('plus'));
$('#more-emoji').addEventListener('click', () => openPicker('react'));
$('#say-emoji').append(icon('smile'));
$('#say-emoji').addEventListener('click', () => openPicker('chat'));
$('#pk-close').append(icon('close'));
$('#pk-close').addEventListener('click', closePicker);
$('#invite').addEventListener('click', () => pane.send('party:copy'));
$('#leave').addEventListener('click', () => pane.send('party:leave'));

// ---- from the main process ------------------------------------------------------------

const chatKey = (chat, members) => (chat || []).map((m) => `${m.from}\u0001${m.ts}`).join('\u0002') + (members || []).map((m) => m.name + m.color).join('|');

pane.on('party', (view) => {
  const next = view && view.active ? view : { active: false };
  const chatChanged = chatKey(next.chat, next.members) !== chatKey(party.chat, party.members); // new messages, a new name or colour
  party = next;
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
// Window magnets: while the panel is open its right edge is the window's, so a snap there, the
// tension of a pull and the group handle show here (the sound stays the overlay's).
const fxCtx = { cfg: null };
const magnetFx = createMagnetFx({ pane, ctx: fxCtx });
pane.on('magnet', (hit) => magnetFx.snap({ ...hit, sound: false }));
pane.on('magnet-tension', (t) => magnetFx.tension(t));
pane.on('magnet-seams', (seams) => magnetFx.seams(seams));
pane.on('config', (cfg) => {
  fxCtx.cfg = cfg;
});
document.documentElement.addEventListener('mouseenter', () => document.body.classList.add('ui'));
document.documentElement.addEventListener('mouseleave', () => document.body.classList.remove('ui'));

pane.on('party-prefs', (p) => {
  prefs = p || {};
  renderMembers();
});
pane.on('draw-tool', (t) => {
  tool = { ...tool, ...(t || {}) };
  renderTool();
});

(async () => {
  const init = await pane.ask('side:init');
  if (init) {
    party = init.party && init.party.active ? init.party : { active: false };
    tool = { ...tool, ...(init.drawTool || {}) };
    prefs = init.prefs || {};
    fxCtx.cfg = init.config || null;
    magnetFx.seams(init.seams);
  }
  render();
  renderChat();
  renderTool();
})();
