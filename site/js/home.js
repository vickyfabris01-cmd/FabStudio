// Fabris Poet home page: an invitation hero, a filter, and the published items as 16:9 cards.
//  - Hero: a background picture that changes every day (up to 7, uploaded in the Studio), what the site offers, and the
//    live (now or next) when there is one. People without an account also see one quiet line inviting them to join.
//  - Search: a search icon in the header opens the search page (/search/), which holds the search box and its history.
//  - Order: ranked for each viewer by the database (their tag points, played items halved). A visitor sees newest first.
//    A card the viewer has played carries a thin bar showing where they stopped.
//  - Cards: exactly 16:9. They show at a glance whether it is audio or video, how long it is, and read-only counts.
//    Reacting happens on the item page.
import { h } from '../shared/dom.js';
import { initAuth, mountAccountChip, isMember, onAuth } from './auth-ui.js';
import { listItems, listHero, mediaUrl, friendly, nextLive, feedRanked, searchCatalog } from './data.js';
import { card } from './cards.js';

// The hero picture of the day: every visitor sees the same one, and it changes at midnight in Nairobi.
function pictureOfTheDay(list) {
  if (!list.length) return null;
  const day = Math.floor((Date.now() + 3 * 3600 * 1000) / 86400000);
  return list[day % list.length];
}

function buildHero(pics) {
  const hero = document.getElementById('hero');
  const pic = pictureOfTheDay(pics);
  if (pic) {
    const img = h('img', { class: 'hero-bg', src: mediaUrl(pic.key), alt: '', fetchpriority: 'high', decoding: 'async' });
    img.onload = () => img.classList.add('on');
    hero.classList.add('has-bg');
    hero.prepend(img, h('div', { class: 'hero-shade' }));
  }
}

function liveText(l) {
  return l.state === 'live' ? '\u25cf Live now \u00b7 Join' : `Next live \u00b7 ${l.starts_at ? new Date(l.starts_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : l.title}`;
}

// Visitors see the slim banner above the feed; members see no banner, only a one-line strip when there is a live.
function buildHeroActions() {
  const hero = document.getElementById('hero');
  const strip = document.getElementById('livestrip');
  const inner = document.querySelector('#hero .hero-in');
  const cta = h('div', { class: 'hero-cta' });
  const invite = h('a', { class: 'hero-invite', href: `/auth/signup/?next=${encodeURIComponent(location.pathname + location.search)}` }, 'Create account');
  cta.append(invite);
  inner.append(cta);
  let live = null;
  const paint = () => {
    const member = isMember();
    hero.hidden = member;
    invite.hidden = member;
    strip.hidden = !(member && live);
  };
  paint(); onAuth(paint);
  // the live (now, or next): a button in the banner, a one-line strip for members
  nextLive().then((l) => {
    if (!l) return;
    live = l;
    const on = l.state === 'live';
    cta.prepend(h('a', { class: 'hero-live' + (on ? ' on' : ''), href: `/live/?id=${l.id}` }, liveText(l)));
    strip.href = `/live/?id=${l.id}`;
    strip.className = 'livestrip' + (on ? ' on' : '');
    strip.textContent = liveText(l);
    paint();
  }).catch(() => {});
}

// Filter chips: All, Audio, Video, then the five most used tags. Filtering happens here in the browser.
const audioKeyOf = (it) => (it.kind === 'video' ? it.public_alt_key : it.public_media_key);
const videoKeyOf = (it) => (it.kind === 'video' ? it.public_media_key : it.public_alt_key);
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
    return [...count.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, 5)
      .map(([id]) => byId.get(id)).filter(Boolean)
      .map((t) => ({ key: 'tag-' + t.id, label: t.name, test: (it) => !!of.get(it.id)?.has(t.id) }));
  } catch { return []; }
}

async function main() {
  mountAccountChip(document.getElementById('account'));
  initAuth();
  const grid = document.getElementById('grid');
  buildHeroActions();
  listHero().then(buildHero, () => {});
  try {
    const items = await listItems();
    // The database's ranking for this viewer (or for a visitor). Items it does not rank (for example a link-only post) follow in date order.
    // Asked for as many as the list holds (120), so every card the viewer has played gets its bar.
    const ranked = await feedRanked(120);
    const progress = new Map();                 // item id -> how far the viewer got, 0 to 100
    if (ranked && ranked.length) {
      const pos = new Map(ranked.map((r, i) => [r.item_id, i]));
      items.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6) - (pos.has(b.id) ? pos.get(b.id) : 1e6));
      for (const r of ranked) {
        if (r.viewed) progress.set(r.item_id, r.duration > 0 ? Math.min(100, Math.max(0, (r.last_position / r.duration) * 100)) : 0);
      }
    }
    let filter = null;
    const draw = () => {
      const shown = filter ? items.filter(filter.test) : items;
      grid.replaceChildren(...(shown.length ? shown.map((it, i) => card(it, i + 1, 'feed', null, progress.get(it.id))) : [h('p', { class: 'empty' }, items.length ? 'Nothing here yet.' : 'The first poem is on its way.')]));
    };
    draw();
    // chips: All, Audio, Video, then the most used tags
    const chips = document.getElementById('chips');
    const base = [
      { key: 'all', label: 'All', test: null },
      { key: 'audio', label: 'Audio', test: (it) => !!audioKeyOf(it) },
      { key: 'video', label: 'Video', test: (it) => !!videoKeyOf(it) },
    ];
    const paintChips = (list) => {
      chips.replaceChildren(...list.map((c) => h('button', { class: 'fchip', type: 'button', 'data-chip': c.key, 'aria-pressed': String((filter ? filter.key : 'all') === c.key), onclick: () => {
        filter = c.test ? c : null;
        for (const b of chips.children) b.setAttribute('aria-pressed', String(b.dataset.chip === c.key));
        draw();
      } }, c.label)));
    };
    if (items.length) { paintChips(base); chips.hidden = false; }
    topTags(items).then((tags) => { if (tags.length) paintChips([...base, ...tags]); });
  } catch (e) {
    grid.replaceChildren(h('p', { class: 'empty' }, 'Could not load poems. ' + friendly(e)));
  }
}
main();
