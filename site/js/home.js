// Fabris Poet home page: a one-line strip when there is a live, a filter, and the published items as 16:9 cards.
//  - Live strip: "Live now" or "Next live", for everyone, when there is a live.
//  - Order: ranked for each viewer by the database (their tag points, played items halved). A visitor sees newest first.
//    A card the viewer has played carries a thin bar showing where they stopped.
//  - Cards: exactly 16:9. They show at a glance whether it is audio or video, how long it is, and read-only counts.
//    Reacting happens on the item page.
//  - Loading: grey wireframe cards, then the real ones fade in as they scroll into view. Coming back to the home page
//    (the Back button, or the logo) shows the feed you already had at once, then quietly refreshes it.
//  - The invitation hero is gone from here; it lives on the About page (/about/).
import { h } from '../shared/dom.js';
import { initAuth, isMember, getSession } from './auth-ui.js';
import { listItems, listReels, reelsRanked, friendly, nextLive, feedRanked, searchCatalog } from './data.js';
import { card, reelCard } from './cards.js';

// What the last visit to this page loaded, kept while the app stays open.
const cache = { who: '', feed: null, sig: '', tags: null, live: null, filterKey: 'all' };
const who = () => (isMember() ? getSession().user.id : 'visitor');

function liveText(l) {
  return l.state === 'live' ? '\u25cf Live now \u00b7 Join' : `Next live \u00b7 ${l.starts_at ? new Date(l.starts_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : l.title}`;
}

// Filter chips: All, then the seven most used tags. Filtering happens here in the browser.
const BASE = [{ key: 'all', label: 'All', test: null }];
async function topTags(items) {
  try {
    const cat = await searchCatalog();
    const ids = new Set(items.map((i) => i.id));
    const of = new Map();                       // item id -> its tag ids
    const count = new Map();                    // tag id -> how many published items carry it
    for (const r of cat.itemTags || []) {
      if (!ids.has(r.item_id)) continue;
      if (!of.has(r.item_id)) of.set(r.item_id, new Set());
      of.get(r.item_id).add(r.tag_id);
      count.set(r.tag_id, (count.get(r.tag_id) || 0) + 1);
    }
    const byId = new Map((cat.tags || []).map((t) => [t.id, t]));
    return [...count.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, 7)
      .map(([id]) => byId.get(id)).filter(Boolean)
      .map((t) => ({ key: 'tag-' + t.id, label: t.name, test: (it) => !!of.get(it.id)?.has(t.id) }));
  } catch { return []; }
}

// The items in this viewer's order, and how far they got in each one they played.
// The reels for the row above the poems, in this viewer's order (not yet watched first).
async function fetchReels() {
  const reels = await listReels();
  if (!reels.length) return reels;
  const ranked = await reelsRanked();
  if (ranked && ranked.length) {
    const pos = new Map(ranked.map((r, i) => [r.item_id, i]));
    reels.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6) - (pos.has(b.id) ? pos.get(b.id) : 1e6));
  }
  return reels;
}

async function fetchFeed() {
  const [items, reels] = await Promise.all([listItems(), fetchReels()]);
  // The database's ranking for this viewer (or for a visitor). Items it does not rank (for example a link-only post) follow in date order.
  // Asked for as many as the list holds (120), so every card the viewer has played gets its bar.
  const ranked = await feedRanked(120);
  const progress = new Map();                   // item id -> how far the viewer got, 0 to 100
  if (ranked && ranked.length) {
    const pos = new Map(ranked.map((r, i) => [r.item_id, i]));
    items.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6) - (pos.has(b.id) ? pos.get(b.id) : 1e6));
    for (const r of ranked) {
      if (r.viewed) progress.set(r.item_id, r.duration > 0 ? Math.min(100, Math.max(0, (r.last_position / r.duration) * 100)) : 0);
    }
  }
  return { items, reels, progress };
}
const sigOf = (f) => [...f.items, ...f.reels].map((i) => `${i.id}:${i.n_views ?? 0}:${i.n_like ?? 0}`).join('|') + '#' + [...f.progress].map(([k, v]) => `${k}:${Math.round(v)}`).join('|');

