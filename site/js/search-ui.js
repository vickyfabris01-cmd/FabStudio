// The search box on the search page: it filters as the viewer types.
// History (signed-in viewers) and Fabris's not-found log do not depend on pressing Search, because almost nobody does with
// search-as-you-type. The latest query (3 or more letters) is committed ONCE when the viewer leaves it: clears the box, taps a result, taps away, or closes the page.
// History is like YouTube's (migration 020): an entry is the search AND the item opened from its results, shown with that item's
// picture. A search where nothing was opened is not kept.
import { h } from '../shared/dom.js';
import * as data from './data.js';
import { isMember } from './auth-ui.js';
import { buildIndex, search, bucketOf, norm } from './search.js';
import { rememberTap } from './suggest.js';

const CLOCK = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>';
const FILL = '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true"><path d="M17 17 7 7"/><path d="M7 15V7h8"/></svg>';
const svgEl = (html) => { const s = document.createElement('span'); s.className = 'shic'; s.innerHTML = html; return s; };

// inline: true (the search page) shows the history as a list under the box whenever the box is empty, and focuses the box.
// Without it, the history drops down when the box is focused. items: all published items. scoreOf(id): 0..1. showFeed(): draws the ranked grid again. makeCard(item, rank, surface, why).
// fallback(): a few ranked items to offer when nothing matches.
// signal (optional): aborts the page-wide listeners. Returns { commit } so the page can save the last query when it is left.
export function mountSearch({ box, grid, items, scoreOf, showFeed, makeCard, fallback, inline = false, signal }) {
  const input = h('input', { type: 'search', class: 'sq', placeholder: 'Search a title or tags, e.g. calm night Luo', autocomplete: 'off', autocapitalize: 'none', enterkeyhint: 'search', 'aria-label': 'Search' });
  const clear = h('button', { class: 'sclear', type: 'button', hidden: true, 'aria-label': 'Clear search' }, '\u00d7');
  const hist = h('div', { class: 'shist' + (inline ? ' inline' : ''), hidden: true });
  const status = h('p', { class: 'sstatus', role: 'status', hidden: true });
  box.replaceChildren(h('div', { class: 'sfield' }, input, clear, inline ? null : hist), ...(inline ? [hist] : []), status);   // the history sits right under the field

  let index = null;
  let loading = null;
  let last = null;                       // { q, res, bucket } the latest search that was run
  let hideTimer = 0;
  const done = new Map();                // q -> { logged } so the not-found log gets each query once per visit
  const byId = new Map(items.map((it) => [it.id, it]));

  const ensureIndex = () => {
    if (index) return Promise.resolve(index);
    loading = loading || data.searchCatalog().then((cat) => { index = buildIndex({ items, ...cat }); return index; });
    return loading;
  };

  function commit(tappedId) {
    const s = last;
    if (!s || s.q.length < 3) return;
    const d = done.get(s.q) || {};
    done.set(s.q, d);
    // history: only when an item was opened from this search's own results (not from "You might like")
    if (tappedId && isMember() && s.res.results.some((r) => r.item.id === tappedId)) data.saveSearch(s.q, tappedId);
    if (!d.logged && (s.bucket === 'none' || s.bucket === 'partial')) { d.logged = true; data.logSearch(s.q, s.bucket); }
    // after words nobody has named, the item they opened tells Fabris what the word meant (an alias suggestion)
    if (tappedId && s.res.unmatched.length) data.logSearch(s.res.unmatched.join(' '), 'tapped', tappedId);
  }

  function reset() {
    last = null;
    status.hidden = true;
  }

  function run(raw) {
    const res = search(index, raw, { scoreOf });
    last = { q: norm(raw), res, bucket: bucketOf(res) };
    if (res.results.length) {
      grid.replaceChildren(...res.results.map((r, i) => makeCard(r.item, i + 1, 'search', r.why)));
      status.textContent = `${res.results.length} result${res.results.length === 1 ? '' : 's'}`;
    } else {
      const more = fallback();
      grid.replaceChildren(h('p', { class: 'empty' }, 'Nothing matches that. Try fewer or different words.'),
        ...(more.length ? [h('h2', { class: 'sfall' }, 'You might like'), ...more.map((it, i) => makeCard(it, i + 1, 'search-more', null))] : []));
      status.textContent = '';
    }
    status.hidden = !status.textContent;
  }

  async function onInput() {
    const raw = input.value;
    clear.hidden = !raw;
    hideHistory();
    if (norm(raw).length < 2) {
      if (last) { commit(); reset(); showFeed(); }
      else if (!raw) { showFeed(); }
      if (inline && !raw) showHistory();
      return;
    }
    await ensureIndex();
    if (input.value !== raw) return;     // they kept typing while the catalogue loaded
    run(raw);
  }

  function endSearch() { input.value = ''; clear.hidden = true; if (last) commit(); reset(); showFeed(); if (inline) showHistory(); }

  /* history: only for signed-in viewers, shown when the box is focused and empty */
  async function showHistory() {
    if (!isMember() || input.value) return;
    const rows = await data.mySearches(8);
    if (!rows.length || input.value || (!inline && document.activeElement !== input)) { if (inline) hideHistory(); return; }
    const clearAll = h('button', { class: 'shclear', type: 'button' }, 'Clear history');
    clearAll.onclick = async () => { try { await data.clearSearches(); } catch { /* shown again next time */ } hideHistory(); if (inline) input.focus(); };
    // a row: the clock and the search (tap: search it again), the picture of the item opened from it (tap: open that item),
    // the arrow (put the words in the box to change them) and x (remove the entry)
    const runQuery = (q) => { input.value = q; hideHistory(); onInput(); input.focus(); };
    hist.replaceChildren(...rows.map((r) => {
      const it = byId.get(r.item_id);
      if (!it) return null;                         // no longer published
      const title = it.title || 'Untitled';
      const thumb = it.public_thumb_key ? data.mediaUrl(it.public_thumb_key) : '';
      const row = h('div', { class: 'shrow' },
        h('button', { class: 'shq', type: 'button', onclick: () => runQuery(r.query) }, svgEl(CLOCK), h('span', { class: 'shtxt' }, r.query)),
        h('a', { class: 'shthumb', href: `/p/${it.id}`, title, 'aria-label': `Open ${title}`, onclick: () => rememberTap('history', it.id) },
          thumb ? h('img', { src: thumb, alt: '', loading: 'lazy' }) : h('span', { class: 'ph' })),
        h('button', { class: 'shfill', type: 'button', 'aria-label': `Put ${r.query} in the search box`, onclick: () => {
          input.value = r.query + ' '; hideHistory(); onInput(); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
        } }, svgEl(FILL)),
        h('button', { class: 'shx', type: 'button', 'aria-label': `Remove ${r.query} from history`, onclick: async () => {
          try { await data.deleteSearch(r.query); row.remove(); if (!hist.querySelector('.shrow')) hideHistory(); } catch { /* it stays */ }
        } }, '\u00d7'));
      return row;
    }).filter(Boolean), clearAll);
    if (!hist.querySelector('.shrow')) { hideHistory(); return; }
    hist.hidden = false;
  }
  function hideHistory() { hist.hidden = true; }
  hist.addEventListener('mousedown', (e) => e.preventDefault());     // tapping it must not blur the box first

  input.addEventListener('input', onInput);
  input.addEventListener('focus', () => { clearTimeout(hideTimer); showHistory(); });
  input.addEventListener('blur', () => { clearTimeout(hideTimer); if (!inline) hideTimer = setTimeout(hideHistory, 120); commit(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); input.blur(); }
    if (e.key === 'Escape') endSearch();
  });
  clear.addEventListener('click', () => { endSearch(); input.focus(); });
  // a tap on a result: commit (with the item, for alias suggestions) before the page changes
  grid.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[data-item]');
    if (a && last) commit(a.dataset.item);
  }, true);
  const opt = signal ? { signal } : undefined;
  document.addEventListener('visibilitychange', () => { if (document.hidden) commit(); }, opt);
  window.addEventListener('pagehide', () => commit(), opt);
  if (inline) { showHistory(); input.focus(); }
  return { commit: () => { clearTimeout(hideTimer); commit(); } };
}
