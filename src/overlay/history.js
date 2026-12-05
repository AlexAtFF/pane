// Watch history inside the home panel: one column per site, side by side and always both on
// screen (never mixed into one list). Data comes from the main process (src/main/history.js)
// through pane.ask('history').

import { $, el, fmt } from './util.js';
import { icon } from './icons.js';

/** "just now", "5 min ago", "3 hr ago", "yesterday", "4 days ago", "12 Mar" */
function ago(timestamp) {
  const seconds = Math.max(0, (Date.now() - timestamp) / 1000);
  if (seconds < 90) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} hr ago`;
  const days = Math.round(seconds / 86400);
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/**
 * @param {{pane: object, ctx: object, onOpen: () => void}} deps
 */
export function createHistory({ pane, ctx, onOpen }) {
  const colsBox = $('.history-cols');
  const columns = new Map(); // provider name -> { list, clear, count, request }

  function row(provider, entry) {
    const node = el('div', 'h-row');
    const thumb = el('div', 'h-thumb');
    if (entry.thumb) {
      const img = el('img');
      img.loading = 'lazy';
      img.alt = '';
      img.draggable = false;
      img.addEventListener('error', () => img.remove());
      img.src = entry.thumb;
      thumb.append(img);
    }
    const resumable = !entry.live && entry.duration > 0;
    if (entry.live && entry.kind !== 'channel') thumb.append(el('span', 'h-badge live', 'LIVE'));
    else if (entry.kind === 'clip') thumb.append(el('span', 'h-badge', 'Clip'));
    else if (resumable) thumb.append(el('span', 'h-badge', fmt(entry.duration)));
    if (resumable && entry.position > 5) {
      const bar = el('i', 'h-progress');
      bar.style.setProperty('--p', String(Math.min(1, entry.position / entry.duration)));
      thumb.append(bar);
    }

    const text = el('div', 'h-text');
    text.append(el('div', 'h-title', entry.title || 'Untitled'));
    const meta = [entry.subtitle, ago(entry.watchedAt)].filter(Boolean).join('  ·  ');
    text.append(el('div', 'h-meta', meta));

    const remove = el('button', 'btn h-remove');
    remove.type = 'button';
    remove.tabIndex = -1;
    remove.dataset.tip = 'Remove from history';
    remove.append(icon('close'));
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      pane.send('history:remove', { provider, id: entry.id });
    });

    const open = (newWindow) => {
      pane.send('history:open', { provider, id: entry.id, newWindow });
      if (!newWindow) onOpen();
    };
    node.addEventListener('click', (e) => open(e.shiftKey || e.ctrlKey));
    node.addEventListener('auxclick', (e) => {
      if (e.button === 1) open(true);
    });
    node.append(thumb, text, remove);
    return node;
  }

  /** One column per site; built once the site list is known, rebuilt if it changes. */
  function build() {
    const names = ctx.cfg.providers.map((p) => p.name).join(',');
    if (colsBox.dataset.sites === names) return;
    colsBox.dataset.sites = names;
    columns.clear();
    colsBox.replaceChildren(
      ...ctx.cfg.providers.map((p) => {
        const col = el('section', 'h-col');
        col.dataset.provider = p.name;
        const head = el('div', 'h-col-head');
        const count = el('span', 'h-col-count');
        const clear = el('button', 'text-btn', 'Clear');
        clear.type = 'button';
        clear.tabIndex = -1;
        clear.addEventListener('click', () => pane.send('history:clear', { provider: p.name }));
        head.append(el('span', 'h-col-name', p.label), count, el('span', 'spacer'), clear);
        const list = el('div', 'history-list');
        col.append(head, list);
        columns.set(p.name, { list, clear, count, request: 0, label: p.label, empty: p.empty });
        return col;
      }),
    );
  }

  async function refreshOne(provider) {
    const c = columns.get(provider);
    if (!c) return;
    const mine = ++c.request;
    const entries = (await pane.ask('history', { provider })) || [];
    if (mine !== c.request) return; // a newer request finished first
    c.clear.disabled = entries.length === 0;
    c.count.textContent = entries.length ? String(entries.length) : '';
    if (!entries.length) {
      c.list.replaceChildren(el('p', 'history-empty', c.empty || `What you watch on ${c.label} will be listed here.`));
      return;
    }
    const scroll = c.list.scrollTop;
    c.list.replaceChildren(...entries.map((e) => row(provider, e)));
    c.list.scrollTop = scroll;
  }

  function refresh() {
    build();
    for (const name of columns.keys()) refreshOne(name);
  }

  return {
    refresh,
    /** Kept for app.js: there are no tabs any more, every site is always shown. */
    setTab() {
      refresh();
    },
    /** The main process says a site's history changed. */
    changed(provider) {
      if (columns.has(provider)) refreshOne(provider);
    },
  };
}
