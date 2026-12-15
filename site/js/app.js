// Fabris Poet: the public site as ONE app.
//
// index.html is the only page. It holds the header, the footer, the floating player and an empty outlet. This file decides
// which page belongs to the address, loads that page's module, and swaps it into the outlet without reloading anything, so
// the header, the account chip and a playing poem stay exactly where they are.
//
// Routes (everything else, such as /live/, /auth/ and /studio/, is a separate page and opens with a normal load):
//   /            home feed            /p/<id>      one poem (the old /poem/?id=<id> is redirected here)
//   /r/<id>      reels, full screen, starting with this one
//   /search/     search               /profile/    your profile
//   /policies/   rights and policies  /about/      about
//
// A page is a module that exports  mount(ctx)  (see makeCtx below). It may return a cleanup function. Everything a page
// attaches through ctx (ctx.on, ctx.onAuth, ctx.cleanup) is removed when the page is left, so nothing piles up.
//
// A poem that is playing when the viewer leaves its page is not stopped: the whole page is kept out of sight and a small
// floating player (drag it, play/pause, close) shows. Tapping it brings the poem page straight back.
import { initAuth, mountAccountChip, onAuth } from './auth-ui.js';
import { makeReveal } from './reveal.js';
import { createPip } from './pip.js';

const SITE = 'Fabris Poet';
const ROUTES = {
  home:     { load: () => import('./home.js'),            cls: 'wrap wide',       title: SITE,                          header: { search: 1, account: 1 },                    footer: 1, sk: 'home' },
  poem:     { load: () => import('./poem.js'),            cls: 'wrap', id: 'poem', title: SITE,                         header: { search: 1, back: 1, account: 1, many: 1 }, sk: 'poem' },
  reel:     { load: () => import('./reels.js'),           cls: 'reels',           title: SITE,                          header: {},                                         sk: 'reel' },
  search:   { load: () => import('./search-page.js'),     cls: 'wrap wide',       title: `Search | ${SITE}`,            header: { account: 1 },                              sk: 'search' },
  profile:  { load: () => import('./profile-page.js'),    cls: 'wrap profile pf', title: `Your profile | ${SITE}`,      header: { back: 1 },                                 sk: 'profile' },
  policies: { load: () => import('./policies-page.js'),   cls: 'wrap prose',      title: `Rights and policies | ${SITE}`, header: {},                                         footer: 1, sk: 'text' },
  about:    { load: () => import('./about-page.js'),      cls: 'wrap wide about', title: `About | ${SITE}`,             header: { search: 1, account: 1 },                    footer: 1, sk: 'text' },
  notfound: { load: async () => ({ mount: (ctx) => { ctx.view.innerHTML = '<h1>Page not found</h1><p class="muted">That page does not exist.</p><p><a href="/">Back to all poems</a></p>'; } }),
              cls: 'wrap', title: `Not found | ${SITE}`, header: { search: 1, account: 1 }, sk: 'text' },
};
const PATHS = { '/': 'home', '/search/': 'search', '/profile/': 'profile', '/policies/': 'policies', '/about/': 'about' };

// The address -> a route, or null when the address is not part of the app (it then opens with a normal page load).
function parse(u) {
  if (u.origin !== location.origin) return null;
  const p = u.pathname.replace(/index\.html$/, '');
  const m = p.match(/^\/p\/([0-9a-f-]{36})\/?$/i);
  if (m) return { name: 'poem', id: m[1] };
  const reel = p.match(/^\/r\/([0-9a-f-]{36})\/?$/i);
  if (reel) return { name: 'reel', id: reel[1] };
  if (/^\/poem\/?$/.test(p)) { const id = u.searchParams.get('id'); return id ? { name: 'poem', id, legacy: true } : { name: 'notfound' }; }
  const name = PATHS[p.endsWith('/') ? p : p + '/'];
  return name ? { name } : null;
}

const $ = (id) => document.getElementById(id);
const outlet = $('outlet');
const topbar = $('topbar');
const foot = $('appfoot');
const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
try { history.scrollRestoration = 'manual'; } catch { /* default */ }

const holder = document.createElement('div');       // where a playing poem's page waits out of sight
holder.id = 'fp-stash'; holder.setAttribute('data-shell', ''); holder.hidden = true;
document.body.append(holder);

let cur = null;                // the page on screen: { name, id, view, ac, cleanups, dead }
let stash = null;              // { inst, now, url, title }: the poem page that is still playing in the floating player
let nav = 0;                   // the newest navigation wins

