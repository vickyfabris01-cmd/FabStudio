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
  audio: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><path d="M4 15h3v5H5a1 1 0 0 1-1-1v-4zM20 15h-3v5h2a1 1 0 0 0 1-1v-4z"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>',
  play: '<path d="M8 5v14l11-7z"/>',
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
  // Icons only, one for each way the item can be enjoyed: audio, video, a YouTube link (the same rule as Listen / Watch on the item page).
  const audioKey = it.kind === 'video' ? it.public_alt_key : it.public_media_key;
  const videoKey = it.kind === 'video' ? it.public_media_key : it.public_alt_key;
  const hasYt = isYouTubeId(it.youtube_id);
  const kinds = [];
  if (audioKey) kinds.push(['Audio', ic(ICONS.audio, false, 'a')]);
  if (videoKey) kinds.push(['Video', ic(ICONS.video, false, 'v')]);
  if (hasYt) kinds.push(['YouTube', ic(ICONS.yt, false, 'yt')]);
  if (!kinds.length) kinds.push(video ? ['Video', ic(ICONS.video, false, 'v')] : ['Audio', ic(ICONS.audio, false, 'a')]);
  const views = Number(it.n_views ?? 0);
  const age = it.published_at ? fmtAgo(it.published_at) : '';
  const meta = `${views} view${views === 1 ? '' : 's'}${age ? ' \u00b7 ' + age : ''}`;
  // A YouTube-style card: the picture (16:9) with its kinds and length, then the mark, the title and "N views . age".
  return h('a', { class: 'pcard ' + (video ? 'is-video' : 'is-audio'), href: `/poem/?id=${it.id}`, 'data-item': it.id, 'data-rank': String(rank), onclick: () => rememberTap(surface, it.id), 'aria-label': `${title}. ${kinds.map((k) => k[0]).join(', ')}${len ? ', ' + len : ''}. ${meta}` },
    h('div', { class: 'pc-thumb' },
      thumb ? h('img', { class: 'pc-img', src: thumb, alt: '', loading: 'lazy' }) : h('div', { class: 'pc-img ph' }),
      video ? h('span', { class: 'pc-play', 'aria-hidden': 'true' }, ic(ICONS.play, true)) : null,
      h('span', { class: 'pc-type' }, ...kinds.map((k) => k[1]), len ? h('span', { class: 'pc-len' }, ` \u00b7 ${len}`) : null),
      progress != null ? h('span', { class: 'cbar' }, h('i', { style: `width:${progress}%` })) : null),
    h('div', { class: 'pc-row' },
      h('img', { class: 'pc-av', src: '/img/fabris-poet-mark.png', alt: '', width: 36, height: 36, loading: 'lazy' }),
      h('div', { class: 'pc-bar' },
        h('div', { class: 'pc-title' }, title),
        why && why.length ? h('div', { class: 'pc-why' }, why.join(' \u00b7 ')) : null,
        h('div', { class: 'pc-stats' }, meta))));
}

// The viewer's own score for each item (0 to 1): the ranking for a signed-in viewer, otherwise how liked and viewed it is.
export function scoreMap(items, ranked) {
  const scores = new Map();
  if (ranked && ranked.length) { const mx = Math.max(...ranked.map((r) => r.score), 1e-9); for (const r of ranked) scores.set(r.item_id, Math.max(r.score, 0) / mx); }
  else { const pop = (it) => (it.n_like || 0) * 2 + (it.n_views || 0); const mx = Math.max(...items.map(pop), 1); for (const it of items) scores.set(it.id, pop(it) / mx); }
  return scores;
}
