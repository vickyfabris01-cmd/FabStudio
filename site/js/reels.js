// Reels: portrait videos, one per screen. Swipe up for the next one; each repeats until you move on.
// /r/<id> opens that reel first, then the others in the viewer's order.
//  - Right side, top to bottom: Love, comments, share, and a three-dot menu (Download, Watch on YouTube).
//    A count shows only when there is one. Love and comments follow the item's own switches.
//  - Love is stored as a 'like', so it counts exactly like a Like on a poem.
//  - Only three <video> elements exist. They are moved to the reel on screen and its neighbours, which keeps data use low
//    and lets sound carry on from one reel to the next once the viewer has tapped.
import { h, fmtAgo, fmtWhen, toast } from '../shared/dom.js';
import { initAuth, getSession, requireAuth, isMember, displayName } from './auth-ui.js';
import * as data from './data.js';
import { consumeTap } from './suggest.js';
import { createTracker } from './tracker.js';
import { downloadName, extOf } from '../shared/dl-name.js';
import { isYouTubeId } from '../shared/youtube-id.js';

const VIEW_AFTER = 3000;   // ms on screen and playing before a view is counted
const svg = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${inner}</svg>`;
const ICON = {
  love: svg('<path d="M19.5 12.572l-7.5 7.428l-7.5 -7.428a5 5 0 1 1 7.5 -6.566a5 5 0 1 1 7.5 6.572"/>'),
  comment: svg('<path d="M3 20l1.3 -3.9a9 8 0 1 1 3.4 2.9l-4.7 1"/>'),
  share: svg('<path d="M6 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M18 6m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M18 18m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M8.7 10.7l6.6 -3.4"/><path d="M8.7 13.3l6.6 3.4"/>'),
  more: svg('<circle cx="12" cy="5" r="1.7" fill="currentColor"/><circle cx="12" cy="12" r="1.7" fill="currentColor"/><circle cx="12" cy="19" r="1.7" fill="currentColor"/>'),
  download: svg('<path d="M12 4v11"/><path d="M7.5 11l4.5 4.5l4.5 -4.5"/><path d="M5 19h14"/>'),
  yt: svg('<rect x="1" y="4.5" width="22" height="15" rx="4.5" fill="#ff0033" stroke="none"/><path d="M10 9l5 3l-5 3z" fill="#fff" stroke="none"/>'),
  back: svg('<path d="M15 5l-7 7l7 7"/>'),
  play: svg('<path d="M8 5v14l11 -7z" fill="currentColor"/>'),
  send: svg('<path d="M10 14l11 -11"/><path d="M21 3l-6.5 18a.55 .55 0 0 1 -1 0l-3.5 -7l-7 -3.5a.55 .55 0 0 1 0 -1l18 -6.5"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
};
const icon = (name) => { const s = h('span', { class: 'ico' }); s.innerHTML = ICON[name]; return s; };

function styles() {
  if (document.getElementById('reels-css')) return Promise.resolve();
  return new Promise((resolve) => {
    const l = h('link', { id: 'reels-css', rel: 'stylesheet', href: '/css/reels.css' });
    l.onload = l.onerror = () => resolve();
    document.head.append(l);
  });
}

// The tapped reel first, then everything else in the viewer's order.
async function loadReels(id) {
  const [all, ranked] = await Promise.all([data.listReels(), data.reelsRanked()]);
  if (ranked && ranked.length) {
    const pos = new Map(ranked.map((r, i) => [r.item_id, i]));
    all.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6) - (pos.has(b.id) ? pos.get(b.id) : 1e6));
  }
  let first = all.find((x) => x.id === id);
  if (!first) first = await data.getItem(id);
  if (!first) return { first: null, list: all };
  return { first, list: [first, ...all.filter((x) => x.id !== id)] };
}

export async function mount(page) {
  const root = page.view;
  await Promise.all([initAuth(), styles()]);
  if (!page.alive()) return;
  const startId = page.params.id;
  const fromInside = consumeTap(startId).auto;   // arrived by tapping a card in the app: Back returns there

  const close = () => { if (fromInside) history.back(); else page.nav('/', 'replace'); };
  const closeBtn = h('button', { class: 'rl-close', type: 'button', 'aria-label': 'Close', onclick: close }, icon('back'));
  const message = (text) => root.replaceChildren(h('div', { class: 'rl-msg' }, h('p', {}, text), h('a', { href: '/' }, 'Back to all poems')), closeBtn);

  let found;
  try { found = await loadReels(startId); } catch (e) { if (page.alive()) message('Could not load this reel. ' + data.friendly(e)); return; }
  if (!page.alive()) return;
  if (!found.first) { message('This reel is not available.'); return; }
  if (!found.first.is_reel) { page.nav(`/p/${startId}`, 'replace'); return; }
  const reels = found.list;

  /* ---------- what each reel knows ---------- */
  const state = reels.map((item) => ({ item, mine: null, viewed: false }));
  let at = -1;                 // the reel on screen
  let soundOn = true;          // becomes false when the browser only allows muted playback
  let paused = false;          // the viewer paused this reel
  let viewTimer = 0;
  let tracking = null;         // { tracker, ac } for the reel on screen

  /* ---------- three players, shared ---------- */
  const pool = [0, 1, 2].map(() => {
    const v = h('video', { class: 'rl-video', playsinline: true, preload: 'none' });
    v.loop = true;
    v.disablePictureInPicture = true;
    const bar = () => { const s = v.closest('.rl-slide'); if (s && v.duration) s.querySelector('.rl-bar i').style.width = `${(v.currentTime / v.duration) * 100}%`; };
    v.addEventListener('timeupdate', bar);
    return v;
  });
  const videoFor = (i) => pool[i % 3];
  const unload = (v) => {
    if (!v.getAttribute('src')) return;
    v.pause(); v.removeAttribute('src'); v.removeAttribute('poster'); v.load(); v.remove(); delete v.dataset.i;
  };
  const savingData = () => !!navigator.connection?.saveData;
  const assign = (i, preload) => {
    const v = videoFor(i);
    if (v.dataset.i !== String(i)) {
      unload(v);
      const item = reels[i];
      v.dataset.i = String(i);
      if (item.public_thumb_key) v.poster = data.mediaUrl(item.public_thumb_key);
      v.preload = preload;
      v.src = data.mediaUrl(item.public_media_key);
      slides[i].querySelector('.rl-media').append(v);
    } else v.preload = preload;
    return v;
  };

  /* ---------- playing ---------- */
  const current = () => (at >= 0 ? videoFor(at) : null);
  const soundBtn = h('button', { class: 'rl-sound', type: 'button', onclick: () => { soundOn = true; const v = current(); if (v) { v.muted = false; v.play().catch(() => {}); } soundBtn.hidden = true; } }, 'Tap for sound');
  soundBtn.hidden = true;

  const showPlay = (on) => { if (slides[at]) slides[at].classList.toggle('paused', on); };

  async function start() {
    const v = current();
    if (!v || paused || document.hidden) return;
    if (!isMember()) { showPlay(true); return; }          // watching needs an account: the play button asks
    v.muted = !soundOn;
    try { await v.play(); }
    catch {
      if (v !== current()) return;
      v.muted = true;
      try { await v.play(); soundOn = false; } catch { showPlay(true); return; }
    }
    if (v !== current()) return;
    showPlay(false);
    soundBtn.hidden = !v.muted;
  }

  function stopTracking() {
    clearTimeout(viewTimer);
    if (!tracking) return;
    tracking.tracker.detach();                            // saves what was watched
    tracking.ac.abort();
    tracking = null;
  }
  function track(i) {
    stopTracking();
    const item = reels[i];
    const ac = new AbortController();
    const tracker = createTracker({ item: { id: item.id, duration: item.duration }, isMember, getSession, signal: ac.signal });
    tracker.attach(videoFor(i), 'watch');
    tracking = { tracker, ac };
    armView(i);
  }
  // A view is counted once the reel has really been playing for a moment, so swiping past counts nothing.
  function armView(i) {
    clearTimeout(viewTimer);
    if (state[i].viewed) return;
    viewTimer = setTimeout(() => {
      if (at !== i) return;
      const s = getSession();
      if (!s || s.user.is_anonymous || videoFor(i).paused) { armView(i); return; }
      state[i].viewed = true;
      data.recordView(reels[i].id, s.user.id);
    }, VIEW_AFTER);
  }

  function activate(i) {
    if (i === at || !slides[i]) return;
    closeMenu(); closeDesc();
    const prev = current();
    stopTracking();
    if (prev) { prev.pause(); showPlay(false); }
    at = i; paused = false;
    soundBtn.hidden = true;
    const v = assign(i, 'auto');
    try { v.currentTime = 0; } catch { /* a new file starts at 0 anyway */ }
    if (i + 1 < reels.length) { if (savingData()) unload(videoFor(i + 1)); else assign(i + 1, 'auto'); }
    if (i > 0) { if (savingData()) unload(videoFor(i - 1)); else assign(i - 1, 'metadata'); }
    track(i);
    start();
    loadMine(i);
    const id = reels[i].id;
    history.replaceState({ ...(history.state || {}) }, '', `/r/${id}`);
    page.title(`${reels[i].title || 'Reel'} | Fabris Poet`);
  }

  // Watching needs an account, as for poems.
  async function togglePlay() {
    const v = current();
    if (!v) return;
    if (!isMember()) {
      const s = await requireAuth('watch');
      if (!s || !page.alive()) return;
      paused = false; start();
      return;
    }
    if (v.paused) { paused = false; soundOn = true; start(); }
    else { paused = true; v.pause(); showPlay(true); }
  }

  /* ---------- Love ---------- */
  const paintCount = (el, n) => { el.textContent = n > 0 ? String(n) : ''; };
  function paintSlide(i) {
    const s = slides[i];
    const { item, mine } = state[i];
    const love = s.querySelector('[data-act="love"]');
    if (love) { love.setAttribute('aria-pressed', String(!!mine)); paintCount(love.querySelector('.n'), item.n_like || 0); }
    const com = s.querySelector('[data-act="comment"]');
    if (com) paintCount(com.querySelector('.n'), item.n_comments || 0);
  }
  async function refresh(i) {
    try {
      const row = await data.getItem(state[i].item.id);
      if (!row || !page.alive()) return;
      Object.assign(state[i].item, { n_like: row.n_like, n_comments: row.n_comments });
      paintSlide(i);
    } catch { /* keep what is shown */ }
  }
  async function loadMine(i) {
    const s = getSession();
    if (state[i].mine != null || !s || s.user.is_anonymous) return;
    try {
      const found = await data.myReactions(state[i].item.id, s.user.id);
      if (state[i].mine != null || !page.alive()) return;   // a tap meanwhile wins
      state[i].mine = found.includes('like');
      paintSlide(i);
    } catch { /* the heart stays empty */ }
  }
  const loving = new Set();
  async function love(i, onlyAdd = false) {
    const { item } = state[i];
    if (!item.reactions_enabled || loving.has(i)) return;
    loving.add(i);
    try {
      const s = await requireAuth('react');
      if (!s) return;
      if (state[i].mine == null) state[i].mine = (await data.myReactions(item.id, s.user.id)).includes('like');
      const had = state[i].mine;
      if (had && onlyAdd) return;
      state[i].mine = !had;
      item.n_like = Math.max(0, (item.n_like || 0) + (had ? -1 : 1));
      paintSlide(i);
      try {
        if (had) await data.clearReaction(item.id, s.user.id, 'like');
        else await data.setReaction(item.id, s.user.id, 'like');
      } catch (e) {
        state[i].mine = had;
        toast(data.friendly(e));
      }
      await refresh(i);
    } catch (e) { toast(data.friendly(e)); }
    finally { loving.delete(i); }
  }
  function burst(slide, x, y) {
    const r = slide.getBoundingClientRect();
    const b = h('span', { class: 'rl-burst', style: `left:${x - r.left}px;top:${y - r.top}px` }, icon('love'));
    slide.append(b);
    setTimeout(() => b.remove(), 800);
  }

  /* ---------- comments ---------- */
  let sheetFor = -1;
  let rows = [];
  const list = h('div', { class: 'comments' });
  const text = h('textarea', { class: 'chat-input', placeholder: 'Write a comment', rows: 1, maxlength: 500, 'aria-label': 'Comment' });
  const grow = () => { text.style.height = 'auto'; text.style.height = Math.min(text.scrollHeight, 120) + 'px'; };
  text.addEventListener('input', grow);
  text.addEventListener('focus', () => {
    if (isMember()) return;
    text.blur();
    requireAuth('comment').then((s) => { if (s) text.focus(); });
  });
  const send = h('button', { class: 'send', type: 'button', 'aria-label': 'Send comment', onclick: async () => {
    const body = text.value.trim();
    const i = sheetFor;
    if (!body) return toast('Write something first.');
    const s = await requireAuth('comment');
    if (!s || i < 0) return;
    send.disabled = true;
    try {
      await data.postComment(state[i].item.id, s.user.id, displayName().slice(0, 30), body);
      text.value = ''; grow();
      await loadComments(i);
      refresh(i);
    } catch (e) { toast(data.friendly(e)); }
    send.disabled = false;
  } });
  send.innerHTML = ICON.send;
  send.addEventListener('pointerdown', (e) => e.preventDefault());

  const sheetTitle = h('h2', {}, 'Comments');
  const backdrop = h('div', { class: 'sheet-back', onclick: () => closeSheet() });
  const sheet = h('section', { class: 'csheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Comments', tabindex: '-1' },
    h('div', { class: 'csheet-head' }, sheetTitle, h('button', { class: 'sheet-x', type: 'button', 'aria-label': 'Close the comments', onclick: () => closeSheet() }, icon('close'))),
    h('div', { class: 'comment-panel' }, list, h('div', { class: 'chat' }, text, send)));
  backdrop.hidden = true; sheet.hidden = true;

  function paintComments() {
    sheetTitle.textContent = rows.length ? `Comments · ${rows.length}` : 'Comments';
    list.replaceChildren(...(rows.length ? rows.map((c) => h('div', { class: 'comment' },
      h('div', { class: 'who' }, h('strong', {}, c.nickname), h('span', { class: 'muted small' }, ' ' + fmtWhen(c.created_at)),
        c.user_id === getSession()?.user?.id
          ? h('button', { class: 'btn link small', type: 'button', onclick: async () => { const i = sheetFor; try { await data.deleteComment(c.id); await loadComments(i); refresh(i); } catch (e) { toast(data.friendly(e)); } } }, 'Delete')
          : null),
      h('p', {}, c.body))) : [h('p', { class: 'muted' }, 'No comments yet. Be the first.')]));
  }
  async function loadComments(i) {
    try {
      const got = await data.listComments(state[i].item.id);
      if (sheetFor !== i) return;
      rows = got; paintComments();
    } catch { if (sheetFor === i) list.replaceChildren(h('p', { class: 'muted' }, 'Comments could not be loaded.')); }
  }
  function openSheet(i) {
    sheetFor = i; rows = []; text.value = ''; grow();
    sheetTitle.textContent = 'Comments';
    list.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    sheet.hidden = false; backdrop.hidden = false;
    document.body.classList.add('sheet-open');
    sheet.focus();
    loadComments(i);
  }
  function closeSheet() {
    sheetFor = -1;
    sheet.hidden = true; backdrop.hidden = true;
    document.body.classList.remove('sheet-open');
  }

  /* ---------- share, and the three-dot menu ---------- */
  async function share(item) {
    const url = `${location.origin}/r/${item.id}`;
    if (navigator.share) { try { await navigator.share({ title: item.title, url }); } catch { /* cancelled */ } return; }
    try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch { toast(url); }
  }
  let menu = null;          // { el, btn }
  function closeMenu() {
    if (!menu) return;
    menu.btn.setAttribute('aria-expanded', 'false');
    menu.el.remove(); menu = null;
  }
  const menuItems = (item) => {
    const out = [];
    if (item.allow_download !== false && item.public_media_key) {
      const name = downloadName(item.title, extOf({ key: item.public_media_key }));
      out.push(h('a', { class: 'mi', role: 'menuitem', href: `${data.mediaUrl(item.public_media_key)}?download=${encodeURIComponent(name)}`, download: name, onclick: () => setTimeout(closeMenu, 100) }, icon('download'), 'Download'));
    }
    if (isYouTubeId(item.youtube_id)) {
      out.push(h('a', { class: 'mi', role: 'menuitem', href: `https://youtu.be/${item.youtube_id}`, target: '_blank', rel: 'noopener', onclick: () => { data.recordOutbound(item.id); closeMenu(); } }, icon('yt'), 'Watch on YouTube'));
    }
    return out;
  };

  /* ---------- description: one line with "more..."; open, it lies over the video with no background ---------- */
  let openDesc = null;
  function closeDesc() {
    if (!openDesc) return;
    openDesc.classList.remove('open');
    openDesc.querySelector('.rl-more').textContent = 'more...';
    openDesc.querySelector('.t').scrollTop = 0;
    openDesc = null;
  }
  function descLine(body) {
    const t = h('span', { class: 't' }, body);
    const more = h('button', { class: 'rl-more', type: 'button' }, 'more...');
    const el = h('div', { class: 'rl-desc' }, t, more);
    more.addEventListener('click', () => {
      const was = el === openDesc;
      closeDesc();
      if (was) return;
      el.classList.add('open'); more.textContent = 'less'; openDesc = el;
    });
    return el;
  }
  const fitDescs = () => {
    for (const el of scroller.querySelectorAll('.rl-desc:not(.open)')) {
      const t = el.querySelector('.t');
      const more = el.querySelector('.rl-more');
      more.hidden = true;
      more.hidden = !(t.scrollWidth > t.clientWidth || /\n/.test(t.textContent));
    }
  };

  /* ---------- the slides ---------- */
  const railBtn = (act, label, extra) => h('button', { class: 'rl-btn', type: 'button', 'data-act': act, 'aria-label': label }, icon(act === 'love' ? 'love' : act), extra ? h('span', { class: 'n' }) : null);
  const slides = reels.map((item, i) => {
    const thumb = item.public_thumb_key ? data.mediaUrl(item.public_thumb_key) : '';
    const hit = h('div', { class: 'rl-hit', 'aria-label': 'Play or pause', role: 'button', tabindex: '-1' });
    const loveBtn = item.reactions_enabled ? railBtn('love', 'Love', true) : null;
    const comBtn = item.comments_enabled ? railBtn('comment', 'Comments', true) : null;
    const shareBtn = railBtn('share', 'Share');
    const hasMenu = menuItems(item).length > 0;
    const moreBtn = hasMenu ? railBtn('more', 'More actions') : null;
    const rail = h('div', { class: 'rl-rail' }, loveBtn, comBtn, shareBtn, moreBtn);
    const desc = (item.description || '').trim();
    const slide = h('section', { class: 'rl-slide', 'data-i': String(i), 'aria-label': item.title || 'Reel' },
      h('div', { class: 'rl-media' }, thumb ? h('img', { class: 'rl-poster', src: thumb, alt: '', loading: 'lazy' }) : null),
      hit,
      h('span', { class: 'rl-play', 'aria-hidden': 'true' }, icon('play')),
      h('div', { class: 'rl-info' },
        h('h1', {}, item.title || 'Untitled'),
        desc ? descLine(desc) : null,
        h('p', { class: 'rl-age' }, fmtAgo(item.published_at))),
      rail,
      h('div', { class: 'rl-bar' }, h('i')));

    // one tap plays or pauses; two quick taps give Love
    let tapTimer = 0;
    hit.addEventListener('click', (e) => {
      if (menu) { closeMenu(); return; }
      if (openDesc) { closeDesc(); return; }
      if (tapTimer) {
        clearTimeout(tapTimer); tapTimer = 0;
        if (item.reactions_enabled) { if (isMember()) burst(slide, e.clientX, e.clientY); love(i, true); }
        return;
      }
      tapTimer = setTimeout(() => { tapTimer = 0; if (at === i) togglePlay(); }, 260);
    });
    loveBtn?.addEventListener('click', () => love(i));
    comBtn?.addEventListener('click', () => { closeMenu(); openSheet(i); });
    shareBtn.addEventListener('click', () => { closeMenu(); share(item); });
    moreBtn?.addEventListener('click', () => {
      if (menu) { closeMenu(); return; }
      const el = h('div', { class: 'ymenu rl-menu', role: 'menu' }, ...menuItems(item));
      rail.append(el);
      moreBtn.setAttribute('aria-expanded', 'true');
      menu = { el, btn: moreBtn };
    });
    return slide;
  });

  const scroller = h('div', { class: 'rl-scroll' }, slides);
  root.replaceChildren(scroller, closeBtn, soundBtn, backdrop, sheet);
  slides.forEach((_, i) => paintSlide(i));
  requestAnimationFrame(fitDescs);
  page.on(window, 'resize', fitDescs);

  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting && e.intersectionRatio >= 0.6) activate(Number(e.target.dataset.i));
  }, { root: scroller, threshold: 0.6 });
  slides.forEach((s) => seen.observe(s));
  activate(0);

  // The first touch lets the other two players start with sound later (some phones ask for a tap per player).
  let blessed = false;
  page.on(root, 'pointerup', () => {
    if (blessed) return;
    blessed = true;
    for (const v of pool) {
      if (v === current()) continue;
      if (!v.getAttribute('src')) { v.load(); continue; }
      v.muted = true;
      v.play().then(() => { if (v !== current()) v.pause(); }).catch(() => {});
    }
  }, { passive: true });

  page.on(document, 'visibilitychange', () => { const v = current(); if (!v) return; if (document.hidden) v.pause(); else start(); });
  page.on(document, 'keydown', (e) => {
    if (e.key === 'Escape') { if (!sheet.hidden) closeSheet(); else if (menu) closeMenu(); else if (openDesc) closeDesc(); else close(); return; }
    if (!sheet.hidden || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); slides[at + 1]?.scrollIntoView({ behavior: 'smooth' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); slides[at - 1]?.scrollIntoView({ behavior: 'smooth' }); }
    else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement) && !(e.target instanceof HTMLAnchorElement)) { e.preventDefault(); togglePlay(); }
  });
  page.onAuth(() => {
    state.forEach((s) => { s.mine = null; });
    slides.forEach((_, i) => paintSlide(i));
    if (at >= 0) { loadMine(at); if (isMember()) start(); else { current().pause(); showPlay(true); } }
  });
  page.cleanup(() => {
    seen.disconnect();
    stopTracking();
    closeSheet();
    pool.forEach(unload);
  });
}
