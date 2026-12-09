// Moving between the public pages without a reload, so a poem keeps playing.
//
// Links between the home, item, search, profile and policies pages are caught here: the next page is fetched, swapped in, and
// its own script is started, exactly as if it had opened by itself. Nothing else about those pages changes.
// A poem that is playing when the viewer leaves its page is not stopped: its whole page is kept out of sight and a small
// mini player (title, play/pause, close) shows at the bottom. Tapping the mini player brings the item page straight back.
// The live and sign-in pages still open normally (a reload), which ends any playing poem.
const SOFT = new Set(['/', '/poem/', '/search/', '/profile/', '/policies/']);
const norm = (p) => (/\.[a-z0-9]+$/i.test(p) || p.endsWith('/') ? p : p + '/').replace(/index\.html$/, '');
const isSoft = (u) => u.origin === location.origin && SOFT.has(norm(u.pathname));
const idOf = (u) => (norm(u.pathname) === '/poem/' ? u.searchParams.get('id') || '' : null);

const pageCache = new Map();           // path -> html text (these pages are static)
let nav = 0;                           // the newest navigation wins
let imp = 0;                           // makes each page script load fresh
let stash = null;                      // { nodes, now, url, title }: the item page that is still playing
let tick = 0;

try { history.scrollRestoration = 'manual'; } catch { /* default */ }

// ---------- the mini player ----------
const NS = 'http://www.w3.org/2000/svg';
const svg = (d, fill) => { const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = d; if (fill) s.setAttribute('class', 'solid'); return s; };
const PLAY = '<path d="M8 5v14l11-7z"/>';
const PAUSE = '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>';
const CLOSE = '<path d="M6 6l12 12M18 6L6 18"/>';
const mini = document.createElement('div');
mini.id = 'fp-mini'; mini.setAttribute('data-shell', ''); mini.hidden = true; mini.setAttribute('role', 'region'); mini.setAttribute('aria-label', 'Now playing');
const miniOpen = document.createElement('button'); miniOpen.type = 'button'; miniOpen.className = 'mini-open';
const miniImg = document.createElement('img'); miniImg.alt = ''; miniImg.width = 44; miniImg.height = 44;
const miniTxt = document.createElement('span'); miniTxt.className = 'mini-txt';
const miniTitle = document.createElement('b'); const miniSub = document.createElement('small'); miniSub.textContent = 'Fabris Poet';
miniTxt.append(miniTitle, miniSub); miniOpen.append(miniImg, miniTxt);
const miniPlay = document.createElement('button'); miniPlay.type = 'button'; miniPlay.className = 'mini-play';
const miniX = document.createElement('button'); miniX.type = 'button'; miniX.className = 'mini-x'; miniX.setAttribute('aria-label', 'Close the player'); miniX.append(svg(CLOSE));
mini.append(miniOpen, miniPlay, miniX);
const holder = document.createElement('div');
holder.id = 'fp-stash'; holder.setAttribute('data-shell', ''); holder.hidden = true;
document.body.append(holder, mini);

const mediaOf = () => { try { return stash?.now?.media?.() || null; } catch { return null; } };
function paintMini() {
  const m = mediaOf();
  if (!stash || !m) { mini.hidden = true; document.body.classList.remove('has-mini'); return; }
  if (m.ended) { destroyStash(); return; }
  mini.hidden = false; document.body.classList.add('has-mini');
  miniPlay.replaceChildren(svg(m.paused ? PLAY : PAUSE, true));
  miniPlay.setAttribute('aria-label', m.paused ? 'Play' : 'Pause');
}
miniPlay.addEventListener('click', () => { const m = mediaOf(); if (m) (m.paused ? m.play().catch(() => {}) : m.pause()); paintMini(); });
miniX.addEventListener('click', () => destroyStash());
miniOpen.addEventListener('click', () => { if (stash) go(stash.url, 'push'); });

function startMini() {
  const n = stash.now;
  miniTitle.textContent = n.title || 'Untitled';
  if (n.thumb) { miniImg.src = n.thumb; miniImg.hidden = false; } else { miniImg.removeAttribute('src'); miniImg.hidden = true; }
  clearInterval(tick); tick = setInterval(paintMini, 400);
  paintMini();
}

function destroyStash() {
  if (!stash) return;
  const s = stash; stash = null;
  clearInterval(tick); tick = 0;
  try { s.now?.leave?.(); } catch { /* best effort */ }
  s.nodes.forEach((n) => n.querySelectorAll?.('audio,video').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch { /* gone anyway */ } }));
  holder.replaceChildren();
  if (window.fpNow === s.now) window.fpNow = null;
  try { navigator.mediaSession.metadata = null; } catch { /* none */ }
  paintMini();
}