const pip = createPip({
  onTap: () => { if (stash) go(stash.url, 'push'); },
  onClose: () => destroyStash(),
});

/* ---------- pages ---------- */
// What a page module gets. Everything attached through it goes away when the page is left.
function makeCtx(inst, u, how) {
  const { ac } = inst;
  return {
    view: inst.view,                       // the page's own <main>; write the page into it
    params: { id: inst.id },               // /p/<id>
    url: u,
    signal: ac.signal,                     // aborted when the page is left
    cached: how === 'pop',                 // arrived by Back/Forward: show what you have and stay quiet about it
    sk: window.fpSk,                       // wireframes
    reveal: makeReveal(ac.signal),         // reveal.add(cards): fade and rise as they scroll into view
    alive: () => !ac.signal.aborted,       // check after every await before touching the page
    on(target, type, fn, opts) { target.addEventListener(type, fn, { ...(opts && typeof opts === 'object' ? opts : { capture: !!opts }), signal: ac.signal }); },
    onAuth(fn) { const off = onAuth(fn); ac.signal.addEventListener('abort', off, { once: true }); return off; },
    cleanup(fn) { if (inst.dead) { try { fn(); } catch (e) { console.error(e); } } else inst.cleanups.push(fn); },
    nav: (href, mode = 'push') => go(href, mode),
    title(t) { if (cur === inst) document.title = t; },
  };
}

function teardown(inst) {
  if (inst.dead) return;
  inst.dead = true;
  inst.ac.abort();
  for (const fn of inst.cleanups.splice(0).reverse()) { try { fn(); } catch (e) { console.error(e); } }
  inst.view.remove();
  document.body.classList.remove('sheet-open');
}

/* ---------- the floating player ---------- */
function stashIt(inst, now) {
  holder.append(inst.view);
  stash = { inst, now, url: `/p/${inst.id}`, title: document.title };
  window.fpNow = null;
  pip.open({ title: now.title, wrap: inst.view.querySelector('.player-wrap'), mediaFn: () => now.media?.() });
}
function restoreStash() {
  const s = stash; stash = null;
  pip.close();                                  // the player goes back into its page
  outlet.replaceChildren(s.inst.view);
  cur = s.inst;
  window.fpNow = s.now;
  document.title = s.title;
}
function destroyStash() {
  const s = stash; if (!s) return;
  stash = null;
  pip.close();
  try { s.now?.leave?.(); } catch { /* best effort */ }
  s.inst.view.querySelectorAll('audio,video').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch { /* gone anyway */ } });
  teardown(s.inst);
  if (window.fpNow === s.now) window.fpNow = null;
  try { navigator.mediaSession.metadata = null; } catch { /* none */ }
}

// The page being left: kept playing in the floating player, or ended.
function leave(next) {
  const inst = cur; cur = null;
  if (!inst) return;
  if (inst.name === 'poem') {
    const now = window.fpNow && window.fpNow.id === inst.id ? window.fpNow : null;
    let m = null; try { m = now?.media?.() || null; } catch { /* none */ }
    if (m && !m.paused && !m.ended && next.name !== 'poem' && next.name !== 'reel' && !stash) { stashIt(inst, now); return; }
    if (now) {                                    // the poem page is closing: save where they got to, and stop
      try { now.leave?.(); } catch { /* nothing to save */ }
      inst.view.querySelectorAll('audio,video').forEach((x) => { try { x.pause(); } catch { /* ignore */ } });
      window.fpNow = null;
    }
  }
  teardown(inst);
}

/* ---------- swapping pages ---------- */
// The browser's own cross-fade between two states of the page, where it has one. The header and the floating player keep still.
function swap(fn, how) {
  if (how !== 'boot' && !reduced() && document.startViewTransition) {
    try {
      const t = document.startViewTransition(() => { fn(); });
      t.ready.catch(() => {}); t.finished.catch(() => {});      // "skipped" when a newer tap starts a new transition: expected, not an error
      return t.updateCallbackDone.catch((e) => console.error(e));
    } catch { /* fall through */ }
  }
  fn();
  return Promise.resolve();
}

function paintChrome(route, name) {
  const hd = route.header;
  topbar.classList.toggle('many', !!hd.many);
  $('tb-search').hidden = !hd.search;
  $('tb-back').hidden = !hd.back;
  $('account').hidden = !hd.account;
  foot.hidden = !route.footer;
  document.body.dataset.route = name;
}

