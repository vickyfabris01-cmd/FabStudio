// The search page (/search/): the search box, and under it the viewer's search history while nothing is typed.
// The search itself is the same as before (js/search-ui.js and js/search.js); only where it lives changed.
import { h } from '../shared/dom.js';
import { initAuth } from './auth-ui.js';
import { listItems, feedRanked, friendly } from './data.js';
import { card, scoreMap } from './cards.js';
import { mountSearch } from './search-ui.js';

export async function mount(page) {
  const box = h('div', { class: 'searchbar' });
  box.innerHTML = page.sk.search();                       // a grey field until the catalogue is here
  const grid = h('div', { class: 'pgrid' });
  page.view.replaceChildren(box, grid);
  await initAuth();
  try {
    const items = await listItems();
    const scores = scoreMap(items, await feedRanked(60));
    if (!page.alive()) return;
    const s = mountSearch({
      box, grid, items, inline: true, signal: page.signal,
      scoreOf: (id) => scores.get(id) || 0,
      showFeed: () => grid.replaceChildren(),             // nothing typed: no results, the history shows instead
      makeCard: (...a) => { const c = card(...a); page.reveal.add([c]); return c; },
      fallback: () => items.slice(0, 6),
    });
    page.cleanup(() => s.commit());                       // the last query is saved once, when the page is left
  } catch (e) {
    if (page.alive()) grid.replaceChildren(h('p', { class: 'empty' }, 'Could not load search. ' + friendly(e)));
  }
}
