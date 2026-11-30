// The search box on the search page: it filters as the viewer types.
// History (signed-in viewers) and Fabris's not-found log do not depend on pressing Search, because almost nobody does with
// search-as-you-type. A query is "settled" once it has been idle for about 1.5 seconds (3 or more letters). The latest
// settled query is committed ONCE when the viewer leaves it: clears the box, taps a result, taps away, or closes the page.
import { h } from '../shared/dom.js';
import * as data from './data.js';
import { isMember } from './auth-ui.js';
import { buildIndex, search, bucketOf, norm } from './search.js';
import { watchImpressions } from './suggest.js';

const SETTLE_MS = 1500;

// inline: true (the search page) shows the history as a list under the box whenever the box is empty, and focuses the box.
// Without it, the history drops down when the box is focused. items: all published items. scoreOf(id): 0..1. showFeed(): draws the ranked grid again. makeCard(item, rank, surface, why).
// fallback(): a few ranked items to offer when nothing matches.
export function mountSearch({ box, grid, items, scoreOf, showFeed, makeCard, fallback, inline = false }) {
  const input = h('input', { type: 'search', class: 'sq', placeholder: 'Search a title or tags, e.g. calm night Luo', autocomplete: 'off', autocapitalize: 'none', enterkeyhint: 'search', 'aria-label': 'Search' });
  const clear = h('button', { class: 'sclear', type: 'button', hidden: true, 'aria-label': 'Clear search' }, '\u00d7');
  const hist = h('div', { class: 'shist' + (inline ? ' inline' : ''), hidden: true });
  const status = h('p', { class: 'sstatus', role: 'status', hidden: true });
  box.replaceChildren(h('div', { class: 'sfield' }, input, clear, inline ? null : hist), ...(inline ? [hist] : []), status);   // the history sits right under the field

  let index = null;
  let loading = null;
  let last = null;                       // { q, res, bucket } the latest search that was run
  let settleTimer = 0;
  let stopWatch = null;
  let hideTimer = 0;
  const done = new Map();                // q -> { saved, logged } so each is committed once per visit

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
    if (!d.saved && s.res.results.length && isMember()) { d.saved = true; data.saveSearch(s.q); }
    if (!d.logged && (s.bucket === 'none' || s.bucket === 'partial')) { d.logged = true; data.logSearch(s.q, s.bucket); }
    // after words nobody has named, the item they opened tells Fabris what the word meant (an alias suggestion)
    if (tappedId && s.res.unmatched.length) data.logSearch(s.res.unmatched.join(' '), 'tapped', tappedId);
  }

  function reset() {
    clearTimeout(settleTimer);
    if (stopWatch) { stopWatch(); stopWatch = null; }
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
        ...(more.length ? [h('h2', { class: 'sfall' }, 'You might like'), ...more.map((it, i) => makeCard(it, i + 1, 'search', null))] : []));
      status.textContent = '';
    }
    status.hidden = !status.textContent;
    clearTimeout(settleTimer);
    if (last.q.length >= 3) settleTimer = setTimeout(() => {
      if (stopWatch) stopWatch();
      stopWatch = watchImpressions(grid, 'search');
    }, SETTLE_MS);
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
    hist.replaceChildren(...rows.map((r) => {
      const row = h('div', { class: 'shrow' },
        h('button', { class: 'shq', type: 'button', onclick: () => { input.value = r.query; hideHistory(); onInput(); input.focus(); } }, r.query),
        h('button', { class: 'shx', type: 'button', 'aria-label': `Remove ${r.query} from history`, onclick: async () => {
          try { await data.deleteSearch(r.query); row.remove(); if (!hist.querySelector('.shrow')) hideHistory(); } catch { /* it stays */ }
        } }, '\u00d7'));
      return row;
    }), clearAll);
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
  document.addEventListener('visibilitychange', () => { if (document.hidden) commit(); });
  window.addEventListener('pagehide', () => commit());
  if (inline) { showHistory(); input.focus(); }
}