async function go(href, how = 'push') {
  const u = new URL(href, location.href);
  const r = parse(u) || (how === 'boot' ? { name: 'notfound' } : null);     // an address nobody made a page for: "Page not found"
  if (!r) { if (how === 'pop') location.reload(); else location.assign(u.href); return; }
  const mine = ++nav;
  if (how !== 'pop' && how !== 'boot') { try { history.replaceState({ ...(history.state || {}), y: scrollY }, ''); } catch { /* ignore */ } }
  const y = how === 'pop' ? (history.state?.y || 0) : 0;
  const path = r.legacy ? `/p/${r.id}` : u.pathname + u.search + u.hash;
  const route = ROUTES[r.name];
  const back = !!stash && r.name === 'poem' && r.id === stash.inst.id;     // returning to the poem that kept playing

  let inst = null; let modP = null;
  if (!back) modP = route.load();                                          // starts downloading the page now

  await swap(() => {
    if (stash && !back && (r.name === 'poem' || r.name === 'reel')) destroyStash();   // another poem or a reel opens: the one in the little window ends
    leave(r);
    if (how === 'push') history.pushState({ y: 0 }, '', path);
    else if (how === 'replace' || how === 'boot') history.replaceState({ ...(history.state || {}), y: 0 }, '', path);
    paintChrome(route, r.name);
    if (back) { restoreStash(); }
    else {
      const view = document.createElement('main');
      view.className = route.cls; if (route.id) view.id = route.id;
      view.innerHTML = window.fpSk.html(route.sk);                          // the wireframe, at once
      inst = { name: r.name, id: r.id || null, view, ac: new AbortController(), cleanups: [], dead: false };
      cur = inst;
      outlet.replaceChildren(view);
      document.title = route.title;
    }
    document.dispatchEvent(new CustomEvent('fp:route', { detail: { path: location.pathname + location.search } }));
    scrollTo(0, y);
  }, how);

  if (back || !inst) return;
  if (mine !== nav || inst.dead) return;                                   // a newer tap took over

  let mod;
  try { mod = await modP; } catch (e) {
    console.error(e);
    if (how === 'boot') { inst.view.innerHTML = '<p class="empty">Could not load this page. Check your connection and try again.</p>'; return; }
    location.assign(u.href); return;
  }
  if (inst.dead) return;
  const ctx = makeCtx(inst, u, how);
  const run = (async () => mod.mount(ctx))();                              // the page's first lines run now
  if (how === 'pop') scrollTo(0, y);                                       // a page that already had its content (cached) is tall enough now
  try {
    const ret = await run;
    if (typeof ret === 'function') ctx.cleanup(ret);
  } catch (e) {
    console.error(e);
    if (!inst.dead) inst.view.innerHTML = '<p class="empty">Something went wrong showing this page. <a href="' + u.pathname + u.search + '">Try again</a></p>';
    return;
  }
  if (how === 'pop' && !inst.dead && scrollY < y) scrollTo(0, y);          // the content arrived after the wireframe
}

window.fpNav = (href) => go(href, 'push');

/* ---------- links ---------- */
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
  const u = new URL(a.href, location.href);
  if (!parse(u)) return;                                                   // /live/, /auth/, other sites: a normal page load
  if (u.pathname === location.pathname && u.search === location.search) { e.preventDefault(); scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }); return; }
  e.preventDefault();
  go(u.href, 'push');
});

// Start downloading the next page's code as soon as a finger or pointer is on its link.
const warmed = new Set();
const warm = (e) => {
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  if (!a) return;
  const r = parse(new URL(a.href, location.href));
  if (!r || warmed.has(r.name)) return;
  warmed.add(r.name);
  ROUTES[r.name].load().catch(() => warmed.delete(r.name));
};
document.addEventListener('pointerover', warm, { passive: true });
document.addEventListener('touchstart', warm, { passive: true });

/* ---------- leaving the app ---------- */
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
  let m = null; try { m = stash?.now?.media?.() || window.fpNow?.media?.() || null; } catch { /* none */ }
  if (m && m.tagName === 'VIDEO' && !m.paused && document.pictureInPictureEnabled && !document.pictureInPictureElement && m.requestPictureInPicture) m.requestPictureInPicture().catch(() => { /* the browser may need a tap first */ });
});

/* ---------- start ---------- */
mountAccountChip($('account'));
initAuth();
go(location.href, 'boot');