// ---------- swapping pages ----------
const pageNodes = () => [...document.body.children].filter((n) => !n.hasAttribute('data-shell') && n.tagName !== 'SCRIPT');
const playingNow = () => { const m = window.fpNow?.media?.(); return !!m && !m.paused && !m.ended; };

async function load(u) {
  const key = norm(u.pathname);
  if (!pageCache.has(key)) {
    const r = await fetch(u.pathname, { credentials: 'same-origin' });
    if (!r.ok) throw new Error('page ' + r.status);
    pageCache.set(key, await r.text());
  }
  return new DOMParser().parseFromString(pageCache.get(key), 'text/html');
}

async function runScripts(doc) {
  for (const s of doc.body.querySelectorAll('script')) {
    const src = s.getAttribute('src');
    if (!src) continue;
    if (s.type === 'module') {
      try { await import(`${src}${src.includes('?') ? '&' : '?'}v=${++imp}`); } catch (e) { console.error(e); }
    } else if (!document.querySelector(`script[src="${src}"]`)) {
      await new Promise((ok) => { const x = document.createElement('script'); x.src = src; x.onload = x.onerror = ok; document.body.append(x); });
    }
  }
}

async function go(href, how = 'push') {
  const u = new URL(href, location.href);
  if (!isSoft(u)) { if (how === 'pop') location.reload(); else location.assign(u.href); return; }
  const mine = ++nav;
  const here = new URL(location.href);
  const toId = idOf(u);
  const back = stash && toId !== null && toId === idOf(new URL(stash.url, location.href));   // returning to the item that kept playing
  let doc = null;
  if (!back) {
    try { doc = await load(u); } catch { if (how === 'pop') location.reload(); else location.assign(u.href); return; }
    if (mine !== nav) return;          // a newer tap took over while this page was loading
  }
  if (how !== 'pop') { try { history.replaceState({ ...(history.state || {}), y: scrollY }, ''); } catch { /* ignore */ } }
  const y = how === 'pop' ? (history.state?.y || 0) : 0;

  // 1. the page being left
  const leaving = pageNodes();
  const onItem = idOf(here) !== null && window.fpNow && window.fpNow.id === idOf(here) && !stash?.nodes.some((n) => leaving.includes(n));
  if (toId !== null && stash && !back) destroyStash();          // another item is opening: the old one ends
  if (onItem && toId === null && playingNow() && !stash) {
    // keep it playing: move (not remove) its page into the holder
    const nodes = leaving;
    holder.replaceChildren(...nodes);
    stash = { nodes, now: window.fpNow, url: here.pathname + here.search, title: document.title };
    window.fpNow = null;
    startMini();
  } else {
    if (onItem) { try { window.fpNow.leave?.(); } catch { /* ignore */ } leaving.forEach((n) => n.querySelectorAll?.('audio,video').forEach((m) => { try { m.pause(); } catch { /* ignore */ } })); window.fpNow = null; }
    else if (!stash) window.dispatchEvent(new Event('pagehide'));    // lets the page's own scripts save what they hold
    leaving.forEach((n) => n.remove());
  }
  document.body.classList.remove('sheet-open');

  // 2. the address
  if (how === 'push') history.pushState({ y: 0 }, '', u.pathname + u.search + u.hash);
  else if (how === 'replace') history.replaceState({ y: 0 }, '', u.pathname + u.search + u.hash);

  // 3. the new page
  if (back) {
    const s = stash; stash = null; clearInterval(tick); tick = 0;
    const nodes = s.nodes;
    nodes.forEach((n) => document.body.insertBefore(n, holder));
    window.fpNow = s.now;
    document.title = s.title;
    paintMini();
  } else {
    for (const l of doc.head.querySelectorAll('link[rel="stylesheet"]')) {
      if (![...document.querySelectorAll('link[rel="stylesheet"]')].some((x) => x.getAttribute('href') === l.getAttribute('href'))) document.head.append(document.importNode(l, true));
    }
    document.title = doc.title;
    const d = doc.querySelector('meta[name="description"]'); const cur = document.querySelector('meta[name="description"]');
    if (d && cur) cur.setAttribute('content', d.getAttribute('content') || '');
    for (const n of doc.body.children) {
      if (n.tagName === 'SCRIPT' || n.hasAttribute('data-shell')) continue;
      document.body.insertBefore(document.importNode(n, true), holder);
    }
    window.fpTheme?.mountFooter?.();
    await runScripts(doc);
    window.fpTheme?.mountFooter?.();
  }
  scrollTo(0, y);
}

window.fpNav = (href) => go(href, 'push');

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
  const u = new URL(a.href, location.href);
  if (!isSoft(u)) return;
  if (u.pathname === location.pathname && u.search === location.search) { e.preventDefault(); scrollTo({ top: 0, behavior: 'smooth' }); return; }
  e.preventDefault();
  go(u.href, 'push');
});
window.addEventListener('popstate', () => go(location.href, 'pop'));
