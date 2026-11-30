// The search page (/search/): the search box, and under it the viewer's search history while nothing is typed.
// The search itself is the same as before (js/search-ui.js and js/search.js); only where it lives changed.
import { h } from '../shared/dom.js';
import { initAuth, mountAccountChip } from './auth-ui.js';
import { listItems, feedRanked, friendly } from './data.js';
import { card, scoreMap } from './cards.js';
import { mountSearch } from './search-ui.js';

async function main() {
  mountAccountChip(document.getElementById('account'));
  const grid = document.getElementById('grid');
  await initAuth();
  try {
    const items = await listItems();
    const scores = scoreMap(items, await feedRanked(60));
    mountSearch({
      box: document.getElementById('search'), grid, items, inline: true,
      scoreOf: (id) => scores.get(id) || 0,
      showFeed: () => grid.replaceChildren(),        // nothing typed: no results, the history shows instead
      makeCard: card, fallback: () => items.slice(0, 6),
    });
  } catch (e) {
    grid.replaceChildren(h('p', { class: 'empty' }, 'Could not load search. ' + friendly(e)));
  }
}
main();
