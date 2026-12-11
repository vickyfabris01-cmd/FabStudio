// The floating player (like YouTube's): a small window you can drag around. It shows while a poem keeps playing and the
// viewer browses other pages. Play/pause and close are on it; a plain tap opens the poem page again. It is kept inside the screen.
// The app (js/app.js) decides when it opens and closes; this file only draws it and moves it.
const NS = 'http://www.w3.org/2000/svg';
const svg = (d, fill) => { const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = d; if (fill) s.setAttribute('class', 'solid'); return s; };
const PLAY = '<path d="M8 5v14l11-7z"/>';
const PAUSE = '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>';
const CLOSE = '<path d="M6 6l12 12M18 6L6 18"/>';

// onTap(): the viewer tapped the window. onClose(): the viewer closed it, or the media ended.
export function createPip({ onTap, onClose }) {
  const pip = document.createElement('div');
  pip.id = 'fp-pip'; pip.setAttribute('data-shell', ''); pip.hidden = true; pip.setAttribute('role', 'region'); pip.setAttribute('aria-label', 'Now playing');
  const body = document.createElement('div'); body.className = 'pip-body';
  const cap = document.createElement('div'); cap.className = 'pip-cap';
  const play = document.createElement('button'); play.type = 'button'; play.className = 'pip-play';
  const x = document.createElement('button'); x.type = 'button'; x.className = 'pip-x'; x.setAttribute('aria-label', 'Close the player'); x.append(svg(CLOSE));
  pip.append(body, cap, play, x);
  document.body.append(pip);

  let getMedia = () => null;
  let tick = 0;
  let home = null;                      // { parent, next, wrap, controls }: where the player came from
  let pos = null;                       // { x, y } of the top-left corner, remembered while the window lives

  const media = () => { try { return getMedia() || null; } catch { return null; } };
  function paint() {
    const m = media();
    if (!m) { pip.hidden = true; document.body.classList.remove('has-pip'); return; }
    if (m.ended) { onClose(); return; }
    pip.hidden = false; document.body.classList.add('has-pip');
    play.replaceChildren(svg(m.paused ? PLAY : PAUSE, true));
    play.setAttribute('aria-label', m.paused ? 'Play' : 'Pause');
  }
  const place = () => {
    const w = pip.offsetWidth || 220; const hgt = pip.offsetHeight || 124;
    if (!pos) pos = { x: innerWidth - w - 12, y: innerHeight - hgt - 84 };
    pos.x = Math.min(Math.max(4, pos.x), Math.max(4, innerWidth - w - 4));
    pos.y = Math.min(Math.max(4, pos.y), Math.max(4, innerHeight - hgt - 4));
    pip.style.left = pos.x + 'px'; pip.style.top = pos.y + 'px';
  };
  window.addEventListener('resize', () => { if (!pip.hidden) place(); });

  play.addEventListener('click', (e) => { e.stopPropagation(); const m = media(); if (m) (m.paused ? m.play().catch(() => {}) : m.pause()); paint(); });
  play.addEventListener('pointerdown', (e) => e.stopPropagation());
  x.addEventListener('click', (e) => { e.stopPropagation(); onClose(); });
  x.addEventListener('pointerdown', (e) => e.stopPropagation());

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
  pip.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moved; drag = null; pip.classList.remove('dragging');
    if (!moved) onTap();
  });
  pip.addEventListener('pointercancel', () => { drag = null; pip.classList.remove('dragging'); });

  return {
    // wrap: the item page's .player-wrap (moved into the window); mediaFn: returns the playing audio/video element
    open({ title, wrap, mediaFn }) {
      getMedia = mediaFn;
      cap.textContent = title || 'Untitled';
      if (wrap) {
        const v = wrap.querySelector('video');
        home = { parent: wrap.parentNode, next: wrap.nextSibling, wrap, controls: v ? v.controls : false };
        if (v) v.controls = false;
        body.replaceChildren(wrap);
      }
      clearInterval(tick); tick = setInterval(paint, 400);
      paint(); place();
    },
    // gives the player back to its page (when the viewer returns to it) and closes the window
    close() {
      clearInterval(tick); tick = 0;
      if (home) {
        const { parent, next, wrap, controls } = home; home = null;
        const v = wrap.querySelector('video'); if (v) v.controls = controls;
        if (parent) parent.insertBefore(wrap, next && next.parentNode === parent ? next : null);
      }
      body.querySelectorAll('audio,video').forEach((m) => { try { m.pause(); m.removeAttribute('src'); m.load(); } catch { /* gone anyway */ } });
      body.replaceChildren();
      getMedia = () => null;
      paint();
    },
  };
}
