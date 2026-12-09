// Moving between the public pages without a reload, so a poem keeps playing.
//
// Links between the home, item, search, profile and policies pages are caught here: the next page is fetched, swapped in, and
// its own script is started, exactly as if it had opened by itself. Nothing else about those pages changes.
// A poem that is playing when the viewer leaves its page is not stopped: its whole page is kept out of sight and a small
// floating player (a small window you can drag, with play/pause and close) shows. Tapping it brings the item page straight back.
// The live and sign-in pages still open normally (a reload), which ends any playing poem.
const SOFT = new Set(['/', '/poem/', '/search/', '/profile/', '/policies/']);
const norm = (p) => (/\.[a-z0-9]+$/i.test(p) || p.endsWith('/') ? p : p + '/').replace(/index\.html$/, '');
const isSoft = (u) => u.origin === location.origin && SOFT.has(norm(u.pathname));
const idOf = (u) => {
  if (norm(u.pathname) === '/poem/') return u.searchParams.get('id') || '';
  const m = u.pathname.match(/^\/p\/([0-9a-f-]{36})\/?$/i);      // a shared link opens the same page
  return m ? m[1] : null;
};

const pageCache = new Map();           // path -> html text (these pages are static)
let nav = 0;                           // the newest navigation wins
let imp = 0;                           // makes each page script load fresh
let stash = null;                      // { nodes, now, url, title }: the item page that is still playing
let tick = 0;

try { history.scrollRestoration = 'manual'; } catch { /* default */ }

// ---------- the floating player (like YouTube's): a small window you can drag around ----------
const NS = 'http://www.w3.org/2000/svg';
const svg = (d, fill) => { const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = d; if (fill) s.setAttribute('class', 'solid'); return s; };
const PLAY = '<path d="M8 5v14l11-7z"/>';
const PAUSE = '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>';
const CLOSE = '<path d="M6 6l12 12M18 6L6 18"/>';
const pip = document.createElement('div');
pip.id = 'fp-pip'; pip.setAttribute('data-shell', ''); pip.hidden = true; pip.setAttribute('role', 'region'); pip.setAttribute('aria-label', 'Now playing');
const pipBody = document.createElement('div'); pipBody.className = 'pip-body';
const pipCap = document.createElement('div'); pipCap.className = 'pip-cap';
const pipPlay = document.createElement('button'); pipPlay.type = 'button'; pipPlay.className = 'pip-play';
const pipX = document.createElement('button'); pipX.type = 'button'; pipX.className = 'pip-x'; pipX.setAttribute('aria-label', 'Close the player'); pipX.append(svg(CLOSE));
pip.append(pipBody, pipCap, pipPlay, pipX);
const holder = document.createElement('div');
holder.id = 'fp-stash'; holder.setAttribute('data-shell', ''); holder.hidden = true;
document.body.append(holder, pip);

const mediaOf = () => { try { return stash?.now?.media?.() || null; } catch { return null; } };
function paintMini() {
  const m = mediaOf();
  if (!stash || !m) { pip.hidden = true; document.body.classList.remove('has-pip'); return; }
  if (m.ended) { destroyStash(); return; }
  pip.hidden = false; document.body.classList.add('has-pip');
  pipPlay.replaceChildren(svg(m.paused ? PLAY : PAUSE, true));
  pipPlay.setAttribute('aria-label', m.paused ? 'Play' : 'Pause');
}
pipPlay.addEventListener('click', (e) => { e.stopPropagation(); const m = mediaOf(); if (m) (m.paused ? m.play().catch(() => {}) : m.pause()); paintMini(); });
pipPlay.addEventListener('pointerdown', (e) => e.stopPropagation());
pipX.addEventListener('click', (e) => { e.stopPropagation(); destroyStash(); });
pipX.addEventListener('pointerdown', (e) => e.stopPropagation());

// Drag it anywhere; a plain tap opens the item page again. It is kept inside the screen.
let pos = null;                         // { x, y } of the top-left corner, remembered while the player lives
const place = () => {
  const w = pip.offsetWidth || 220; const hgt = pip.offsetHeight || 124;
  if (!pos) pos = { x: innerWidth - w - 12, y: innerHeight - hgt - 84 };
  pos.x = Math.min(Math.max(4, pos.x), Math.max(4, innerWidth - w - 4));
  pos.y = Math.min(Math.max(4, pos.y), Math.max(4, innerHeight - hgt - 4));
  pip.style.left = pos.x + 'px'; pip.style.top = pos.y + 'px';
};
window.addEventListener('resize', () => { if (!pip.hidden) place(); });
let drag = null;
pip.addEventListener('pointerdown', (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  drag = { sx: e.clientX, sy: e.clientY, ox: pos ? pos.x : 0, oy: pos ? pos.y : 0, moved: false, id: e.pointerId };
  try { pip.setPointerCapture(e.pointerId); } catch { /* fine */ }
});
pip.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.sx; const dy = e.clientY - drag.sy;
  if (!drag.moved && Math.hypot(dx, dy) < 6) return;
  drag.moved = true; pip.classList.add('dragging');
  pos = { x: drag.ox + dx, y: drag.oy + dy }; place();
});
const endDrag = (e) => {
  if (!drag || (e && e.pointerId !== drag.id)) return;
  const moved = drag.moved; drag = null; pip.classList.remove('dragging');
  if (!moved && e && e.type === 'pointerup' && stash) go(stash.url, 'push');
};
pip.addEventListener('pointerup', endDrag);
pip.addEventListener('pointercancel', () => { drag = null; pip.classList.remove('dragging'); });

