// The 16:9 poem card and the viewer's score map, shared by the home page and the search page.
import { h, fmtAgo } from '../shared/dom.js';
import { mediaUrl } from './data.js';
import { rememberTap } from './suggest.js';
import { isYouTubeId } from '../shared/youtube-id.js';

const NS = 'http://www.w3.org/2000/svg';
const ic = (inner, fill, cls = '') => {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', cls ? `ic ${cls}` : 'ic'); s.setAttribute('aria-hidden', 'true');
  if (fill) s.setAttribute('data-fill', '1');
  s.innerHTML = inner;
  return s;
};
const ICONS = {
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  like: '<path d="M7 11v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3a4 4 0 0 0 4-4V5a2 2 0 0 1 4 0v5h3a2 2 0 0 1 2 2l-1 5a2 2 0 0 1-2 2h-7a3 3 0 0 1-3-3"/>',
  comment: '<path d="M3 20l1.3-3.9a9 8 0 1 1 3.4 2.9l-4.7 1"/>',
  play: '<path d="M8 5v14l11-7z"/>',
  heart: '<path d="M19.5 12.572l-7.5 7.428l-7.5 -7.428a5 5 0 1 1 7.5 -6.566a5 5 0 1 1 7.5 6.572"/>',
  yt: '<rect x="1" y="4.5" width="22" height="15" rx="4.5" fill="#ff0033" stroke="none"/><path d="M10 9l5 3l-5 3z" fill="#fff" stroke="none"/>',
};

const clock = (s) => { s = Math.round(Number(s) || 0); if (!s) return ''; const m = Math.floor(s / 60); const r = s % 60; return `${m}:${String(r).padStart(2, '0')}`; };
const isVideo = (it) => it.kind === 'video' || /^video\//.test(it.mime || '');

// why: search only (the words that matched). progress: 0 to 100 draws a bar showing where the viewer stopped.
export function card(it, rank, surface = 'feed', why = null, progress = null) {
  const video = isVideo(it);
  const title = it.title || 'Untitled';
  const thumb = it.public_thumb_key ? mediaUrl(it.public_thumb_key) : '';
  const len = clock(it.duration);
  // Every item has both audio and video, so the picture only carries the length, and the YouTube mark when there is a link.
  const hasYt = isYouTubeId(it.youtube_id);
  const views = Number(it.n_views ?? 0);
  const age = it.published_at ? fmtAgo(it.published_at) : '';
  const meta = `${views} view${views === 1 ? '' : 's'}${age ? ' \u00b7 ' + age : ''}`;
  // A YouTube-style card: the picture (16:9) with its kinds and length, then the mark, the title and "N views . age".
  return h('a', { class: 'pcard ' + (video ? 'is-video' : 'is-audio'), href: `/p/${it.id}`, 'data-item': it.id, 'data-rank': String(rank), onclick: () => rememberTap(surface, it.id), 'aria-label': `${title}.${hasYt ? ' YouTube.' : ''}${len ? ` ${len}.` : ''} ${meta}` },
    h('div', { class: 'pc-thumb' },
      thumb ? h('img', { class: 'pc-img', src: thumb, alt: '', loading: 'lazy' }) : h('div', { class: 'pc-img ph' }),
      video ? h('span', { class: 'pc-play', 'aria-hidden': 'true' }, ic(ICONS.play, true)) : null,
      hasYt || len ? h('span', { class: 'pc-type' }, hasYt ? ic(ICONS.yt, false, 'yt') : null, len ? h('span', { class: 'pc-len' }, len) : null) : null,
      progress != null ? h('span', { class: 'cbar' }, h('i', { style: `width:${progress}%` })) : null),
    h('div', { class: 'pc-row' },
      h('img', { class: 'pc-av', src: '/img/fabris-poet-mark.png', alt: '', width: 36, height: 36, loading: 'lazy' }),
      h('div', { class: 'pc-bar' },
        h('div', { class: 'pc-title' }, title),
        why && why.length ? h('div', { class: 'pc-why' }, why.join(' \u00b7 ')) : null,
        h('div', { class: 'pc-stats' }, meta))));
}

// A reel in the home row: a tall 9:16 card. The Love count shows only when there is one.
export function reelCard(it) {
  const title = it.title || 'Untitled';
  const thumb = it.public_thumb_key ? mediaUrl(it.public_thumb_key) : '';
  const loves = Number(it.n_like ?? 0);
  return h('a', { class: 'reelcard', href: `/r/${it.id}`, 'data-item': it.id, onclick: () => rememberTap('reels', it.id), 'aria-label': `Reel: ${title}` },
    thumb ? h('img', { src: thumb, alt: '', loading: 'lazy' }) : h('div', { class: 'ph' }),
    h('span', { class: 'rc-cap' },
      h('span', { class: 'rc-title' }, title),
      loves > 0 ? h('span', { class: 'rc-love' }, ic(ICONS.heart, true), String(loves)) : null));
}

// The viewer's own score for each item (0 to 1): the ranking for a signed-in viewer, otherwise how liked and viewed it is.
export function scoreMap(items, ranked) {
  const scores = new Map();
  if (ranked && ranked.length) { const mx = Math.max(...ranked.map((r) => r.score), 1e-9); for (const r of ranked) scores.set(r.item_id, Math.max(r.score, 0) / mx); }
  else { const pop = (it) => (it.n_like || 0) * 2 + (it.n_views || 0); const mx = Math.max(...items.map(pop), 1); for (const it of items) scores.set(it.id, pop(it) / mx); }
  return scores;
}