export async function mount(page) {
  const strip = h('a', { class: 'livestrip', hidden: true });
  const chips = h('nav', { class: 'chips sk-chips', 'aria-label': 'Filter the poems' });
  chips.innerHTML = page.sk.chips();
  const grid = h('div', { class: 'pgrid sk-grid' });
  grid.innerHTML = page.sk.cards(8);
  const reelRow = h('section', { class: 'reelrow', 'aria-label': 'Reels', hidden: true });
  page.view.replaceChildren(strip, chips, reelRow, grid);

  // ---- the live strip
  const paintLive = (l) => {
    if (!l) { strip.hidden = true; return; }
    strip.href = `/live/?id=${l.id}`;
    strip.className = 'livestrip' + (l.state === 'live' ? ' on' : '');
    strip.textContent = liveText(l);
    strip.hidden = false;
  };
  if (cache.live) paintLive(cache.live);
  nextLive().then((l) => { cache.live = l; if (page.alive()) paintLive(l); }).catch(() => {});

  // ---- the feed
  let feed = null;
  let filter = null;
  const chipList = () => [...BASE, ...(cache.tags || [])];
  const applyFilterKey = () => {
    const a = chipList().find((c) => c.key === cache.filterKey);
    filter = a && a.test ? a : null;
    if (!a) cache.filterKey = 'all';
  };
  const draw = (animate) => {
    const shown = filter ? feed.items.filter(filter.test) : feed.items;
    const reels = filter ? feed.reels.filter(filter.test) : feed.reels;
    reelRow.hidden = !reels.length;
    const left = reelRow.scrollLeft;
    reelRow.replaceChildren(...reels.slice(0, 30).map(reelCard));
    reelRow.scrollLeft = left;
    grid.classList.remove('sk-grid');
    grid.replaceChildren(...(shown.length ? shown.map((it, i) => card(it, i + 1, 'feed', null, feed.progress.get(it.id))) : [h('p', { class: 'empty' }, feed.items.length ? 'Nothing here yet.' : 'The first poem is on its way.')]));
    if (animate) page.reveal.add(grid.querySelectorAll('.pcard'));
  };
  const paintChips = () => {
    chips.classList.remove('sk-chips');
    chips.hidden = !feed.items.length && !feed.reels.length;
    chips.replaceChildren(...chipList().map((c) => h('button', { class: 'fchip', type: 'button', 'data-chip': c.key, 'aria-pressed': String((filter ? filter.key : 'all') === c.key), onclick: () => {
      filter = c.test ? c : null;
      cache.filterKey = c.key;
      for (const b of chips.children) b.setAttribute('aria-pressed', String(b.dataset.chip === c.key));
      draw(true);
    } }, c.label)));
  };
  const loadTags = () => topTags([...feed.items, ...feed.reels]).then((tags) => {
    cache.tags = tags;
    if (!page.alive() || !tags.length) return;
    const before = filter;
    applyFilterKey();
    paintChips();
    if (filter !== before) draw(false);
  });

  await initAuth();                              // who is looking decides which feed is theirs (the sign-in is read from this device, so this is quick)
  if (!page.alive()) return;
  const key = who();
  if (cache.who === key && cache.feed) {
    // Been here before: show it at once, no wireframe, no reveal; then look for anything new.
    feed = cache.feed;
    applyFilterKey();
    paintChips(); draw(false);
    fetchFeed().then((fresh) => {
      if (!page.alive()) return;
      const s = sigOf(fresh);
      if (s === cache.sig) return;
      cache.feed = fresh; cache.sig = s; feed = fresh;
      applyFilterKey(); paintChips(); draw(false);
    }).catch(() => { /* what is shown stays */ });
    if (!cache.tags) loadTags();
    return;
  }
  try { feed = await fetchFeed(); } catch (e) {
    if (!page.alive()) return;
    grid.classList.remove('sk-grid'); chips.hidden = true;
    grid.replaceChildren(h('p', { class: 'empty' }, 'Could not load poems. ' + friendly(e)));
    return;
  }
  if (!page.alive()) return;
  cache.who = key; cache.feed = feed; cache.sig = sigOf(feed); cache.tags = null;
  applyFilterKey();
  paintChips(); draw(true);
  loadTags();
}
