// Scroll reveal: cards fade in and rise a little as they enter the screen, staggered within a row.
//  - One observer per page (made by the app); it stops when the page is left.
//  - Cards that are already on screen when the page opens reveal at once, one after another (row by row).
//  - Nothing animates for people who prefer reduced motion, or in a browser without IntersectionObserver.
//  - When a card has finished revealing it goes back to being a plain card (no leftover classes).
const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const MAX_STEP = 8;                                 // the stagger stops growing after this many cards in one batch

export function makeReveal(signal) {
  if (!('IntersectionObserver' in window)) return { add() {} };
  const io = new IntersectionObserver((entries) => {
    let step = 0;
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target;
      io.unobserve(el);
      el.style.setProperty('--rv', String(Math.min(step++, MAX_STEP)));
      requestAnimationFrame(() => {
        el.classList.add('in');
        const done = () => { el.classList.remove('rv', 'in'); el.style.removeProperty('--rv'); };
        el.addEventListener('transitionend', done, { once: true });
        setTimeout(done, 1200);                      // safety: if the transition never reports back
      });
    }
  }, { rootMargin: '0px 0px -6% 0px', threshold: 0.05 });
  signal?.addEventListener('abort', () => io.disconnect(), { once: true });
  return {
    // nodes: an array, NodeList or HTMLCollection of the cards to reveal
    add(nodes) {
      if (reduced()) return;
      for (const el of [...nodes]) { el.classList.add('rv'); io.observe(el); }
    },
  };
}
