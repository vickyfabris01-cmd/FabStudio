// The public side of the suggestions: mixing a ranked list, counting cards that were really seen, and the "arrived by
// tapping a card" note that lets the item page start playing by itself.
import * as data from './data.js';

const TAP = 'fp.tap';

// The database ranks; this only mixes. In the top slots no more than 3 from the same tier come in a row (the next
// different one is pulled forward), and the one exploration pick sits in the fifth place.
export function mixRanked(rows) {
  const ex = rows.find((r) => r.explore);
  const pool = rows.filter((r) => r !== ex);
  const out = [];
  while (pool.length) {
    let idx = 0;
    const last = out.slice(-3);
    if (out.length < 12 && last.length === 3 && last.every((r) => r.tier === last[0].tier)) {
      const alt = pool.findIndex((r) => r.tier !== last[0].tier);
      if (alt > -1) idx = alt;
    }
    out.push(pool.splice(idx, 1)[0]);
  }
  if (ex) out.splice(Math.min(4, out.length), 0, ex);
  return out;
}

// Called when a card is tapped. The item page reads it once: it counts the tap and may start playing.
export function rememberTap(surface, id) {
  try { sessionStorage.setItem(TAP, JSON.stringify({ s: surface, i: id, t: Date.now() })); } catch { /* private mode: no autoplay, nothing else lost */ }
}
// On the item page: was this page opened by tapping a card inside the site just now? (A reload, the back button or a shared link: no.)
export function consumeTap(id) {
  try {
    const raw = sessionStorage.getItem(TAP);
    if (!raw) return { auto: false };
    sessionStorage.removeItem(TAP);
    const n = JSON.parse(raw);
    if (!n || n.i !== id || Date.now() - n.t > 20000) return { auto: false };
    if (n.s) data.logTap(n.s, id);
    return { auto: true, surface: n.s || null };
  } catch { return { auto: false }; }
}

// Counts a card once it has been in view for about a second (not just on the page). Cards need data-item and data-rank.
export function watchImpressions(container, surface) {
  if (!('IntersectionObserver' in window)) return () => {};
  const seen = new Set();
  const queue = [];
  const timers = new Map();
  let flushTimer = 0;
  const flush = () => {
    clearTimeout(flushTimer); flushTimer = 0;
    if (!queue.length) return;
    const batch = queue.splice(0);
    data.logImpressions(surface, batch.map((b) => b.id), batch.map((b) => b.rank));
  };
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const el = e.target;
      const id = el.dataset.item;
      if (!id || seen.has(id)) continue;
      if (e.isIntersecting) {
        timers.set(el, setTimeout(() => {
          seen.add(id);
          queue.push({ id, rank: Number(el.dataset.rank) || 0 });
          io.unobserve(el);
          if (!flushTimer) flushTimer = setTimeout(flush, 1500);
        }, 1000));
      } else if (timers.has(el)) { clearTimeout(timers.get(el)); timers.delete(el); }
    }
  }, { threshold: 0.6 });
  container.querySelectorAll('[data-item]').forEach((el) => io.observe(el));
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.addEventListener('pagehide', flush);
  return () => { io.disconnect(); flush(); };
}