// The player of the kept page moves into the window (and back when the viewer returns).
let wrapHome = null;                    // { parent, next, wrap, controls }
function floatPlayer() {
  const wrap = stash.nodes.map((n) => (n.matches?.('.player-wrap') ? n : n.querySelector?.('.player-wrap'))).find(Boolean);
  if (!wrap) return;
  const v = wrap.querySelector('video');
  wrapHome = { parent: wrap.parentNode, next: wrap.nextSibling, wrap, controls: v ? v.controls : false };
  if (v) v.controls = false;
  pipBody.replaceChildren(wrap);
}
function unfloatPlayer() {
  if (!wrapHome) return;
  const { parent, next, wrap, controls } = wrapHome; wrapHome = null;
  const v = wrap.querySelector('video'); if (v) v.controls = controls;
  if (parent && parent.isConnected !== false) parent.insertBefore(wrap, next && next.parentNode === parent ? next : null);
}
function startMini() {
  const n = stash.now;
  pipCap.textContent = n.title || 'Untitled';
  floatPlayer();
  clearInterval(tick); tick = setInterval(paintMini, 400);
  paintMini();
  place();
}

function destroyStash() {
  if (!stash) return;
  const s = stash; stash = null;
  clearInterval(tick); tick = 0;
  try { s.now?.leave?.(); } catch { /* best effort */ }
  pipBody.querySelectorAll('audio,video').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch { /* gone anyway */ } });
  pipBody.replaceChildren(); wrapHome = null;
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
    if (!src || src.includes('/js/shell.js')) continue;        // this file is already running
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
    stash = { nodes, now: window.fpNow, url: `/poem/?id=${window.fpNow.id}`, title: document.title };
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
    // (the page is put back first, then its player returns to its place)
    nodes.forEach((n) => document.body.insertBefore(n, holder));
    unfloatPlayer();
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

// ---------- leaving the app ----------
// The first page of a visit gets a guard entry behind it. Pressing Back at the very start lands on the guard instead of
// leaving, and we ask first. "Yes" clears the floating player and steps out; "No" stays.
let exiting = false;
let skip = false;
(() => {
  const st = history.state || {};
  if (st.fp) return;                                    // a reload: the guard is already there
  let from = ''; try { from = document.referrer ? new URL(document.referrer).origin : ''; } catch { /* none */ }
  if (from === location.origin) return;                 // arrived from another page of the site (sign-in, live): Back works as usual
  try { history.replaceState({ ...st, fp: 'exit' }, ''); history.pushState({ fp: 'app', y: 0 }, '', location.href); } catch { /* no guard */ }
})();
function askExit() {
  if (document.getElementById('fp-exit')) return;
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const wrap = mk('div', 'invite'); wrap.id = 'fp-exit'; wrap.setAttribute('data-shell', ''); wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-label', 'Exit');
  const box = mk('div', 'invite-box');
  const msg = mk('p', '', 'Do you want to exit?'); msg.style.fontSize = '1.1rem'; msg.style.margin = '.4rem 0 1rem';
  const row = mk('div', 'invite-go');
  const no = mk('button', 'btn-later', 'No'); no.type = 'button';
  const yes = mk('button', 'btn-go', 'Yes'); yes.type = 'button';
  const close = () => { document.removeEventListener('keydown', onKey); wrap.remove(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  no.onclick = close;
  yes.onclick = () => {
    destroyStash();                                     // the floating player ends with the app
    msg.textContent = 'Closing\u2026'; row.hidden = true;
    exiting = true;
    history.go(-1);                                     // onto the guard entry; popstate then steps out
    setTimeout(() => { try { window.close(); } catch { /* not allowed here */ } }, 400);
    setTimeout(() => { if (document.body.contains(wrap)) { msg.textContent = 'Press Back once more to leave.'; exiting = false; setTimeout(close, 2500); } }, 900);
  };
  row.append(no, yes); box.append(msg, row); wrap.append(box);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(wrap);
  no.focus();
}
window.addEventListener('popstate', () => {
  if (skip) { skip = false; return; }
  if (history.state && history.state.fp === 'exit') {
    if (exiting) { history.back(); return; }
    skip = true; history.go(1);                         // stay where we are, and ask
    askExit();
    return;
  }
  go(location.href, 'pop');
});

// A video that is playing when the viewer leaves the app goes into the phone's own picture-in-picture window
// (over other apps). Audio just carries on in the notification controls, as before.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  const m = mediaOf() || (window.fpNow && window.fpNow.media ? window.fpNow.media() : null);
  if (m && m.tagName === 'VIDEO' && !m.paused && document.pictureInPictureEnabled && !document.pictureInPictureElement && m.requestPictureInPicture) m.requestPictureInPicture().catch(() => { /* the browser may need a tap first */ });
});
